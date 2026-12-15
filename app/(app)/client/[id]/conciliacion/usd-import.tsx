"use client";
import {useState,useRef} from "react";
import {useRouter} from "next/navigation";
import {formatMoney} from "@/lib/format";

type Preview={token:string;closing:string;inflows:string;outflows:string;difference:string;
    rows:{date:string;description:string;reference:string;usdAmount:string;rate:string;amount:string}[]};
export function UsdImport({clientId,accountId}:{clientId:string;accountId:string}){
    const router=useRouter();
    const [preview,show]=useState<Preview|null>(null);
    const [busy,setBusy]=useState(false);
    const [message,notify]=useState("");
    const original=useRef("");
    const previousMonth=useRef("");
    const formRef=useRef<HTMLFormElement>(null);
    const fileRef=useRef<HTMLInputElement>(null);
    const [notice,setNotice]=useState("");
    const [warning,setWarning]=useState("");
    async function lookup(pdf:boolean){
        const form=formRef.current!;
        const field=(name:string)=>form.elements.namedItem(name) as HTMLInputElement;
        const month=field("month").value;
        const file=fileRef.current?.files?.[0];
        if(!month){notify("Elegí el mes del extracto.");return;}
        if(pdf&&(!file||file.size>4194304)){notify("Seleccioná un PDF de hasta 4 MB.");return;}
        if(pdf&&["opening","usdOpening","usdClosing","text","rate"].some(n=>field(n).value)&&!window.confirm("¿Reemplazar los datos del formulario por el mes del PDF?"))return;
        show(null);notify("");setBusy(true);
        try{
            const payload:Record<string,string>={mode:pdf?"usdPdf":"usdRates",month,financialAccountId:accountId};
            if(pdf&&file){
                payload.pdf=await new Promise<string>((resolve,reject)=>{
                    const reader=new FileReader();
                    reader.onload=()=>resolve(String(reader.result).split(",")[1]);
                    reader.onerror=reject;
                    reader.readAsDataURL(file);
                });
            }else{
                payload.rate=field("rate").value;payload.text=field("text").value;
            }
            const response=await fetch("/api/clients/"+clientId+"/bank-statements",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
            const json=await response.json();
            if(!response.ok){notify(json.error?.message??"No se pudo completar la consulta.");return;}
            if(pdf){
                for(const name of ["opening","usdOpening","usdClosing","text"])field(name).value=json[name];
                field("rate").value="";
                original.current=payload.pdf;setWarning(json.warning);setNotice("Consultando al BCRA…");
                await lookup(false);
                setNotice(current=>current==="Consultando al BCRA…"?"PDF leído. Revisá las cotizaciones pendientes.":current);
            }else{
                field("text").value=json.text;field("rate").value=json.rate;
                setNotice("BCRA · Revisá los valores sugeridos. "+json.notes.join(" · "));
            }
        }catch{notify("No se pudo completar la consulta. Revisá la conexión.");}
        finally{setBusy(false);}
    }
    return <details style={{marginBlock:16}}>
        <summary style={{cursor:"pointer"}}>Cargar movimientos en dólares</summary>
        <form ref={formRef} className="stack" onChange={()=>{show(null);notify("");}} onSubmit={async e=>{
            e.preventDefault();
            const form=e.currentTarget;
            const input=Object.fromEntries(new FormData(form));
            setBusy(true);notify("");
            try{
                const res=await fetch("/api/clients/"+clientId+"/bank-statements",{method:"POST",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({...input,financialAccountId:accountId,mode:preview?"usdConfirm":"usdPreview",pdf:preview?original.current:undefined,token:preview?.token})});
                const json=await res.json();
                if(!res.ok)notify(json.error?.message??"No se pudo procesar el mes.");
                else if(json.saved||json.already){
                    original.current="";show(null);form.reset();previousMonth.current="";setNotice("");setWarning("");router.refresh();
                    notify(json.already?"El mes ya estaba cargado.":"Mes registrado. Revisá las imputaciones antes de generar el asiento."+(json.warning??""));
                }else show(json);
            }catch{notify("Revisá la conexión y el historial antes de reintentar.");}
            finally{setBusy(false);}
        }}>
            <fieldset disabled={busy} className="stack">
                <legend>Extracto mensual en USD</legend>
                <p>Ingresá saldos con signo y sin separador de miles. El saldo inicial en pesos debe coincidir con el valor contable al inicio del mes. No se genera un asiento de apertura.</p>
                <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
                    <label>Mes<input type="month" required name="month" onChange={e=>{
                        const form=e.currentTarget.form!;
                        const fields=["text","opening","usdOpening","usdClosing","rate"].map(n=>form.elements.namedItem(n) as HTMLInputElement);
                        if(previousMonth.current&&fields.some(f=>f.value)&&!window.confirm("¿Cambiar de mes y limpiar los datos sin guardar?")){
                            e.currentTarget.value=previousMonth.current;return;
                        }
                        if(previousMonth.current)fields.forEach(f=>f.value="");
                        original.current="";previousMonth.current=e.currentTarget.value;
                        setWarning("");setNotice("");
                    }}/></label>
                    <label>Inicial USD<input name="usdOpening" required inputMode="decimal"/></label>
                    <label>Inicial ARS<input name="opening" required inputMode="decimal"/></label>
                    <label>Final USD<input name="usdClosing" required inputMode="decimal"/></label>
                    <label>TC de cierre (ARS por USD)<input name="rate" required inputMode="decimal"/></label>
                </div>
                <label>PDF opcional · Caja de ahorro USD Hipotecario o tenencias en dólares de Mercado Pago
                    <input type="file" accept=".pdf" ref={fileRef}/>
                </label>
                <button type="button" className="btn btn-secondary" onClick={()=>lookup(true)}>Leer el mes del PDF</button>
                {warning&&<p role="alert">{warning}</p>}
                <label>Pegá desde Excel sin encabezados, en orden de fecha. Separá las columnas con tabulaciones o punto y coma.
                    <br/>Fecha · Concepto · Importe USD con signo · TC de la operación · Referencia opcional
                    <textarea name="text" style={{width:"100%"}} rows={6} placeholder="05/10/2026;Cobro;100,00;1500,50;TR001"/>
                </label>
                <p>Usá hasta cuatro decimales en cada cotización. Si solo corresponde valuar el saldo de cierre, dejá el detalle vacío.</p>
                <p>Cotización de referencia USD del BCRA. Se completan los espacios vacíos. Si falta un día, se propone la última cotización anterior de hasta 7 días. Podés editarla.</p>
                <button type="button" className="btn btn-secondary" onClick={()=>lookup(false)}>Completar cotizaciones del BCRA</button>
                {notice&&<p role="status">{notice}</p>}
                {preview&&<>
                    <p>Entradas $ {formatMoney(preview.inflows)} · Salidas $ {formatMoney(preview.outflows)} · Cierre $ {formatMoney(preview.closing)}</p>
                    <strong>Diferencia de cambio $ {formatMoney(preview.difference)}</strong>
                    <div style={{maxHeight:300,overflow:"auto"}}><table className="table">
                        <thead><tr><th>Fecha</th><th>Concepto</th><th>Referencia</th><th>USD</th><th>TC</th><th>ARS</th></tr></thead>
                        <tbody>{preview.rows.map((r,i)=><tr key={i}><td>{r.date}</td><td>{r.description}</td><td>{r.reference}</td><td>{formatMoney(r.usdAmount)}</td><td>{r.rate}</td><td>{formatMoney(r.amount)}</td></tr>)}</tbody>
                    </table></div>
                    <p>Verificá las cotizaciones y el detalle. Se admite un extracto completo por cuenta y mes. La diferencia se incluye al generar el asiento mensual.</p>
                    {warning&&<label><input type="checkbox" required onChange={e=>e.stopPropagation()}/> Verifiqué la cuenta de destino y el mes del PDF.</label>}
                    <button type="button" className="btn btn-secondary" onClick={()=>show(null)}>Volver a revisar</button>
                </>}
                <button className="btn btn-primary" type="submit">{busy?"Procesando…":preview?"Confirmar mes en USD":"Ver conversión a pesos"}</button>
                {message&&<p role="status">{message}</p>}
            </fieldset>
        </form>
    </details>;
}
