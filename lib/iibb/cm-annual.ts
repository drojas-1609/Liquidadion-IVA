import {units} from "./cm-draft";

export function annual(text:string, year:string, codes:string[]) {
    if(!/^20\d\d$/.test(year)||!codes.length) throw Error("Revisá año y jurisdicciones.");
    const result = new Map(codes.map(c=>[c,Array<bigint>(4).fill(BigInt(0))]));
    const seen=new Set<string>();
    for(const line of text.trim().split(/\r?\n/)){
        const [period,code,...values]=line.split(/[;\t]/).map(v=>v.trim());
        const totals=result.get(code);
        if(!totals||!/^\d{4}(0[1-9]|1[0-2])$/.test(period)||!period.startsWith(year)||values.length!==4)
            throw Error("Revisá período, jurisdicción y las cuatro columnas de importes.");
        const key=period+"-"+code;
        if(seen.has(key)) throw Error("Anticipo repetido "+key);
        seen.add(key);
        values.forEach((v,i)=>totals[i]+=units(v,2));
    }
    for(const c of codes) for(let i=1;i<=12;i++){
        const key=year+String(i).padStart(2,"0")+"-"+c;
        if(!seen.has(key)) throw Error("Falta el anticipo "+key+". Si hubo alta o cese parcial, revisá manualmente.");
    }
    return Array.from(result.entries());
}

export function studio(data:FormData,codes:string[]){
    const active=codes.filter(c=>data.has("active"+c));
    if(active.length<2) throw Error("Marcá al menos dos oficinas.");
    return codes.map(c=>{
        if(!active.includes(c))return BigInt(0);
        if(data.has("first"))return BigInt(100);
        const parts=["rent","services","admin","other","shared"].map(k=>units(String(data.get(k+c)??"").trim()||"0",2));
        if(parts[4] && !String(data.get("note"+c)??"").trim())throw Error("Justificá el prorrateo de gastos comunes de "+c);
        return parts.reduce((a,b)=>a+b);
    });
}
