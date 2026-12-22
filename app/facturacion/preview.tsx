"use client";
import {useState} from "react";
import {prepareDraft} from "@/lib/billing-check";
export function Preview({amount,cuit,condition,recipient,concept,today}:{amount:string;cuit:string;condition:string;recipient:string;concept:string;today:string}){
 const [error,setError]=useState("");
 const [summary,setSummary]=useState<ReturnType<typeof prepareDraft>|null>(null);
 const ri=condition==="Responsable Inscripto";
 return <details><summary>Preparar comprobante</summary>
 <form className="stack" onChange={()=>{setError("");setSummary(null)}} onSubmit={event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget),read=(key:string)=>String(data.get(key)??"");
    try{setSummary(prepareDraft({cuit,amount,issuerCondition:condition,recipientCuit:read("buyer"),recipientCondition:read("condition"),
     point:read("point"),date:read("date"),rate:read("rate")}))}
    catch(e){setError(e instanceof Error?e.message:"Revisá los datos.")}
 }}>
    <label>Fecha<input name="date" type="date" required defaultValue={today}/></label>
    <label>Punto de venta<input name="point" inputMode="numeric" required maxLength={5}/></label>
    <label>CUIT del receptor<input name="buyer" required maxLength={15}/></label>
    <label>IVA del receptor<select name="condition" required defaultValue=""><option value="">Elegir</option>
      <option value="1">Responsable inscripto</option><option value="6">Monotributo</option>
      <option value="4">Exento</option><option value="5">Consumidor final</option></select></label>
    {ri?<label>IVA incluido<select name="rate" required defaultValue=""><option value="">Elegir</option>
       {[0,105,210,270].map(v=><option key={v} value={v}>{v/10} %</option>)}</select></label>:<input type="hidden" name="rate" value="0"/>}
    <button className="btn btn-secondary">Revisar borrador</button>
    <small>Estos datos adicionales se usan solo para la vista previa. Una alícuota en pesos, sin otros tributos.</small>
 </form>
 {error&&<p role="alert">{error}</p>}
 {summary&&<section role="status" className="card stack">
   <strong>Borrador sin validez fiscal · Factura {summary.letter} · PDV {summary.point}</strong>
   <p>{summary.date.split("-").reverse().join("/")} · {recipient} · {summary.buyer}</p>
   <p>{concept}</p>{ri&&<p>Neto $ {summary.net} · IVA $ {summary.iva}</p>}
   <strong>Total $ {summary.total}</strong><small>Punto de venta y autorización de emisión pendientes de verificar con ARCA.</small>
 </section>}
 </details>;
}
