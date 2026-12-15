"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {formatMoney} from "@/lib/format";

type Preview={token:string;closing:string;inflows:string;outflows:string;difference:string;
    rows:{date:string;description:string;reference:string;usdAmount:string;rate:string;amount:string}[]};
export function UsdImport({clientId,accountId}:{clientId:string;accountId:string}){
    const router=useRouter();
    const [preview,show]=useState<Preview|null>(null);
    const [busy,setBusy]=useState(false);
    const [message,notify]=useState("");
    return <details style={{marginBlock:16}}>
        <summary style={{cursor:"pointer"}}>Cargar movimientos en dólares</summary>
        <form className="stack" onChange={()=>{show(null);notify("");}} onSubmit={async e=>{
            e.preventDefault();
            const form=e.currentTarget;
            const input=Object.fromEntries(new FormData(form));
            setBusy(true);notify("");
            try{
                const res=await fetch("/api/clients/"+clientId+"/bank-statements",{method:"POST",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({...input,financialAccountId:accountId,mode:preview?"usdConfirm":"usdPreview",token:preview?.token})});
                const json=await res.json();
                if(!res.ok)notify(json.error?.message??"No se pudo procesar el mes.");
                else if(json.saved||json.already){
                    show(null);form.reset();router.refresh();
                    notify(json.already?"El mes ya estaba cargado.":"Mes registrado. Revisá las imputaciones antes de generar el asiento.");
                }else show(json);
            }catch{notify("Revisá la conexión y el historial antes de reintentar.");}
            finally{setBusy(false);}
        }}>
            <fieldset disabled={busy} className="stack">
                <legend>Extracto mensual en USD</legend>
                <p>Ingresá saldos con signo y sin separador de miles. El saldo inicial en pesos debe coincidir con el valor contable al inicio del mes. No se genera un asiento de apertura.</p>
                <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
                    <label>Mes<input type="month" required name="month"/></label>
                    <label>Inicial USD<input name="usdOpening" required inputMode="decimal"/></label>
                    <label>Inicial ARS<input name="opening" required inputMode="decimal"/></label>
                    <label>Final USD<input name="usdClosing" required inputMode="decimal"/></label>
                    <label>TC de cierre (ARS por USD)<input name="rate" required inputMode="decimal"/></label>
                </div>
                <label>Pegá desde Excel sin encabezados, en orden de fecha. Separá las columnas con tabulaciones o punto y coma.
                    <br/>Fecha · Concepto · Importe USD con signo · TC de la operación · Referencia opcional
                    <textarea name="text" style={{width:"100%"}} rows={6} placeholder="05/10/2026;Cobro;100,00;1500,50;TR001"/>
                </label>
                <p>Usá hasta cuatro decimales en cada cotización. Si solo corresponde valuar el saldo de cierre, dejá el detalle vacío.</p>
                {preview&&<>
                    <p>Entradas $ {formatMoney(preview.inflows)} · Salidas $ {formatMoney(preview.outflows)} · Cierre $ {formatMoney(preview.closing)}</p>
                    <strong>Diferencia de cambio $ {formatMoney(preview.difference)}</strong>
                    <div style={{maxHeight:300,overflow:"auto"}}><table className="table">
                        <thead><tr><th>Fecha</th><th>Concepto</th><th>Referencia</th><th>USD</th><th>TC</th><th>ARS</th></tr></thead>
                        <tbody>{preview.rows.map((r,i)=><tr key={i}><td>{r.date}</td><td>{r.description}</td><td>{r.reference}</td><td>{formatMoney(r.usdAmount)}</td><td>{r.rate}</td><td>{formatMoney(r.amount)}</td></tr>)}</tbody>
                    </table></div>
                    <p>Verificá las cotizaciones y el detalle. Se admite un extracto completo por cuenta y mes. La diferencia se incluye al generar el asiento mensual.</p>
                    <button type="button" className="btn btn-secondary" onClick={()=>show(null)}>Volver a revisar</button>
                </>}
                <button className="btn btn-primary" type="submit">{busy?"Procesando…":preview?"Confirmar mes en USD":"Ver conversión a pesos"}</button>
                {message&&<p role="status">{message}</p>}
            </fieldset>
        </form>
    </details>;
}
