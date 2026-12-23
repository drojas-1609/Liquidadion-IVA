import {Prisma, type PrismaClient} from "@prisma/client";
import {recordAudit} from "../auth/audit";
import {ConflictError, ValidationError} from "../auth/errors";
import {D, ZERO, sum} from "../decimal";
import {saveJournalEntry,JournalAccountError} from "../accounting/journal-service";
import {randomUUID} from "node:crypto";
import {cuitsIn} from "./match";
import type {BankScope} from "./service";
import {REVIEW_STATES, reviewMatches, safePairs, type ReviewReason, type ReviewState} from "./match-review";
export {uniquePairs} from "./match-review";

type Db=Prisma.TransactionClient;
const iso=(d:Date)=>d.toISOString().slice(0,10);
export async function ledger(db:Db,scope:{organizationId:string;clientId:string},sales:boolean){
    const {organizationId,clientId}=scope;
    const category=sales?"SALES":"PURCHASES";
    const [docs,movements,applied]=await Promise.all([
        db.invoice.findMany({where:{organizationId,period:{clientId,organizationId},category,
            voucherCode:{in:[1,6,11,51,201,206,211,3,8,13,53,203,208,213]},currencyCode:"PES",totalAmount:{not:0}},
            select:{id:true,counterpartyDocNumber:true,counterpartyDocType:true,counterpartyName:true,pointOfSale:true,number:true,numberTo:true,
                voucherDate:true,voucherCode:true,totalAmount:true},
            orderBy:{voucherDate:"desc"}}),
        db.bankMovement.findMany({where:{organizationId,clientId,receipt:null,status:"CONFIRMED",target:"COUNTERPARTY",
            accountCode:{not:null},amount:sales?{gt:0}:{lt:0},financialAccount:{kind:{in:["BANK","WALLET"]},OR:[{currency:"ARS"},{currency:null}]}},
            select:{invoicePayment:{select:{amount:true}},id:true,statementId:true,financialAccountId:true,amount:true,description:true,date:true,matchSource:true,counterparty:{select:{docNumber:true,docType:true,category:true,name:true}},
                financialAccount:{select:{label:true}}},orderBy:{date:"desc"}}),
        // Aparte y no anidados en las facturas: con miles de facturas, PostgreSQL rechaza la consulta anidada (stack depth).
        db.invoicePayment.findMany({where:{organizationId,clientId},orderBy:{createdAt:"asc"},
            select:{invoiceId:true,creditId:true,id:true,amount:true,date:true,source:true,reference:true,
                credit:{select:{pointOfSale:true,number:true}},movement:{select:{description:true,financialAccount:{select:{label:true}}}},entry:{select:{number:true}}}})
    ]);
    const byInvoice=new Map<string,typeof applied>(),byCredit=new Map<string,typeof applied>();
    for(const p of applied){
        byInvoice.set(p.invoiceId,[...(byInvoice.get(p.invoiceId)??[]),p]);
        if(p.creditId)byCredit.set(p.creditId,[...(byCredit.get(p.creditId)??[]),p]);
    }
    const all=docs.flatMap(i=>{
        if(!i.voucherDate || (i.numberTo!=null&&i.numberTo!==i.number))return [];
        const credit=[3,8,13,53,203,208,213].includes(i.voucherCode??0);
        if(!credit&&i.totalAmount.lte(0))return [];
        const payments=byInvoice.get(i.id)??[];
        const due=i.totalAmount.abs().minus(sum((credit?byCredit.get(i.id)??[]:payments).map(p=>p.amount)));
        const doc=i.counterpartyDocType+"|"+i.counterpartyDocNumber;
        return [{...i,payments,credit,date:iso(i.voucherDate),doc,due,key:doc+"|"+due.toFixed(2),
            label:[i.counterpartyName,i.counterpartyDocNumber,(credit?"NC ":"FC ")+i.voucherCode,i.pointOfSale+"-"+i.number].join(" · ")}];
    });
    const invoices=all.filter(i=>!i.credit);
    const credits=all.filter(i=>i.credit&&i.due.gt(0)&&i.counterpartyDocNumber&&i.counterpartyDocType!==99&&i.counterpartyDocType!==null);
    const moves=movements.flatMap(m=>{
        const cp=m.counterparty;
        if(!cp||cp.category&&cp.category!==category||!cp.docNumber||cp.docType===99)return [];
        const doc=cp.docType+"|"+cp.docNumber;
        const cuits=cuitsIn(m.description);
        const consistent=cuits.length===1&&cuits[0]===cp.docNumber;
        const applied=sum((m.invoicePayment??[]).map(p=>p.amount));
        const remaining=m.amount.abs().minus(applied);
        if(!remaining.gt(0))return [];
        return [{...m,applied,amount:sales?remaining:remaining.negated(),date:iso(m.date),doc,key:doc+"|"+m.amount.abs().toFixed(2),strong:applied.isZero()&&cp.docType===80&&/^\d{11}$/.test(cp.docNumber)&&(m.matchSource==="MANUAL"||consistent&&(m.matchSource==="CUIT"||m.matchSource==="RULE"))}];
    });
    return {invoices,moves,credits};
}
export async function applyPayment(db:PrismaClient,scope:BankScope,b:Record<string,unknown>,limit?:{statementId?:string;movementId?:string;account?:string;month?:string}){
    const {clientId,organizationId,profileId:createdById}=scope;
    const base={clientId,organizationId,createdById};
    return db.$transaction(async tx=>{
        if(b.mode==="releaseBank"){
            const link=await tx.invoicePayment.findFirst({where:{id:String(b.paymentId),clientId,organizationId,invoiceId:String(b.invoiceId),source:{in:["AUTO","BANK","CREDIT"]}}});
            if(!link)throw new ValidationError("La aplicación bancaria ya no está disponible.");
            await tx.invoicePayment.delete({where:{id:link.id}});
            await recordAudit(tx,{organizationId,actorProfileId:createdById,action:"bank.invoice_payment",targetType:"Client",targetId:clientId,metadata:{count:1,kind:"releaseBank"}});
            return {count:1};
        }
        if(b.mode==="confirmMatches")return confirmMatches(tx,scope,b);
        if(b.mode!=="allocate"&&b.mode!=="matchInvoices"&&b.mode!=="applyBank"&&b.mode!=="cashInvoice")throw new ValidationError("Operación no válida.");
        if(b.mode==="matchInvoices"&&!limit)throw new ValidationError("Revisá la vista previa del cruce antes de aplicarlo.");
        let count=0;
        for(const sales of typeof b.sales==="boolean"?[b.sales]:[true,false]){
            const {invoices,moves,credits}=await ledger(tx,scope,sales);
            if(b.mode==="allocate"){
                if(typeof b.sales!=="boolean")throw new ValidationError("Elegí el libro.");
                const bank=moves.find(m=>m.id===b.movementId);
                const credit=credits.find(c=>c.id===b.creditId);
                if((!bank&&!credit)||(bank&&credit))throw new ValidationError("Origen no disponible.");
                const available=bank?.amount.abs()??credit!.due;
                const rows=Object.entries(b).filter(([k,v])=>k.startsWith("part_")&&v!=="").map(([key,v])=>{
                    const i=invoices.find(i=>i.id===key.slice(5)&&i.doc===(bank??credit)!.doc);
                    const raw=String(v).replace(",",".");
                    if(!i||!/^\d{1,16}(\.\d{1,2})?$/.test(raw)||!D(raw).gt(0)||D(raw).gt(i.due))throw new ValidationError("Revisá ficha, importe y saldo de las facturas.");
                    const day=(bank??credit)!.date;
                    return {...base,invoiceId:i.id,amount:D(raw),movementId:bank?.id,creditId:credit?.id,source:bank?"BANK":"CREDIT",
                        date:new Date(i.date>day?i.date:day),reference:randomUUID()};
                });
                if(!rows.length||rows.length>500||sum(rows.map(r=>r.amount)).gt(available))throw new ValidationError("Aplicá hasta el saldo disponible en 1 a 500 facturas.");
                count=(await tx.invoicePayment.createMany({data:rows})).count;
                continue;
            }
            if(b.mode==="matchInvoices"){
                // Sólo conciliación automática interna y acotada; el botón manual pasa por la vista previa.
                const byId=new Map(moves.map(m=>[m.id,m])),lim=limit!;
                const data=safePairs(reviewMatches(invoices,moves)).flatMap(pair=>{
                    const m=byId.get(pair.movementId)!;
                    if(!(lim.statementId&&lim.statementId===m.statementId||lim.movementId===m.id||lim.account&&lim.account===m.financialAccountId&&m.date.startsWith(lim.month??"")))return [];
                    return [{...base,...pair,amount:m.amount.abs(),date:new Date(m.date),reference:"BANK:"+m.id,source:"AUTO"}];
                });
                if(data.length)count+=(await tx.invoicePayment.createMany({data})).count;
                continue;
            }
            const inv=invoices.find(i=>i.id===b.invoiceId);
            if(!inv||!inv.due.gt(0)||typeof b.sales!=="boolean")throw new ValidationError("Revisá la factura y su saldo.");
            const invoiceId=inv.id;
            if(b.mode==="applyBank"){
                const m=moves.find(m=>m.id===b.movementId&&m.doc===inv.doc&&m.date>=inv.date&&m.amount.abs().lte(inv.due));
                if(!m)throw new ValidationError("El movimiento no corresponde a la ficha, fecha o saldo.");
                await tx.invoicePayment.create({data:{...base,invoiceId,movementId:m.id,amount:m.amount.abs(),date:new Date(m.date),source:"BANK",reference:"BANK:"+m.id}});
            }else{
                const date=String(b.date),raw=String(b.amount).replace(",","."),ref=String(b.reference??"").trim().toUpperCase();
                if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||iso(new Date(date))!==date||date<inv.date||date>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date()))throw new ValidationError("Revisá la fecha de caja.");
                if(!/^\d{1,16}(\.\d{1,2})?$/.test(raw)||!D(raw).gt(0)||D(raw).gt(inv.due)||!ref||ref.length>48)throw new ValidationError("Revisá el importe y el número de recibo.");
                const reference=(sales?"COBRO:":"PAGO:")+ref;
                if(await tx.invoicePayment.findUnique({where:{clientId_reference:{clientId,reference}}}))throw new ValidationError("El recibo ya fue registrado.");
                const [year,month]=date.split("-").map(Number);
                if(await tx.period.findFirst({where:{clientId,organizationId,year,month,status:"CLOSED"}}))throw new ValidationError("El período del movimiento está cerrado.");
                const cp=inv.counterpartyDocNumber&&inv.counterpartyDocType!==null?await tx.clientCounterparty.findFirst({where:{clientId,organizationId,docType:inv.counterpartyDocType,docNumber:inv.counterpartyDocNumber}}):null;
                const code=cp?.category===(sales?"SALES":"PURCHASES")?cp.contraAccountCode:null;
                const acc=code?await tx.chartAccount.findFirst({where:{clientId,organizationId,code}}):null;
                if(code&&!acc)throw new ValidationError("Revisá la contrapartida de la ficha.");
                const amount=D(raw),memo=reference;
                const entry=await saveJournalEntry(tx,scope,{kind:"CASH_INVOICE",date,description:(reference+" · "+inv.label).slice(0,200),lines:[
                    {role:"CASH",debit:sales?amount:ZERO,credit:sales?ZERO:amount,memo},
                    {...(acc?{accountId:acc.id}:{role:sales?"CUSTOMERS" as const:"SUPPLIERS" as const}),counterpartyId:cp?.id,debit:sales?ZERO:amount,credit:sales?amount:ZERO,memo}
                ]},{periodId:null,sourceKey:"CAJA:"+reference}).catch(e=>{if(e instanceof JournalAccountError)throw new ValidationError(e.message);throw e;});
                await tx.invoicePayment.create({data:{...base,invoiceId,entryId:entry.id,date:new Date(date),amount,source:"CASH",reference}});
            }
            count++;
        }
        if(count)await recordAudit(tx,{organizationId,actorProfileId:createdById,action:"bank.invoice_payment",targetType:"Client",targetId:clientId,metadata:{count,kind:String(b.mode)}});
        return {count};
    },{isolationLevel:"Serializable",timeout:15000}).catch(e=>{
        // Concurrencia: otra sesión aplicó o modificó lo mismo. Nada quedó escrito (transacción revertida).
        if(e instanceof Prisma.PrismaClientKnownRequestError&&(e.code==="P2034"||e.code==="P2002"))
            throw new ConflictError("Otra operación cambió estos saldos al mismo tiempo. No se aplicó nada: recalculá la vista previa.");
        throw e;
    });
}

// ——— TES-02: vista previa y confirmación de los pares elegidos ———

const MONEY=/^\d{1,16}\.\d{2}$/;
const scopeOf=(b:Record<string,unknown>)=>{
    if(typeof b.sales!=="boolean")throw new ValidationError("Elegí el libro: cobranzas o pagos.");
    const query=typeof b.query==="string"?b.query.trim().slice(0,100):"";
    return {sales:b.sales,query};
};
export interface PreviewRow {
    movementId:string;date:string;account:string;description:string;counterparty:string;available:string;
    state:ReviewState;reason:ReviewReason;candidates:number;
    /** Factura propuesta (nombre de transporte: no es el modelo Prisma). */
    proposal:{id:string;label:string;date:string;due:string;apply:string;after:string}|null;
}
export interface MatchPreview {
    sales:boolean;scope:"book"|"filter";query:string;rows:PreviewRow[];hiddenByFilter:number;
    summary:Record<ReviewState,{count:number;amount:string}>;
}
type Ledger=Awaited<ReturnType<typeof ledger>>;
/** Arma la vista previa sobre el libro completo; el filtro sólo limita lo visible. */
export function buildPreview({invoices,moves}:Pick<Ledger,"invoices"|"moves">,sales:boolean,query:string):MatchPreview{
    const rows=reviewMatches(invoices,moves);
    const invById=new Map(invoices.map(i=>[i.id,i])),movById=new Map(moves.map(m=>[m.id,m]));
    const q=query.toLowerCase();
    const visible=q?rows.filter(r=>[r.invoiceId,...r.candidateIds].some(id=>id&&invById.get(id)?.label.toLowerCase().includes(q))):rows;
    const summary=Object.fromEntries(REVIEW_STATES.map(s=>[s,{count:0,amount:ZERO}])) as Record<ReviewState,{count:number;amount:Prisma.Decimal}>;
    const out=visible.map(r=>{
        const m=movById.get(r.movementId)!,available=m.amount.abs();
        summary[r.state].count++;summary[r.state].amount=summary[r.state].amount.add(available);
        const i=r.invoiceId?invById.get(r.invoiceId):undefined;
        const apply=i?(available.lt(i.due)?available:i.due):ZERO;
        return {movementId:m.id,date:m.date,account:m.financialAccount.label,description:m.description,
            counterparty:m.counterparty?.name??m.doc.split("|")[1]??"",available:available.toFixed(2),state:r.state,reason:r.reason,candidates:r.candidateIds.length,
            proposal:i?{id:i.id,label:i.label,date:i.date,due:i.due.toFixed(2),apply:apply.toFixed(2),after:i.due.minus(apply).toFixed(2)}:null};
    });
    return {sales,scope:q?"filter":"book",query,rows:out,hiddenByFilter:rows.length-visible.length,
        summary:Object.fromEntries(REVIEW_STATES.map(s=>[s,{count:summary[s].count,amount:summary[s].amount.toFixed(2)}])) as MatchPreview["summary"]};
}
/** Vista previa de sólo lectura: no escribe nada. */
export async function previewMatches(db:Db|PrismaClient,scope:{organizationId:string;clientId:string},b:Record<string,unknown>){
    const {sales,query}=scopeOf(b);
    return buildPreview(await ledger(db as Db,scope,sales),sales,query);
}
/**
 * Confirma sólo los pares elegidos. Recalcula en la transacción serializable con el
 * mismo cálculo de la vista previa y exige que cada par siga siendo único, con el
 * importe y el saldo esperados. Si alguno cambió, no aplica ninguno. Un reintento
 * del mismo lote ya aplicado devuelve el resultado previo sin repetir efectos.
 */
async function confirmMatches(tx:Db,scope:BankScope,b:Record<string,unknown>){
    const {clientId,organizationId,profileId:createdById}=scope;
    const {sales,query}=scopeOf(b);
    const raw=b.pairs;
    if(!Array.isArray(raw)||raw.length<1||raw.length>500)throw new ValidationError("Seleccioná entre 1 y 500 cruces de la vista previa.");
    const sel=raw.map(p=>{
        const o=(p&&typeof p==="object"?p:{}) as Record<string,unknown>;
        if(typeof o.movementId!=="string"||typeof o.invoiceId!=="string"||typeof o.amount!=="string"||typeof o.due!=="string"||!MONEY.test(o.amount)||!MONEY.test(o.due))
            throw new ValidationError("Cruce inválido: recalculá la vista previa.");
        return {movementId:o.movementId,invoiceId:o.invoiceId,amount:D(o.amount),due:D(o.due)};
    });
    if(new Set(sel.map(p=>p.movementId)).size!==sel.length||new Set(sel.map(p=>p.invoiceId)).size!==sel.length)throw new ValidationError("Hay cruces repetidos en la selección.");
    const {invoices,moves}=await ledger(tx,scope,sales);
    const rows=new Map(reviewMatches(invoices,moves).map(r=>[r.movementId,r]));
    const invById=new Map(invoices.map(i=>[i.id,i])),movById=new Map(moves.map(m=>[m.id,m]));
    const fresh=[],already=[],stale=[];
    for(const p of sel){
        const r=rows.get(p.movementId),m=movById.get(p.movementId),i=invById.get(p.invoiceId);
        if(r?.state==="UNIQUE"&&r.invoiceId===p.invoiceId&&m&&i&&m.amount.abs().eq(p.amount)&&i.due.eq(p.due)){fresh.push({p,m});continue;}
        const prev=await tx.invoicePayment.findUnique({where:{clientId_reference:{clientId,reference:"BANK:"+p.movementId}}});
        if(prev&&prev.organizationId===organizationId&&prev.invoiceId===p.invoiceId&&prev.amount.eq(p.amount))already.push(p);
        else stale.push(p);
    }
    if(stale.length||(already.length&&fresh.length))
        throw new ConflictError((stale.length||already.length)+" cruce(s) cambiaron desde la vista previa. No se aplicó ninguno: recalculá la vista previa.");
    if(!fresh.length)return {count:0,already:already.length,total:"0.00"};
    for(const month of new Set(fresh.map(f=>f.m.date.slice(0,7)))){
        const [year,mm]=month.split("-").map(Number);
        if(await tx.period.findFirst({where:{clientId,organizationId,year,month:mm,status:"CLOSED"}}))
            throw new ValidationError("El período "+month.split("-").reverse().join("/")+" está cerrado: no se aplicó ningún cruce.");
    }
    const data=fresh.map(({p,m})=>({clientId,organizationId,createdById,invoiceId:p.invoiceId,movementId:m.id,amount:p.amount,date:new Date(m.date),reference:"BANK:"+m.id,source:"AUTO"}));
    const count=(await tx.invoicePayment.createMany({data})).count;
    const total=sum(data.map(d=>d.amount)).toFixed(2);
    await recordAudit(tx,{organizationId,actorProfileId:createdById,action:"bank.invoice_payment",targetType:"Client",targetId:clientId,
        metadata:{count,kind:sales?"confirmMatches:sales":"confirmMatches:purchases",scope:query?"filter":"book",total}});
    return {count,already:0,total};
}

export async function reconcile(db:PrismaClient,scope:BankScope,limit:NonNullable<Parameters<typeof applyPayment>[3]>){
    try{return (await applyPayment(db,scope,{mode:"matchInvoices"},limit)).count;}
    catch{return null;}
}
