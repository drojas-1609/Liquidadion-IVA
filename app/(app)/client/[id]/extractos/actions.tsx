"use client";
import {useRouter} from "next/navigation";
import {useState,type ReactNode} from "react";


export function Action({clientId,children,sales,invoiceId}:{clientId:string;children:ReactNode;sales?:boolean;invoiceId?:string}){
    const [busy,setBusy]=useState(false);
    const [message,notify]=useState("");
    const router=useRouter();
    return <form className="stack" onChange={()=>notify("")} onSubmit={async e=>{
        e.preventDefault();
        if(busy)return;
        const form=e.currentTarget;
        const mode=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null)?.value;
        if(!mode)return;
        if(mode==="allocate"&&!confirm("¿Confirmar esta distribución? El remanente seguirá disponible."))return;
        if(mode==="releaseBank"&&!confirm("¿Desvincular de la factura? El movimiento y su asiento se conservan. Revisá su imputación antes de volver a cruzar."))return;
        const values=Object.fromEntries(new FormData(form));
        if((mode==="cashInvoice"||mode==="applyBank")&&!confirm(mode==="cashInvoice"?"¿Registrar el recibo y generar el asiento de Caja?":"¿Aplicar el movimiento completo a esta factura?"))return;
        setBusy(true);notify("");
        try{
            const res=await fetch("/api/clients/"+clientId+"/bank-statements",{method:"POST",headers:{"Content-Type":"application/json"},
                body:JSON.stringify({...values,mode:mode==="backup"?"workbook":mode,save:mode==="backup",sales,invoiceId})});
            if(res.ok&&mode==="workbook"){
                const link=document.createElement("a");
                link.href=URL.createObjectURL(await res.blob());
                link.download="Extractos-"+values.from+"-"+values.to+".xlsx";
                link.click();setTimeout(()=>URL.revokeObjectURL(link.href),5000);
                notify("Excel generado.");return;
            }
            const data=await res.json();
            if(!res.ok){notify(data.error?.message??"No se pudo completar. Actualizá la página y revisá el historial.");return;}
            if(mode==="backup")notify(data.queued?"Excel encolado. Verificá el envío en Respaldos en Drive.":"El Excel ya estaba en la cola de respaldos.");
            else if(mode==="bcraTest")notify("BCRA · "+data.date.split("-").reverse().join("/")+" · "+Number(data.rate).toLocaleString("es-AR",{minimumFractionDigits:4,maximumFractionDigits:4})+" ARS por USD"+(data.date!==values.date?" · Última cotización disponible anterior a la fecha elegida.":""));
            else{notify(mode==="releaseBank"?"Aplicación desvinculada.":"Aplicaciones registradas · "+data.count);form.reset();router.refresh();}
        }catch{notify("Revisá la conexión y el historial antes de volver a intentar.");}
        finally{setBusy(false);}
    }}>
        <fieldset disabled={busy} style={{border:0,padding:0,display:"flex",alignItems:"end",gap:12,flexWrap:"wrap",minWidth:0}}>{children}</fieldset>
        <span role="status">{busy?"Procesando…":message}</span>
    </form>;
}
