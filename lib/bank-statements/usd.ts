import { D, roundMoney, sum } from "../decimal";
import { ValidationError } from "../auth/errors";

const invalid=(message:string):never=>{throw new ValidationError(message,"usd");};
function decimal(raw:unknown,label:string,rate=false){
    const value=typeof raw==="string"?raw.trim().replace(",","."):"";
    if(!(rate?/^\d{1,8}(\.\d{1,4})?$/:/^-?\d{1,13}(\.\d{1,2})?$/).test(value))
        invalid("Revisá "+label+". Usá valores sin separador de miles.");
    const n=D(value);
    if(rate&&!n.gt(0))invalid("La cotización debe ser mayor a cero.");
    return n;
}
function ars(value:ReturnType<typeof D>){
    const rounded=roundMoney(value);
    if(rounded.abs().gte("10000000000000"))invalid("El importe en pesos supera el máximo admitido.");
    return rounded;
}
export function fxDifference(opening:ReturnType<typeof D>,closing:ReturnType<typeof D>,net:ReturnType<typeof D>){
    return ars(closing.minus(opening).minus(net));
}
export function convertUsd(input:Record<string,unknown>){
    const ym=String(input.month);
    if(!/^20\d\d-(0[1-9]|1[012])$/.test(ym))invalid("Elegí el mes del extracto.");
    const dateFrom=ym+"-01";
    const dateTo=new Date(Date.UTC(+ym.slice(0,4),+ym.slice(5),0)).toISOString().slice(0,10);
    const usdOpening=decimal(input.usdOpening,"el saldo inicial en USD");
    const opening=decimal(input.opening,"el saldo inicial contable en pesos");
    const usdClosing=decimal(input.usdClosing,"el saldo final en USD");
    const exchangeRate=decimal(input.rate,"el tipo de cambio de cierre",true);
    if(usdOpening.cmp(0)!==opening.cmp(0))invalid("Los saldos iniciales en pesos y dólares deben tener el mismo signo o ser ambos cero.");
    if(typeof input.text!=="string"||input.text.length>500000)return invalid("Revisá el detalle. Se admiten hasta 500.000 caracteres.");
    const lines=input.text.split(/\r?\n/).filter(l=>l.trim());
    if(lines.length>2000)invalid("Se admiten hasta 2.000 movimientos del mes.");
    let previous=dateFrom,balance=opening;
    const refs=new Set<string>();
    const rows=lines.map((line,i)=>{
        const parts=line.split(line.includes("\t")?"\t":";").map(s=>s.trim());
        const [day,description,raw,tc,reference=""]=parts;
        const pos="fila "+(i+1);
        const date=day.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/,(_,d,m,y)=>y+"-"+m.padStart(2,"0")+"-"+d.padStart(2,"0"));
        if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<previous||date>dateTo||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
            invalid("Revisá fecha, período y orden en "+pos+".");
        previous=date;
        if(!description||description.length>420||parts.length>5||reference.length>40)invalid("Revisá concepto y referencia en "+pos+".");
        const usdAmount=decimal(raw,pos),rate=decimal(tc,pos,true);
        const amount=ars(usdAmount.times(rate));
        if(amount.isZero())invalid("Importe nulo en "+pos+".");
        if(reference&&refs.has(reference))invalid("Referencia duplicada en "+pos+".");
        if(reference)refs.add(reference);
        balance=ars(balance.plus(amount));
        return {date,description,reference,usdAmount,rate,amount,balance};
    });
    if(!usdOpening.plus(sum(rows.map(r=>r.usdAmount))).eq(usdClosing))invalid("El saldo inicial más los movimientos no coincide con el saldo final en USD.");
    const closing=ars(usdClosing.times(exchangeRate));
    const inflows=ars(sum(rows.filter(r=>r.amount.gt(0)).map(r=>r.amount)));
    const outflows=ars(sum(rows.filter(r=>r.amount.lt(0)).map(r=>r.amount)));
    const difference=fxDifference(opening,closing,inflows.plus(outflows));
    return {dateFrom,dateTo,opening,closing,usdOpening,usdClosing,exchangeRate,inflows,outflows,difference,rows};
}
