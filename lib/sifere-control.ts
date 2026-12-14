import {units} from "./iibb/cm-draft";

const titles=["RETENCIONES","RECAUDACIONES_BANCARIAS","PERCEPCIONES","PERCEPCIONES_ADUANERAS"];
export const labels=["RETENCION IIBB","SIRCREB","PERCEPCION IIBB","Percepciones aduaneras"];
export type Registered={code:string|null;type:string;amount:string;reported:boolean};
export function compareSifere(rows:unknown[][],records:Registered[]){
    const headers=["JURISDICCION",...titles.flatMap(t=>["TOTAL_"+t,"CANTIDAD_"+t])];
    if(rows.length<2||rows.length>25||rows[0].length!==9||headers.some((h,i)=>rows[0][i]!==h))
        throw Error("Seleccioná el Excel original excelDeduccPais con las nueve columnas.");
    const seen=new Set<string>();
    const result=rows.slice(1).flatMap(row=>{
        const code=/^(90[1-9]|91\d|92[0-4])\s*-/.exec(String(row[0]))?.[1];
        if(!code||seen.has(code)||row.length!==9)throw Error("Jurisdicción inválida, repetida o incompleta.");
        seen.add(code);
        return labels.map((type,k)=>{
            const count=String(row[2*k+2]);
            if(!/^\d{1,8}$/.test(count))throw Error("Cantidad inválida en "+code);
            const total=units(String(row[2*k+1]),2);
            const matches=records.filter(r=>r.code===code&&r.type===type);
            const imported=matches.filter(r=>r.reported);
            const sum=(list:Registered[])=>list.reduce((a,r)=>a+BigInt(r.amount),BigInt(0));
            return {code,type,total,count:Number(count),imported:sum(imported),qty:imported.length,local:sum(matches)-sum(imported),localCount:matches.length-imported.length,missing:false};
        });
    });
    for(const r of records)if(!seen.has(r.code??"")&&labels.includes(r.type)){
        const code=r.code??"Sin jurisdicción";
        const item=result.find(x=>x.code===code&&x.type===r.type);
        if(item){
            if(r.reported){item.imported+=BigInt(r.amount);item.qty++}
            else{item.local+=BigInt(r.amount);item.localCount++}
        }else result.push({code,type:r.type,total:BigInt(0),count:0,imported:r.reported?BigInt(r.amount):BigInt(0),qty:+r.reported,local:r.reported?BigInt(0):BigInt(r.amount),localCount:+!r.reported,missing:true});
    }
    return result;
}
