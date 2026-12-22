export type Purchase = {month:number; supplier:string; label:string; destination:string; total:string; base:string};
const digits=(s:string)=>s.replace(/\D/g,"");
function cents(value:string){
    if(!/^-?\d{1,15}(\.\d{1,2})?$/.test(value))throw Error("Revisá los importes del archivo.");
    const [a,b=""]=value.replace("-","").split(".");
    return BigInt(a+b.padEnd(2,"0"))*(value.startsWith("-")?BigInt(-1):BigInt(1));
}
export function readPurchases(rows:string[][],cuit:string,year:number){
    const tax=rows.find(r=>r[0]?.trim()==="CUIT:");
    if(digits(cuit).length!==11||digits(tax?.[1]??"")!==digits(cuit))throw Error("El CUIT del libro no coincide con el cliente.");
    const header=rows.findIndex(r=>r[0]==="Fecha"&&r[1]==="Comprobante"&&r[5]==="Importe"&&r[8]==="Total"&&r[10]==="Provincia destino");
    if(header<0)throw Error("Usá el Excel Comprobantes de compras de Aconpy.");
    const seen=new Set<string>();
    const purchases:Purchase[]=[];
    for(const r of rows.slice(header+1)){
        if(!r.some(Boolean))continue;
        const date=/^\d{2}\/(0[1-9]|1[012])\/(\d{4})$/.exec(r[0]);
        if(!date)throw Error("Hay una fecha ilegible. Revisá el libro.");
        if(Number(date[2])!==year)continue;
        if(!r[2]||!/^N[CD] |^FC /.test(r[1])||r[3]!=="PESOS")throw Error("Revisá proveedor, tipo y moneda de las compras.");
        const key=JSON.stringify([r[2],r[1]]);
        if(seen.has(key))throw Error("Hay comprobantes repetidos en el libro.");
        seen.add(key);
        const sign=r[1].startsWith("NC ")?BigInt(-1):BigInt(1);
        const signed=(s:string)=>{const n=cents(s);return String((n<0?-n:n)*sign);};
        purchases.push({supplier:r[2],month:Number(date[1]),label:r[0]+" · "+r[1],destination:r[10]||"",total:signed(r[8]),base:signed(r[5])});
    }
    if(!purchases.length)throw Error("El libro no contiene compras del año solicitado.");
    return purchases;
}
export function officeSummary(items:Purchase[],choices:Record<number,string>,codes:string[],basis:"total"|"base"){
    const sums=new Map(codes.map(c=>[c,BigInt(0)]));
    const months=new Set<number>();
    let pending=0,excluded=0;
    items.forEach((r,i)=>{
        months.add(r.month);
        const code=choices[i];
        if(code==="omit")excluded++;
        else if(!sums.has(code))pending++;
        else sums.set(code,sums.get(code)!+BigInt(r[basis]));
    });
    const missing=Array.from({length:12},(_,i)=>i+1).filter(m=>!months.has(m));
    return {sums,pending,excluded,missing};
}
