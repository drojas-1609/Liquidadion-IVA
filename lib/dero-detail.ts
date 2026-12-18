import {profileActivities} from "./iibb/fiscal-activities";

type Profile=Omit<Parameters<typeof profileActivities>[0],"activities"> & {
    activities:{code:string;description:string;nomenclator:string;nomenclatorJurisdiction:string}[];
    posActivities:{pointOfSale:number;activityCode:string}[];
};
const normalize=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
const professional=/^(?:honorarios contables|servicios? (?:de )?(?:contador publico|contabilidad|auditoria contable)|liquidacion de (?:sueldos|impuestos|iva|ingresos brutos)|asesoramiento impositivo|certificacion de ingresos)(?: mensual| mensuales)?(?: [0-9]{1,4}){0,2}$/;
export function classifyDetail(raw:unknown,profile:Profile,point:number){
    if(!Array.isArray(raw)||!raw.length||raw.length>20||raw.some(v=>typeof v!=="string"||!v.trim()||v.length>180||/[\u0000-\u001f]/.test(v)))return null;
    const labels:string[]=raw.map(v=>v.trim());
    const detail=labels.join(" · ");
    if(detail.length>390)return null;
    const activities=profileActivities(profile) as Profile["activities"];
    const matches=labels.map(label=>{
        const term=normalize(label.replace(/^Pago de honorarios · (.+) \([^()]+\)$/,"$1"));
        const candidates=activities.filter(a=>term.length>=5&&(normalize(a.description)===term||
            (a.nomenclator==="NAES"&&a.code==="692000"&&professional.test(term))));
        return candidates.length===1?candidates[0].code:null;
    });
    const pos=profile.posActivities.find(p=>p.pointOfSale===point);
    const code=matches[0]&&matches.every(c=>c===matches[0])&&(!pos||pos.activityCode===matches[0])?matches[0]:null;
    return {detail,code};
}
