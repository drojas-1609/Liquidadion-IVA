import * as XLSX from "xlsx";
import { D, sum } from "../decimal";
import { ValidationError } from "../auth/errors";
import type { Prisma } from "@prisma/client";

const required = ["SOURCE_ID","TRANSACTION_TYPE","TRANSACTION_AMOUNT","SETTLEMENT_DATE","REAL_AMOUNT","FEE_AMOUNT","TAXES_AMOUNT"];
function fail(message:string):never { throw new ValidationError(message,"file"); }

export function readSettlement(bytes:Uint8Array){
    let book;
    try { book=XLSX.read(bytes,{type:"array",sheets:0,sheetRows:10002}); }
    catch { fail("No se pudo leer el Excel."); }
    const sheet=book.Sheets[book.SheetNames[0]];
    if(!sheet?.["!ref"]) return null;
    const range=XLSX.utils.decode_range(sheet["!fullref"]||sheet["!ref"]);
    if(range.e.c>64) fail("Demasiadas columnas en la planilla.");
    const header=XLSX.utils.sheet_to_json<string[]>(sheet,{header:1,range:{s:{r:0,c:0},e:{r:0,c:range.e.c}},defval:""})[0]??[];
    if(!header.includes("SOURCE_ID"))return null;
    if(book.SheetNames.length!==1||range.e.r>10000||required.some(k=>header.filter(h=>h===k).length!==1)||
        Object.values(sheet).some(c=>c?.f))fail("Usá el reporte original de Mercado Pago, sin fórmulas y con una sola hoja de hasta 10.000 operaciones.");
    const raw=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,blankrows:false,defval:""}).slice(1);
    if(!raw.length)fail("El reporte no contiene movimientos.");
    const seen=new Set<string>();
    const rows=raw.map((row,index)=>{
        const field=(name:string)=>String(row[header.indexOf(name)]).trim();
        const error=(why:string)=>fail("Mercado Pago · fila "+(index+2)+" · "+why);
        function amount(key:string){
            const v=field(key);
            if(!/^-?\d{1,15}(\.\d{1,2})?$/.test(v))error("Importe inválido en "+key);
            return D(v);
        }
        const ref=field("SOURCE_ID"),type=field("TRANSACTION_TYPE");
        if(!/^\d{4,40}$/.test(ref)||!type||type.length>60||!Number.isSafeInteger(Number(ref))&&typeof row[header.indexOf("SOURCE_ID")]==="number")error("Identificador o tipo inválido.");
        const stamp=field("SETTLEMENT_DATE");
        if(!/^20\d\d-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(stamp)||!Number.isFinite(Date.parse(stamp))||
            new Date(stamp.slice(0,10)).toISOString().slice(0,10)!==stamp.slice(0,10))error("Fecha de liquidación inválida.");
        const date=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date(stamp));
        const gross=amount("TRANSACTION_AMOUNT"),fee=amount("FEE_AMOUNT"),tax=amount("TAXES_AMOUNT"),net=amount("REAL_AMOUNT");
        if(!gross.plus(fee).plus(tax).eq(net))error("Bruto, comisión e impuestos no coinciden con el neto.");
        const key=JSON.stringify([ref,type,stamp,net.toFixed(2)]);
        if(seen.has(key))error("Operación repetida.");
        seen.add(key);
        return {ref,date,type,gross:gross.toFixed(2),fee:fee.toFixed(2),deduction:tax.negated().toFixed(2),net:net.toFixed(2)};
    });
    const ym=rows[0].date.slice(0,7);
    if(rows.some(r=>!r.date.startsWith(ym)))fail("Descargá un solo mes de liquidaciones de Mercado Pago en horario argentino.");
    return {ym,rows};
}

type Movement={reference:string|null;amount:Prisma.Decimal};
type Fiscal={amount:Prisma.Decimal;jurisdictionCode:string|null};
export function compareMP(report:NonNullable<ReturnType<typeof readSettlement>>,moves:Movement[],records:Fiscal[]){
    const counts=new Map<string,number>();
    for(const m of moves){
        const key=m.reference+"|"+m.amount.toFixed(2);
        counts.set(key,(counts.get(key)??0)+1);
    }
    const rows=report.rows.map(r=>{
        const key=r.ref+"|"+r.net;
        const available=counts.get(key)??0;
        if(available)counts.set(key,available-1);
        return {...r,matched:available>0};
    });
    const matched=rows.filter(r=>r.matched).length;
    const taxes=sum(rows.map(r=>r.deduction));
    const official=sum(records.map(r=>r.amount));
    const fiscal=Array.from(new Set(records.map(r=>r.jurisdictionCode))).map(code=>({
        code,amount:sum(records.filter(r=>r.jurisdictionCode===code).map(r=>r.amount)).toFixed(2)
    }));
    return {ym:report.ym,rows,matched,other:moves.length-matched,affected:rows.filter(r=>!D(r.deduction).isZero()).length,
        taxes:taxes.toFixed(2),official:records.length?official.toFixed(2):null,fiscal,
        difference:records.length?taxes.minus(official).toFixed(2):null,
        net:sum(rows.map(r=>r.net)).toFixed(2)};
}
export type MPControl=ReturnType<typeof compareMP>&{account:string;periodId:string|null};
