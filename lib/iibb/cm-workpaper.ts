import { studio } from "./cm-annual";
import { units } from "./cm-draft";
import { settlement, type Group, type Credit } from "./cm-settlement";

export type Workpaper = {
    fields: Record<string,string>;
    signature: string;
    savedAt: string;
    balances: { code:string; payable:string; favor:string }[];
};
export function calculateCM({codes,groups,credits,rates}:{
    codes:string[];groups:Group[];credits:Credit[];rates:Record<string,string>
}, fields:Record<string,string>,vat?:string[]){
    const data = new FormData();
    for(const [key,value] of Object.entries(fields)){
        if(!/^(office|first|place\d+|manual\d+-\d{3}|(active|rent|services|admin|other|shared|note|cu|prior|payment|debit)\d{3})$/.test(key)
            || typeof value!=="string" || value.length>(key.startsWith("note")?500:40)) throw Error("Revisá los datos y la extensión de las notas.");
        data.set(key,value);
    }
    if(data.get("office")==="multi") studio(data,codes).forEach((v,i)=>data.set("cost"+codes[i],String(v/BigInt(100))+"."+String(v%BigInt(100)).padStart(2,"0")));
    const adjustments=Object.fromEntries(codes.flatMap(c=>["prior","payment","debit"].map(k=>[k+c,units(String(data.get(k+c)??"").trim(),2)])));
    const rows=settlement(codes,groups,credits,key=>{
        if(key.startsWith("rate")){
            const rate=rates[key.slice(4)];
            if(rate==null) throw Error("Configurá las alícuotas pendientes.");
            return rate==="EXEMPT"?"0":rate;
        }
        return String(data.get(key)??"");
    },vat);
    return {rows,adjustments};
}
