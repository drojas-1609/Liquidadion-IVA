"use client";
import {useEffect,useState} from "react";
import {compareFiling,type Amounts} from "@/lib/filing-check";

type Tax="IVA"|"IIBB";
const taxOf=(key:string):Tax=>key.startsWith("IVA")?"IVA":"IIBB";
export function FilingReview({periodId,updatedAt,tax:moduleTax,onChange}:{periodId:string;updatedAt:string;tax?:Tax;onChange?:(v:unknown)=>void}){
    const [expected,setExpected]=useState<Amounts|null>(null);
    const [values,setValues]=useState<Amounts>({});
    const [files,setFiles]=useState<Amounts>({});
    const [notices,setNotices]=useState<Amounts>({});
    const [reason,setReason]=useState("");
    const [active,setActive]=useState(!moduleTax);
    const [prefix,setPrefix]=useState("");
    const [saved,setSaved]=useState("");
    const [error,setError]=useState("");
    useEffect(()=>{
        if(!active)return;
        const controller=new AbortController();
        onChange?.(null);
        fetch("/api/periods/"+encodeURIComponent(periodId)+"/close",{
            method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({expectedUpdatedAt:updatedAt,previewFiling:true,tax:moduleTax}),signal:controller.signal
        }).then(async res=>{
            const data=await res.json();
            if(!res.ok||!data.expected)throw Error(typeof data.error?.message==="string"?data.error.message:"Actualizá el período y revisá la liquidación.");
            const scope=res.headers.get("X-Filing-Scope");
            if(!scope)throw Error("Actualizá la página para continuar.");
            const key=["ddjj",scope,periodId,updatedAt].join(":")+":";
            setPrefix(key);
            const restored:Amounts={}, hashes:Amounts={}, reasons:string[]=[];
            for(const tax of new Set(Object.keys(data.expected).map(taxOf))){
                const subset=Object.fromEntries(Object.entries(data.expected as Amounts).filter(([k])=>taxOf(k)===tax));
                try{
                    const draft=compareFiling(subset,JSON.parse(sessionStorage.getItem(key+tax)??"null"));
                    if(!draft)continue;
                    Object.assign(restored,draft.values);
                    Object.assign(hashes,draft.files);
                    if(draft.reason)reasons.push(draft.reason);
                }catch{/* Sin borrador utilizable. */}
            }
            // Presentada por el robot: el formulario ya está guardado; un PDF elegido a mano lo reemplaza.
            const ivaKeys=Object.keys(data.expected).filter(k=>taxOf(k)==="IVA");
            if(ivaKeys.length&&!hashes.IVA){
                const found=await fetch("/api/periods/"+encodeURIComponent(periodId)+"/arca-filing?declared=1",{cache:"no-store",signal:controller.signal})
                    .then(r=>r.ok?r.json():null).catch(()=>null);
                if(controller.signal.aborted)return;
                if(found?.declared){
                    for(const k of ivaKeys)if(found.declared.values[k])restored[k]=found.declared.values[k];
                    hashes.IVA=found.declared.sha256;
                    setNotices({IVA:"Formulario presentado por la app: PDF y saldos recuperados."});
                }
            }
            setValues(restored);setFiles(hashes);setReason(reasons.join(" / ").slice(0,500));
            setExpected(data.expected);
        }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
        return ()=>controller.abort();
    },[periodId,updatedAt,onChange,moduleTax,active]);
    useEffect(()=>{
        onChange?.(expected?compareFiling(expected,{files,values,expected,reason}):null);
    },[expected,files,values,reason,onChange]);
    if(!active)return <button type="button" className="btn btn-secondary" onClick={()=>setActive(true)}>Cargar o revisar PDF de {moduleTax}</button>;
    if(error)return <p role="alert">{error}</p>;
    if(!expected)return <p>Consultando liquidaciones…</p>;
    const keys=Object.keys(expected);
    if(!keys.length)return <p>Sin DDJJ de IVA o IIBB identificadas. Verificá la ficha fiscal.</p>;
    const diff=(k:string)=>Number(values[k]?.replace(",","."))-Number(expected[k]);
    return <section className="stack" style={{gap:"1rem"}}>
        {moduleTax?<p>Revisá CUIT y período. PDF de hasta 4 MB. Guardá el cotejo en esta pestaña antes de cambiar de módulo. Al cerrar el período se registran los saldos y la huella. Si cerrás la pestaña antes, perdés el borrador. Conservá el PDF original.</p>:
            <><strong>Control de DDJJ presentadas</strong><p>Cargá cada PDF en su liquidación y volvé en esta pestaña.</p>
            {Array.from(new Set(keys.map(taxOf))).map(t=><p key={t}>{t} · {files[t]?"Cotejo recuperado":"Pendiente de carga"}</p>)}</>}
        {(moduleTax?[moduleTax]:[]).map(tax=>
            <label key={tax} className="stack">{tax} · PDF presentado
                <input type="file" accept=".pdf" onChange={async e=>{
                    const input=e.currentTarget;
                    const file=input.files?.[0];
                    onChange?.(null);
                    setSaved("");
                    if(!file)return;
                    try{sessionStorage.removeItem(prefix+tax);}catch{
                        setSaved("No se pudo actualizar el cotejo en esta pestaña.");return;
                    }
                    const belongs=(key:string)=>(key.startsWith("IVA")?"IVA":"IIBB")===tax;
                    setFiles(f=>({...f,[tax]:""}));
                    setReason("");
                    setValues(v=>Object.fromEntries(Object.entries(v).filter(([key])=>!belongs(key))));
                    setNotices(v=>({...v,[tax]:file?"Leyendo DDJJ…":""}));
                    try{
                        if(file.size>4000000||!(await file.slice(0,5).text()).startsWith("%PDF-"))throw Error();
                        const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
                        let result:{values:Amounts;notice?:string;error?:string};
                        try{
                                const response=await fetch("/api/periods/"+encodeURIComponent(periodId)+"/filing-pdf?tax="+tax,{method:"POST",body:file,headers:{"Content-Type":"application/pdf"}});
                                if(!response.ok)throw Error();
                                result=await response.json();
                        }catch{result={values:{},error:"No se pudo verificar el archivo. Volvé a intentar."};}
                        if(input.files?.[0]!==file)return;
                        setNotices(v=>({...v,[tax]:result.error||result.notice||""}));
                        if(result.error){input.value="";return;}
                        setValues(v=>({...Object.fromEntries(Object.entries(result.values).filter(([k])=>belongs(k)&&keys.includes(k))),...v}));
                        setFiles(f=>({...f,[tax]:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")}));
                    }catch{if(input.files?.[0]!==file)return;setNotices(v=>({...v,[tax]:"Seleccioná un PDF de hasta 4 MB."}));input.value="";input.setCustomValidity("Seleccioná un PDF válido de hasta 4 MB.");input.reportValidity();input.setCustomValidity("");}
                }}/>{files[tax]&&" ✓"}<small role="status">{notices[tax]}</small>
            </label>)}
        {keys.map(k=><label key={k} className="stack">{k} · Sistema $ {expected[k]}
            <input className="input" placeholder="Importe declarado" inputMode="decimal" readOnly={!moduleTax} value={values[k]??""} onChange={e=>{setSaved("");setValues({...values,[k]:e.target.value});}}/>
            {values[k]&&<small>{/^\d{1,15}([.,]\d{1,2})?$/.test(values[k])?(diff(k)===0?"Coincide":"Diferencia $ "+diff(k).toFixed(2)):"Importe inválido"}</small>}
        </label>)}
        {keys.some(k=>values[k]&&diff(k)!==0)&&<label>Justificá las diferencias antes de cerrar (mínimo 10 caracteres). Se sugerirán los saldos declarados.
            <textarea className="input" value={reason} maxLength={500} onChange={e=>{setSaved("");setReason(e.target.value);}}/>
        </label>}
        {moduleTax&&<><button type="button" className="btn btn-primary"
            disabled={!compareFiling(expected,{expected,values,files,reason})}
            onClick={()=>{
                try{
                    sessionStorage.setItem(prefix+moduleTax,JSON.stringify({expected,values,files,reason}));
                    setSaved("Cotejo guardado en esta pestaña. El período sigue abierto.");
                }catch{setSaved("No se pudo guardar. Habilitá el almacenamiento de la pestaña.");}
            }}>Guardar cotejo de {moduleTax}</button><small role="status">{saved}</small></>}
    </section>;
}
