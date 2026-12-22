import type { Prisma, TaxRecord } from "@prisma/client";
import { signedPerception } from "./invoice-perceptions";

type Purchase = {id:string; pointOfSale:number; number:number; counterpartyDocNumber:string|null;
    voucherCode:number|null; voucherDate:Date|null; date:Date|null;
    iibbPerceptionAmount:Prisma.Decimal|null; otherTaxesAmount:Prisma.Decimal|null};
type Entry = Pick<TaxRecord,"type"|"date"|"invoiceId"|"agentCuit"|"amount"|"importSource"|"jurisdictionCode"|"voucherNumber"|"certificateNumber"|"description"|"pointOfSale">;

export function reviewIibb(purchases:Purchase[], entries:Entry[]){
    const docs = new Map(purchases.map(i=>[i.id,i]));
    const linked = new Set<string>();
    const rows = [];
    for(const t of entries){
        if(t.type!=="PERCEPCION IIBB" && t.type!=="RETENCION IIBB") continue;
        const inv=t.invoiceId && t.type==="PERCEPCION IIBB" ? docs.get(t.invoiceId) : undefined;
        if(inv) linked.add(inv.id);
        const physical=inv?.iibbPerceptionAmount && !inv.iibbPerceptionAmount.isZero()
            ? signedPerception(inv,inv.iibbPerceptionAmount) : null;
        const bank=t.importSource?.startsWith("MOV#");
        const source=bank?"Extracto":t.importSource ? "Fisco" : inv ? "Compra" : "Manual";
        const issues:string[]=[];
        if(!t.jurisdictionCode) issues.push("Falta jurisdicción");
        if(!t.importSource) issues.push("Sin cruce fiscal confirmado");
        if(bank)issues.push("Pendiente de cruce con el organismo");
        else if(t.importSource && !physical) issues.push(t.type==="RETENCION IIBB"?"Controlar certificado":"Revisar respaldo físico");
        if(physical && !physical.equals(t.amount)) issues.push("Importe distinto");
        if(inv && t.agentCuit && inv.counterpartyDocNumber && t.agentCuit!==inv.counterpartyDocNumber) issues.push("CUIT distinto");
        if(inv && t.pointOfSale && Number(t.pointOfSale)!==inv.pointOfSale) issues.push("PDV distinto");
        rows.push({date:t.date,type:t.type,code:t.jurisdictionCode,agent:t.agentCuit??inv?.counterpartyDocNumber,
            ref:inv?inv.pointOfSale+"-"+inv.number:t.certificateNumber??[t.pointOfSale,t.voucherNumber].filter(Boolean).join("-"),
            note:t.description,source,physical,amount:t.amount,issues});
    }
    for(const i of purchases){
        if(linked.has(i.id))continue;
        const physical=i.iibbPerceptionAmount && !i.iibbPerceptionAmount.isZero()?signedPerception(i,i.iibbPerceptionAmount):null;
        if(!physical && !i.otherTaxesAmount?.gt(0))continue;
        rows.push({date:i.voucherDate??i.date,type:physical?"PERCEPCION IIBB":"Otros tributos",code:null,agent:i.counterpartyDocNumber,
            ref:i.pointOfSale+"-"+i.number,source:"Compra",physical,amount:null,note:null,
            issues:[physical?"Sin deducción vinculada":"Verificar desglose del ticket"]});
    }
    return rows;
}
