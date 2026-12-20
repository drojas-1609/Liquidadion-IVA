import type { Workpaper } from "./iibb/cm-workpaper";
import type { LiquidationDTO } from "./serializers";

export type Amounts=Record<string,string>;
export function cents(value:string){
    if(!/^\d+$/.test(value)) throw Error("Saldo CM inválido");
    const n=value.padStart(3,"0");
    return n.slice(0,-2)+"."+n.slice(-2);
}
export function balancesFromClose(summary:unknown, cm?:Workpaper["balances"],local?:string|null):Amounts {
    const s=summary as {liquidation?:LiquidationDTO; filing?:{values:Amounts}}|undefined;
    const result:Amounts={};
    function add(key:string,value?:string){
        if(value && /^\d+(\.\d{1,2})?$/.test(value) && Number(value)>0) result[key]=value;
    }
    if(s?.filing){
        for(const [key,value] of Object.entries(s.filing.values))
            if(key==="IVA libre"||key==="IVA técnico a favor"||/^\d{3} a favor$/.test(key)) add(key,value);
        return result;
    }
    add("IVA libre",s?.liquidation?.iva?.freeBalanceInFavor);
    add("IVA técnico a favor",s?.liquidation?.iva?.technicalBalanceInFavor);
    for(const row of cm??[]) add(row.code+" a favor",cents(row.favor));
    if(local&&!cm) add(local+" a favor",s?.liquidation?.iibb?.balanceTaxpayer);
    return result;
}

export function expectedFiling(iva:boolean,codes:string[],cm:Workpaper["balances"]|null,l:LiquidationDTO|null){
    const amounts:Amounts={};
    if(iva && l) Object.assign(amounts,{"IVA a pagar":l.iva.balanceToPay,"IVA libre":l.iva.freeBalanceInFavor,"IVA técnico a favor":l.iva.technicalBalanceInFavor});
    for(const code of codes){
        const row=cm?.find(r=>r.code===code);
        if(row){
            amounts[code+" a pagar"]=cents(row.payable);
            amounts[code+" a favor"]=cents(row.favor);
        }else if(!cm&&l){
            amounts[code+" a pagar"]=l.iibb.balanceDgr;
            amounts[code+" a favor"]=l.iibb.balanceTaxpayer;
        }else return null;
    }
    return iva&&!l?null:amounts;
}

export function compareFiling(expected:Amounts,input:unknown){
    const data=input as {values?:Amounts;files?:Amounts;reason?:string;expected?:Amounts}|null;
    const files:Amounts={},values:Amounts={},differences:Amounts={};
    for(const [key,amount] of Object.entries(expected)){
        const tax=key.startsWith("IVA")?"IVA":"IIBB";
        const digest=data?.files?.[tax];
        const v=data?.values?.[key];
        if(typeof digest!=="string"||!/^[a-f0-9]{64}$/.test(digest)||typeof v!=="string"||!/^\d{1,15}([.,]\d{1,2})?$/.test(v)||data?.expected?.[key]!==amount)return null;
        files[tax]=digest;
        const [whole,part=""]=v.replace(",",".").split(".");
        values[key]=BigInt(whole).toString()+"."+part.padEnd(2,"0");
        if(values[key]!==amount) differences[key]=values[key];
    }
    const reason=typeof data?.reason==="string"?data.reason.trim().slice(0,500):"";
    if(Object.keys(differences).length&&reason.length<10)return null;
    return {files,expected,values,differences,reason};
}
