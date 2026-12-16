"use client";
import {useEffect,useState} from "react";
import {compareFiling,type Amounts} from "@/lib/filing-check";

export function FilingReview({periodId,updatedAt,onChange}:{periodId:string;updatedAt:string;onChange:(v:unknown)=>void}){
    const [expected,setExpected]=useState<Amounts|null>(null);
    const [values,setValues]=useState<Amounts>({});
    const [files,setFiles]=useState<Amounts>({});
    const [reason,setReason]=useState("");
    const [error,setError]=useState("");
    useEffect(()=>{
        const controller=new AbortController();
        onChange(null);
        fetch("/api/periods/"+encodeURIComponent(periodId)+"/close",{
            method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({expectedUpdatedAt:updatedAt,previewFiling:true}),signal:controller.signal
        }).then(async res=>{
            const data=await res.json();
            if(!res.ok||!data.expected)throw Error(typeof data.error?.message==="string"?data.error.message:"Actualizá el período y revisá la liquidación.");
            setExpected(data.expected);
        }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
        return ()=>controller.abort();
    },[periodId,updatedAt,onChange]);
    useEffect(()=>{
        onChange(expected?compareFiling(expected,{files,values,expected,reason}):null);
    },[expected,files,values,reason,onChange]);
    if(error)return <p role="alert">{error}</p>;
    if(!expected)return <p>Consultando liquidaciones…</p>;
    const keys=Object.keys(expected);
    if(!keys.length)return <p>Sin DDJJ de IVA o IIBB identificadas. Verificá la ficha fiscal.</p>;
    const diff=(k:string)=>Number(values[k]?.replace(",","."))-Number(expected[k]);
    return <section className="stack">
        <strong>Control de DDJJ presentadas</strong>
        <small>Verificá CUIT y período. Seleccioná cada PDF y transcribí sus saldos sin separadores de miles. Se guarda la huella del PDF y el cotejo. Conservá el original.</small>
        {Array.from(new Set(keys.map(k=>k.startsWith("IVA")?"IVA":"IIBB"))).map(tax=>
            <label key={tax}>{tax} · PDF presentado
                <input type="file" accept=".pdf" onChange={async e=>{
                    const input=e.currentTarget;
                    const file=input.files?.[0];
                    setFiles(f=>({...f,[tax]:""}));
                    if(!file)return;
                    try{
                        if(file.size>20000000||!(await file.slice(0,5).text()).startsWith("%PDF-"))throw Error();
                        const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
                        if(input.files?.[0]===file)setFiles(f=>({...f,[tax]:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")}));
                    }catch{input.value="";input.setCustomValidity("Seleccioná un PDF válido de hasta 20 MB.");input.reportValidity();input.setCustomValidity("");}
                }}/>{files[tax]&&" ✓"}
            </label>)}
        {keys.map(k=><label key={k}>{k} · Sistema $ {expected[k]}
            <input className="input" placeholder="Importe declarado" inputMode="decimal" value={values[k]??""} onChange={e=>setValues({...values,[k]:e.target.value})}/>
            {values[k]&&<small>{/^\d{1,15}([.,]\d{1,2})?$/.test(values[k])?(diff(k)===0?"Coincide":"Diferencia $ "+diff(k).toFixed(2)):"Importe inválido"}</small>}
        </label>)}
        {keys.some(k=>values[k]&&diff(k)!==0)&&<label>Justificá las diferencias antes de cerrar (mínimo 10 caracteres). Se sugerirán los saldos declarados.
            <textarea className="input" value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/>
        </label>}
    </section>;
}
