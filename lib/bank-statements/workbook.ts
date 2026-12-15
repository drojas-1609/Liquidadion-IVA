import * as XLSX from "xlsx";
import type {PrismaClient} from "@prisma/client";
import {queueBackup,MAX_BACKUP_BYTES} from "../drive/backup-service";
import {ValidationError} from "../auth/errors";
import {recordAudit} from "../auth/audit";
import {ZERO} from "../decimal";
import type {BankScope} from "./service";

export function taxLabel(text:string){
    if(/\b(SIRCREB|RECAUDACI[OÓ]N IIBB)\b/i.test(text))return "SIRCREB";
    if(/\bSIRCUPA\b/i.test(text))return "SIRCUPA";
    if(/\b(IIBB|INGRESOS BRUTOS|ING\. BRUTOS)\b/i.test(text))return "IIBB";
    if(/\b(LEY ?25\.?413|IDCB|IMP\.? (?:DEB|CRED))|DÉBITOS Y CRÉDITOS/i.test(text))return "Débitos y créditos";
    if(/\bIVA\b/i.test(text))return "IVA";
    if(/\b(IMPUESTO|RETENCI[OÓ]N|PERCEPCI[OÓ]N|ARCA|AFIP)\b/i.test(text))return "Tributo a revisar";
    return "";
}
type Cell=number|string|null;
export function makeBook(tables:Record<string,Cell[][]>){
    const book=XLSX.utils.book_new();
    for(const [name,rows] of Object.entries(tables)){
        const sheet=XLSX.utils.aoa_to_sheet(rows);
        sheet["!cols"]=rows[0].map((h,i)=>({wch:Math.min(55,Math.max(16,...rows.slice(0,80).map(r=>String(r[i]??"").length+3)))}));
        sheet["!autofilter"]={ref:sheet["!ref"]!};
        for(const key of Object.keys(sheet))if(sheet[key].t==="n")sheet[key].z="#,##0.00;[Red](#,##0.00);0.00";
        XLSX.utils.book_append_sheet(book,sheet,name);
    }
    return Uint8Array.from(XLSX.write(book,{bookType:"xlsx",type:"buffer",compression:true}));
}
const iso=(d:Date)=>d.toISOString().slice(0,10);
export async function workbook(db:PrismaClient,scope:BankScope,filter:{from?:string;to?:string;statementId?:string;account?:string},save:boolean,fiscal:boolean){
    const {clientId,organizationId,profileId}=scope;
    const {from,to,statementId,account}=filter;
    const valid=(s?:string)=>s&&/^20\d\d-(0[1-9]|1[012])$/.test(s);
    if(!statementId&&(!valid(from)||!valid(to)||String(from)>String(to)))throw new ValidationError("Revisá el rango de meses.");
    const st=statementId?await db.bankStatement.findFirstOrThrow({where:{id:statementId,organizationId,clientId},include:{financialAccount:true}}):null;
    const start=st?.dateFrom??new Date(from+"-01");
    const end=st?.dateTo??new Date(Date.UTC(+to!.slice(0,4),+to!.slice(5),0));
    const period=iso(start).slice(0,7)+" a "+iso(end).slice(0,7);
    const rows=await db.bankMovement.findMany({where:{organizationId,clientId,
        ...(st?{financialAccountId:st.financialAccountId,...(st.financialAccount.kind==="CARD"?{statementId:st.id}:{date:{gte:start,lte:end}})}:
        {financialAccountId:account||undefined,date:{gte:start,lte:end}})},
        include:{financialAccount:true,counterparty:{select:{name:true,docNumber:true}},invoicePayment:{select:{amount:true,source:true,invoice:{select:{pointOfSale:true,number:true,voucherCode:true}}}}},
        orderBy:[{financialAccountId:"asc"},{date:"asc"},{seq:"asc"}],take:30001});
    if(rows.length>30000)throw new ValidationError("Hay más de 30.000 filas. Acotá el rango.");
    if(!rows.length&&!st)throw new ValidationError("No hay movimientos en el rango.");
    const header=["Fecha","Mes","Cuenta","CBU / CVU o referencia","Moneda","Concepto","Referencia","Entrada ARS","Salida ARS","Neto ARS","Saldo informado ARS","Importe USD","TC aplicado","Clasificación","Impuesto posible","Ficha","Documento","Contrapartida","Estado","Facturas aplicadas","Aplicado ARS","Remanente ARS","Extracto de origen"];
    const tables:Record<string,Cell[][]>={Resumen:[["Mes","Cuenta","Cuenta contable","Clasificación","Cantidad","Entradas ARS","Salidas ARS","Neto ARS","Neto USD"]],Movimientos:[header],Impuestos:[header],Cobranzas:[header],Pagos:[header],Revisar:[header],
        "Control fiscal":[["Mes","Cuenta","CBU o CVU","SIRCREB y recaudación IIBB neta","Fisco informado","Diferencia","Observación"]]};
    const totals=new Map<string,{fields:string[],n:number,plus:typeof ZERO,minus:typeof ZERO,usd:typeof ZERO}>();
    const checks=new Map<string,{month:string,label:string,cbu:string,amount:typeof ZERO}>();
    for(const m of rows){
        const a=m.financialAccount,date=iso(m.date),month=date.slice(0,7),cbu=a.bankKey||a.accountRef;
        const tax=taxLabel(m.description),p=fiscal&&m.invoicePayment?.length?m.invoicePayment:null;
        const applied=p?.reduce((v,r)=>v.plus(r.amount),ZERO)??ZERO;
        const group=a.kind==="CARD"?"Tarjeta":m.target==="OWN_TRANSFER"?"Transferencia propia":p?(m.amount.gt(0)?"Cobranzas":"Pagos"):tax?"Impuestos":m.status!=="CONFIRMED"||m.target==="COUNTERPARTY"?"Revisar":"Otros";
        const fields=[month,a.label,a.chartAccountCode,group],key=[month,a.id,group].join("|");
        const t=totals.get(key)??{fields,n:0,plus:ZERO,minus:ZERO,usd:ZERO};
        t.n++;if(m.amount.gt(0))t.plus=t.plus.plus(m.amount);else t.minus=t.minus.minus(m.amount);
        t.usd=t.usd.plus(m.usdAmount??ZERO);totals.set(key,t);
        const line=[date,month,a.label,cbu,a.currency??"ARS",m.description,m.reference,Math.max(0,+m.amount),Math.max(0,-m.amount),+m.amount,a.kind==="CARD"?null:+m.balance,m.usdAmount?.toNumber()??null,m.description.match(/ · TC ([\d.]+)$/)?.[1]??"",group,tax,m.counterparty?.name??"",m.counterparty?.docNumber??"",m.accountCode,m.status,p?p.map(r=>[r.invoice.voucherCode,r.invoice.pointOfSale,r.invoice.number].join("-")+" ($"+r.amount.toFixed(2)+")").join(" / "):"",+applied,p?+m.amount.abs().minus(applied):null,m.statementId];
        tables.Movimientos.push(line);
        if(tax)tables.Impuestos.push(line);
        if(p&&(group==="Cobranzas"||group==="Pagos"))tables[group].push(line);
        if(m.status!=="CONFIRMED"||group==="Revisar"||p&&applied.lt(m.amount.abs()))tables.Revisar.push(line);
        if(a.kind!=="CARD"&&a.currency!=="USD"){
            const k=month+"|"+a.id,check=checks.get(k)??{month,label:a.label,cbu,amount:ZERO};
            if(tax==="SIRCREB")check.amount=check.amount.minus(m.amount);
            checks.set(k,check);
        }
    }
    for(const t of totals.values())tables.Resumen.push([...t.fields,t.n,+t.plus,+t.minus,+t.plus.minus(t.minus),+t.usd]);
    const cbus=[...new Set([...checks.values()].map(c=>c.cbu).filter(c=>/^\d{22}$/.test(c)))];
    const records=fiscal&&cbus.length?await db.taxRecord.findMany({where:{organizationId,type:"SIRCREB",period:{clientId,organizationId,year:{gte:start.getUTCFullYear(),lte:end.getUTCFullYear()}},cbu:{in:cbus},importSource:{in:["SIFERE_CONSULTAS","SIFERE_SIRCREB","SANTA_CRUZ_BANCARIAS"]}},select:{amount:true,cbu:true,period:{select:{year:true,month:true}}}}):[];
    for(const c of checks.values()){
        const r=records.filter(t=>t.cbu===c.cbu&&t.period.year+"-"+String(t.period.month).padStart(2,"0")===c.month);
        const total=r.reduce((v,t)=>v.plus(t.amount),ZERO);
        const partial=iso(start)>c.month+"-01"||+end<Date.UTC(+c.month.slice(0,4),+c.month.slice(5),0);
        tables["Control fiscal"].push([c.month,c.label,c.cbu,+c.amount,r.length?+total:null,r.length&&!partial?+c.amount.minus(total):null,
            !fiscal?"Requiere acceso a IVA":partial?"Mes parcial":!r.length?"Sin cruce fiscal":c.amount.gt(total)?"Mayor en extracto · revisar respaldo":c.amount.eq(total)?"Totales iguales":"Mayor en organismo"]);
    }
    tables.Criterios=[["Alcance"],["Impuestos identificados por descripción. Revisar comprobantes antes de computar."],["Control mensual por CBU/CVU sobre movimientos cargados. Verificar cobertura del mes y jurisdicciones."],["No incluye en el cruce descuentos neteados de Mercado Pago. Controlarlos con settlement-report."],["Cobros y pagos incluyen solo aplicaciones a facturas. Los movimientos no aplicados requieren revisión."],["Importes contables en pesos. Para USD, el saldo de movimientos excluye revaluación al cierre."],["Las tarjetas tienen su propia convención de signos. No sumar consumos con pagos bancarios."]];
    if(st)tables.Extracto=[["Desde","Hasta","Inicial ARS","Final ARS","Inicial USD","Final USD","TC cierre"],[iso(start),iso(end),+st.opening,+st.closing,st.usdOpening?.toNumber()??null,st.usdClosing?.toNumber()??null,st.exchangeRate?.toFixed(4)??null]];
    const bytes=makeBook(tables);
    if(bytes.length>MAX_BACKUP_BYTES)throw new ValidationError("Acotá el rango para reducir el tamaño del Excel.");
    const bank=st?.financialAccount.label??(account?rows[0].financialAccount.label:"Consolidado");
    const queued=save?(await queueBackup(db,{...scope,periodId:null,category:"BANCOS",bank,year:end.getUTCFullYear(),source:"bank-workbook",description:"PAPEL DE TRABAJO "+period,originalName:"extractos.xlsx",bytes})).queued:false;
    await recordAudit(db,{organizationId,actorProfileId:profileId,action:"bank.workbook",targetType:"Client",targetId:clientId,metadata:{count:rows.length,kind:save?"BACKUP":"EXPORT"}});
    return {bytes,queued};
}
