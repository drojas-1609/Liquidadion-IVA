import type {TaxRecord} from "@prisma/client";
import {validCuit} from "../tax-import/common";
import {voucherType} from "../invoice-model";
import {ConflictError} from "../auth/errors";
import type {F5680Record,F5680Kind} from "./f5680";

type Row=F5680Record&Pick<TaxRecord,"jurisdictionCode"|"baseAmount"|"bankExtra">;
export function lotLine(dest:"SIFERE"|"ESICOL",kind:F5680Kind,r:Row){
    const fail=(msg:string):never=>{throw new ConflictError("Registro "+r.id+" · "+msg);};
    function digits(x:unknown,n:number){
        const s=String(x??"").replace(/^0+(?=\d)/,"");
        return /^\d+$/.test(s)&&s.length<=n?s.padStart(n,"0"):fail("Falta un número o excede "+n+" posiciones.");
    }
    function value(x:Row["baseAmount"],n:number){
        if(!x||x.isZero())return fail("Falta el importe o la base.");
        const sign=x.lt(0)&&dest==="SIFERE"?"-":"";
        const v=sign+x.abs().toFixed(2).replace(".",dest==="SIFERE"?",":".").padStart(n-sign.length,"0");
        return v.length===n?v:fail("Importe fuera de rango.");
    }
    const code=r.jurisdictionCode??"",cuit=r.agentCuit??"";
    if(!/^(90[1-9]|91\d|92[0-4])$/.test(code)||dest==="ESICOL"&&code!=="901")fail("Revisá la jurisdicción.");
    if(!validCuit(cuit))fail("Revisá el CUIT del agente.");
    if(r.type==="SIRTAC")fail("SIRTAC requiere un diseño separado.");
    const [y,m,d]=r.date.toISOString().slice(0,10).split("-");
    const head=code+cuit.slice(0,2)+"-"+cuit.slice(2,10)+"-"+cuit.slice(10);
    if(kind==="bancarias"){
        if(!/^\d{22}$/.test(r.cbu??"")||r.amount.lte(0))fail("Revisá CBU e importe.");
        if(dest==="ESICOL"){
            if(!/^[ A-Za-z0-9]{6}$/.test(r.bankExtra??""))fail("Faltan los seis caracteres del banco.");
            return cuit+y+m+d+value(r.amount,16)+r.bankExtra+r.cbu;
        }
        if(!/^(CAP|CCP)$/.test(r.bankExtra??""))fail("Falta tipo de cuenta CAP o CCP.");
        return head+y+"/"+m+r.cbu+r.bankExtra+value(r.amount,11);
    }
    if(kind==="retenciones"&&r.amount.lt(0))fail("Retención negativa a revisar.");
    if(dest==="ESICOL"&&kind==="retenciones")return cuit+y+m+d+digits(r.certificateNumber,8)+value(r.baseAmount,16)+value(r.amount,16);
    const vt=r.invoice?.voucherCode?voucherType(r.invoice.voucherCode):null;
    const type=r.voucherKind??(vt?.kind==="INVOICE"?"F":vt?.kind==="CREDIT_NOTE"?"C":vt?.kind==="DEBIT_NOTE"?"D":"");
    const letter=r.voucherLetter??vt?.letter??"";
    if(!/^[FRCD]$/.test(type)||!(dest==="SIFERE"?/^[ABCEM]$/:/^[ABCMT]$/).test(letter))fail("Revisá tipo y letra del comprobante.");
    if((type==="C")!==r.amount.lt(0))fail("Revisá el signo de la deducción.");
    const date=head+d+"/"+m+"/"+y;
    if(kind==="retenciones")return date+digits(r.pointOfSale,4)+digits(r.certificateNumber,16)+type+letter+digits(r.voucherNumber,20)+value(r.amount,11);
    const split=r.voucherNumber?.match(/^(\d{1,5})-(\d{1,8})$/);
    const pv=digits(r.invoice?.pointOfSale??r.pointOfSale??split?.[1],4);
    const num=digits(r.invoice?.number??split?.[2]??r.voucherNumber,8);
    if(dest==="ESICOL")return cuit+num+y+m+d+pv+value(r.baseAmount,16)+value(r.amount,16)+type+letter;
    return date+pv+num+type+letter+value(r.amount,11);
}
