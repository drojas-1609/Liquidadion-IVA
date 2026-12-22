"use client";
import {useRouter} from "next/navigation";
import {useState} from "react";
const labels:Record<string,string>={agentCuit:"CUIT agente",pointOfSale:"Sucursal / PDV",voucherNumber:"Nº comprobante",certificateNumber:"Nº constancia",voucherKind:"Tipo F, R, C o D",voucherLetter:"Letra",baseAmount:"Base en pesos",cbu:"CBU de 22 dígitos",bankExtra:"CAP, CCP o dato bancario e-SICOL"};
export function Decision({period,record,version,missing,suggestion,jurisdictions}:{suggestion?:string;jurisdictions?:{code:string;label:string}[];period:string;record:string;version:string;missing:string[]}){
    const router=useRouter();
    const [msg,set]=useState(""),[busy,lock]=useState(false);
    return <form onSubmit={async e=>{
        e.preventDefault();
        const review=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null)?.value;
        if(!review||busy)return;
        const fields=Object.fromEntries(new FormData(e.currentTarget));
        if(jurisdictions&&review==="APPROVED"&&!fields.jurisdictionCode){set("Elegí la jurisdicción que figura en el comprobante.");return;}
        lock(true);
        try{
            const r=await fetch("/api/periods/"+period+"/iibb-import",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({review,record,version,...fields})});
            if(!r.ok){set((await r.json()).error?.message??"Revisá los datos.");return;}
            set("Guardado. Revisá la liquidación antes de cerrar.");router.refresh();
        }catch{set("Revisá la conexión.");}finally{lock(false);}
    }}><fieldset disabled={busy} style={{border:0,display:"flex",gap:6,flexWrap:"wrap"}}>
        {missing.length>0&&<details style={{width:"100%"}}><summary>Completar datos faltantes del lote según el respaldo</summary>
            {missing.map(k=><label key={k}>{labels[k]}<input name={k} maxLength={22}/></label>)}</details>}
        {jurisdictions&&<select name="jurisdictionCode" defaultValue="" aria-label="Jurisdicción"><option value="">Elegí la jurisdicción</option>{jurisdictions.map(j=><option key={j.code} value={j.code}>{j.label}</option>)}</select>}
        <input key={suggestion} defaultValue={suggestion} name="evidence" required minLength={4} maxLength={240} placeholder="Respaldo y motivo" aria-label="Respaldo y motivo"/>
        <button className="btn btn-primary" value="APPROVED">Computar</button>
        <button className="btn btn-secondary" value="REJECTED">Excluir</button>
        <button className="btn btn-secondary" value="PENDING">Dejar pendiente</button>
    </fieldset><span role="status">{msg}</span></form>;
}
export function Lots({period,dest}:{period:string;dest:string}){
    const [msg,set]=useState("");
    return <details className="card"><summary>Archivos para {dest==="F5680"?"Santa Cruz · DIU F.5680":dest==="SIFERE"?"Convenio Multilateral · SIFERE":"CABA · e-SICOL"} · validación previa</summary>
        <p>{dest==="F5680"?"El lote local usa el formato de Mis Aplicaciones Web.":"Los adicionales contienen únicamente registros aprobados sin origen fiscal."} Usá el lote completo solo para una carga vacía. Verificá los totales en destino antes de presentar. Formatos en prueba.</p>
        {(dest==="F5680"?["all"]:["adicionales","all"]).map(scope=><div key={scope}><strong>{scope==="all"?"Lote completo":"Adicionales"}</strong>
        {["percepciones","retenciones","bancarias"].map(kind=><button key={kind} className="btn btn-secondary" onClick={async()=>{
            set("");
            try{
                const r=await fetch("/api/periods/"+period+"/iibb-export?dest="+dest+"&kind="+kind+"&scope="+scope);
                if(!r.ok){set((await r.json()).error?.message??"Revisá el detalle.");return;}
                const a=document.createElement("a");a.href=URL.createObjectURL(await r.blob());
                a.download=scope+"-"+(r.headers.get("Content-Disposition")?.split('"')[1]??kind+".txt");a.click();
                setTimeout(()=>URL.revokeObjectURL(a.href),5000);
            }catch{set("No se pudo generar el archivo.");}
        }}>TXT {kind}</button>)}</div>)}
        <p role="status">{msg}</p></details>;
}
