import type {BankMovement, FinancialAccount, TaxRecord} from "@prisma/client";
import {JURISDICTIONS} from "../iibb/jurisdictions";

export type Movement = Pick<BankMovement,"id"|"date"|"originDate"|"amount"|"usdAmount"|"description"|"reference"|"statementId"> & {
    financialAccount: Pick<FinancialAccount,"label"|"currency"|"format"|"accountRef">
};
type RecordRow = Pick<TaxRecord,"id"|"date"|"amount"|"agentCuit"|"type"|"voucherNumber"|"certificateNumber"|"jurisdictionCode"|"evidence"|"review"|"importSource"|"cbu"|"fromInvoice">;
type Client = {iibbRegistration:string|null;jurisdictions:{jurisdictionCode:string}[]};
const normalize=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[.]/g,"");
const provinces=JURISDICTIONS.map(j=>[j.code,normalize(j.name)] as const);
const aliases=[["901","CABA"],["902","BS AS"],["902","BSAS"],["902","PBA"],["920","STA CRUZ"],["921","STA FE"]] as const;
function jurisdiction(text:string,c:Client){
    const codes=new Set([...provinces,...aliases].filter(([,name])=>text.includes(name)).map(([code])=>code));
    for(const m of text.matchAll(/\b(?:JUR(?:ISDICCION)?|IIBB|INGRESOS BRUTOS|SIRCREB|SIRTAC)\s*[-:]?\s*(90[1-9]|91\d|92[0-4])\b/g))codes.add(m[1]);
    if(text.includes("CIUDAD AUTONOMA DE BUENOS AIRES")) codes.delete("902");
    if(codes.size===1)return [...codes][0];
    if(!codes.size&&c.iibbRegistration==="LOCAL"&&c.jurisdictions.length===1)return c.jurisdictions[0].jurisdictionCode;
    return null;
}
export function identify(m:Movement,c:Client){
    const s=normalize(m.description);
    if(m.amount.isZero()||m.financialAccount.currency==="USD"||m.usdAmount?.abs().gt(0))return null;
    const vat=/\bIVA\b/.test(s), gross=/\b(IIBB|ING(?:RESOS)? BRUTOS|SIRCREB|SIRTAC|SIRCUPA)\b/.test(s);
    if(vat===gross||/\b(GANANCIAS|GAN|SUSS|ADUANA|PAIS|SIRCREB.*SIRTAC)\b/.test(s))return null;
    const perc=/\bPERC(?:EP(?:CION(?:ES)?)?)?\b/.test(s);
    const ret=/\bRET(?:EN(?:CION(?:ES)?)?)?\b/.test(s);
    const regime=/\bSIRCUPA\b/.test(s)?"RETENCION IIBB":/\bSIRCREB\b/.test(s)?"SIRCREB":/\bSIRTAC\b/.test(s)?"SIRTAC":null;
    if(!regime&&perc===ret)return null;
    if(m.amount.gt(0)&&!(/\b(REVERSA|REVERSO|ANULACION|DEVOLUCION|ESTORNO)\b/.test(s)))return null;
    const type=regime??((perc?"PERCEPCION ":"RETENCION ")+(vat?"IVA":"IIBB"));
    const jurisdictionCode=gross?jurisdiction(s,c):null;
    const agentCuit=s.match(/\b\d{2}-?\d{8}-?\d\b/)?.[0].replace(/-/g,"")??
        (/^(BNA|CARD_BNA_)/.test(m.financialAccount.format)?"30500010912":null);
    return {m,type,jurisdictionCode,agentCuit,amount:m.amount.neg(),unresolved:gross&&!jurisdictionCode};
}
type Item=NonNullable<ReturnType<typeof identify>>;
const digits=(s:string|null)=>s?.replace(/\D/g,"").replace(/^0+/,"")??"";
function score(x:Item,t:RecordRow){
    if(t.type!==x.type||t.jurisdictionCode!==x.jurisdictionCode||x.amount.isNeg()!==t.amount.isNeg())return 0;
    if(x.agentCuit&&t.agentCuit&&x.agentCuit!==t.agentCuit)return 0;
    const {m}=x;
    if(t.cbu&&m.financialAccount.accountRef.length===22&&t.cbu!==m.financialAccount.accountRef)return 0;
    if(t.type==="SIRCREB"&&t.cbu&&t.cbu!==m.financialAccount.accountRef)return 0;
    const sameDay=[m.date,m.originDate].some(d=>d?.getTime()===t.date.getTime());
    const ref=digits(t.certificateNumber||t.voucherNumber);
    const sameRef=ref.length>=5&&(digits(m.reference)===ref||m.description.split(/[^0-9-]+/).some(v=>digits(v)===ref));
    // SIFERE y SIT pueden informar solo el mes y el CBU.
    const byAccount=t.type==="SIRCREB"&&!!t.cbu&&t.cbu===m.financialAccount.accountRef;
    if(!sameDay&&!sameRef&&!(byAccount&&x.amount.eq(t.amount)))return 0;
    const agent=!!x.agentCuit&&x.agentCuit===t.agentCuit;
    const exact=x.amount.eq(t.amount);
    if(!exact&&!sameRef&&!agent)return 0;
    if(!sameRef&&ref.length>=5&&digits(m.reference).length>=5&&!exact)return 0;
    return (sameRef?8:0)+(exact?4:0)+(sameDay?2:0)+(agent?1:0);
}

// Cada respaldo puede utilizarse una sola vez. En un empate no asignar por orden de lectura.
export function plan(moves:Movement[],taxes:RecordRow[],client:Client,newStatement?:string){
    const bank=new Map(taxes.filter(t=>t.importSource?.startsWith("MOV#")).map(t=>[t.importSource,t]));
    const used=new Set(taxes.flatMap(t=>t.evidence?.match(/MOV#[a-z0-9_-]+/ig)??[]));
    const official=taxes.filter(t=>!t.importSource?.startsWith("MOV#")&&!t.fromInvoice&&!t.evidence?.includes("MOV#"));
    const byType=new Map<string,RecordRow[]>();
    for(const t of official){
        const list=byType.get(t.type)??[];
        list.push(t);
        byType.set(t.type,list);
    }
    const items=moves.map(m=>identify(m,client)).filter((x):x is Item=>!!x&&!used.has("MOV#"+x.m.id));
    const pairs=items.map(x=>{
        const key="MOV#"+x.m.id,old=bank.get(key);
        if(!old&&newStatement!=="period"&&x.m.statementId!==newStatement)return null;
        const options=(byType.get(x.type)??[]).map(t=>({t,n:score(x,t)})).filter(o=>o.n>0).sort((a,b)=>b.n-a.n);
        return {x,key,old,options};
    }).filter(p=>p!==null);
    const best=new Map<string,number>();
    for(const {options} of pairs)for(const {t,n} of options)best.set(t.id,Math.max(n,best.get(t.id)??0));
    const counts=new Map<string,number>();
    for(const {options} of pairs)for(const {t,n} of options)if(best.get(t.id)===n)counts.set(t.id,(counts.get(t.id)??0)+1);
    return pairs.map(({x,key,old,options})=>{
        const first=options[0];
        const match=first&&first.n!==options[1]?.n&&counts.get(first.t.id)===1&&best.get(first.t.id)===first.n?first.t:null;
        // Una referencia exacta que ya identifica a otro débito no consume éste.
        const distinct=!!first&&first.n<8&&(best.get(first.t.id)??0)>=8&&counts.get(first.t.id)===1&&options.length===1;
        const blocked=x.unresolved||!!first&&!match&&!distinct||!!old&&old.review!=="REPORTED"||
            !!match&&["PENDING","REJECTED"].includes(match.review);
        const delta=match&&!match.amount.eq(x.amount)?' · Diferencia con extracto $'+x.amount.toFixed(2)+' · prevalece organismo':'';
        const proof=key+' · '+x.m.date.toISOString().slice(0,10)+delta+' · '+x.m.financialAccount.label;
        return {x,key,old,match,blocked,proof};
    });
}
