"use client";
import { usePosition } from "../position";
import { calculateCM,type Workpaper } from "@/lib/iibb/cm-workpaper";
import Link from "next/link";
import { useState, useRef, useEffect } from "react";
import {OfficePurchases} from "./office-purchases";
import type {Purchase} from "@/lib/iibb/office-purchases";
import { CmReport } from "./cm-report";
import { display } from "@/lib/iibb/cm-draft";
import { settlement, kinds, type Group, type Credit } from "@/lib/iibb/cm-settlement";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";

export function CmSettlement({ loadPurchases,cuit,vat, prior, client,period,origins,descriptions,year,rates,clientId,codes, groups, credits, pending, saved, signature, canEdit, saveAction, version }: {
    loadPurchases?:()=>Promise<Purchase[]|null>; cuit?:string; vat?:string[]; prior:Record<string,string>; saved:Workpaper|null; signature:string; canEdit:boolean; version?:string;
    saveAction:(fields:Record<string,string>,expected?:string,singleOfficeConfirmed?:boolean)=>Promise<string|null>;
    client:string; period:string; origins:Record<string,string>; descriptions:Record<string,string>; year:number; rates:Record<string,string>; clientId:string;  codes:string[]; groups:Group[]; credits:Credit[]; pending:number;
}) {
    const { save } = usePosition();
    const source={codes,groups,credits,rates};
    const stale=saved && saved.signature!==signature;
    const fields=Object.fromEntries(Object.entries(saved?.fields??{}).filter(([key])=>!stale||! /^(place|manual)/.test(key)));
    const [initial]=useState(()=>saved&&!stale?calculateCM(source,fields,vat):null);
    const [last,setLast]=useState(version);
    const [busy,setBusy]=useState(false);
    const [message,setMessage] = useState(stale?"Cambiaron datos del cálculo anterior. Revisá la distribución y volvé a calcular.":"");
    const [rows,setRows] = useState<ReturnType<typeof settlement>>(initial?.rows??[]);
    const [adjustments,setAdjustments]=useState<Record<string,bigint>>(initial?.adjustments??{});
    const changed=()=>{setRows([]);save([]);setAdjustments({});setMessage("Cambios sin guardar.");};
    const result=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        if(rows.length||message){result.current?.focus();result.current?.scrollIntoView({block:"start"});}
    },[rows,message]);
    const activities = [...new Set(groups.map(g=>g.activity))];
    const unresolved = credits.filter(t=>!codes.includes(t.code)||!kinds.includes(t.kind)).length;
    const has10 = groups.some(g=>g.article===10);
    const has2 = groups.some(g=>g.article===2);
    const [multi,setMulti] = useState(fields.office==="multi");
    const [office,setOffice]=useState(fields.office??"");
    const missing = activities.flatMap(a=>codes.filter(c=>rates[a+"-"+c]==null).map(c=>a+" · "+jurisdictionLabel(c)));
    const blocked = missing.length || pending || unresolved || !groups.length || !codes.length;
    const field = (name:string,label:string,value="") => <input name={name} aria-label={label} size={9} inputMode="decimal" defaultValue={fields[name]??value}/>;
    const select = (name:string,label:string,initial="") => <select name={name} onChange={e=>{if(name==="office"){setOffice(e.target.value);setMulti(e.target.value==="multi")}}} aria-label={label} required defaultValue={fields[name]??initial}>
        <option value="">Confirmar jurisdicción</option>
        {name==="office" && <option value="multi">Oficinas en varias jurisdicciones</option>}
        {codes.map(c=><option key={c} value={c}>{jurisdictionLabel(c)}</option>)}
    </select>;
    return <>
        <div ref={result} tabIndex={-1} aria-live="polite" style={{scrollMarginTop:80}}>
            {message&&<p role="alert">{message}</p>}
            {!!rows.length&&<p role="status">CM03 guardado · Los saldos se muestran por jurisdicción.</p>}
        {!rows.length && <p role="status"><strong>Liquidación pendiente de cálculo.</strong> {has10&&!office?"Elegí la ubicación del estudio. Si tenés varias oficinas, completá los gastos por jurisdicción. ":""}Revisá los datos y pulsá Recalcular IIBB.</p>}
        </div>
        <CmReport {...{groups,codes,activities,descriptions,rates,origins,credits,rows,adjustments,period,client}}/>
        <section id="datos-cm03" className="card stack" style={{scrollMarginTop:80}}>
        <h2>Datos de la DDJJ de IIBB · CM03</h2>
        <p>{canEdit?"Recalcular guarda el papel de trabajo sin presentar la DDJJ.":"Solo lectura."} Revisá exenciones, mínimos, adicionales y ajustes. Ingresá importes sin separador de miles.</p>
        {missing.length>0 && <p role="alert">Configurá las alícuotas pendientes o la exención antes de liquidar. {missing.join(" / ")} · <Link href={`/client/${clientId}/edit`}>Datos del cliente</Link></p>}
        {pending>0 && <p role="alert">{pending} comprobante(s) sin actividad fiscal, artículo o lugar de prestación. Completá la clasificación antes de calcular.</p>}
        {unresolved>0 && <p role="alert">{unresolved} deducción(es) sin jurisdicción válida o tipo reconocido. Revisá Retenciones y percepciones.</p>}
        {!codes.length && <p>Configurá las jurisdicciones en la ficha.</p>}
        <form className="stack" style={{overflowX:"auto"}} onChange={changed} onSubmit={async e=>{
            e.preventDefault();
            if (blocked) return;
            const data = new FormData(e.currentTarget);
            const input=Object.fromEntries(data) as Record<string,string>;
            delete input.singleOfficeConfirmed;
            let calculation;
            try { calculation=calculateCM(source,input,vat); }
            catch(err){setMessage(err instanceof Error?err.message:"Revisá los importes.");return;}
            setBusy(true);
            try {
                const stamp=await saveAction(input,last,data.has("singleOfficeConfirmed"));
                if(!stamp){setMessage("Otra sesión modificó la liquidación. Actualizá la página antes de continuar.");return;}
                setLast(stamp);
                setMessage("");
                setRows(calculation.rows);
                save(calculation.rows);
                setAdjustments(calculation.adjustments);
            } catch {setMessage("No se guardó el cálculo. Revisá la conexión y que el período siga abierto.");}
            finally {setBusy(false);}
        }}>
            <fieldset disabled={!canEdit||busy} className="stack" style={{border:0,padding:0}}>
            {has10 && <>
                <p>Art. 10 · El 80 % corresponde al lugar efectivo de prestación. El PDV es una sugerencia. El domicilio del cliente por sí solo no determina dónde trabajaste. El 20 % restante se distribuye según los gastos de las oficinas. Si el origen sugerido difiere de la prestación, corregilo antes de calcular.</p>
                <label>Estudio u oficina {select("office","Jurisdicción del estudio")}</label>
                {codes.length>1 && !multi && office && <div key={office}>
                    <p role="alert">El cálculo con una oficina atribuye todo el 20 % a {jurisdictionLabel(office)}. Si trabajás con oficinas en varias jurisdicciones elegí «Oficinas en varias jurisdicciones» y completá los gastos.</p>
                    {canEdit&&<label><input type="checkbox" name="singleOfficeConfirmed" required/> Confirmo que el estudio tiene oficina en una sola jurisdicción.</label>}
                </div>}
                {multi && <fieldset><legend>Gastos de las oficinas · RG CA 1/2021 y 13/2021</legend>
                    <p>Marcá solo jurisdicciones con oficina. Si asignás directamente los gastos, dejá «Comunes asignados» vacío. Incluí gastos computables y no computables efectivamente soportados en {year-1} o del último balance cerrado en ese año. Distribuí cada gasto común una sola vez y documentá el criterio. Los campos vacíos se toman como cero.</p>
                    <label><input name="first" defaultChecked={!!fields.first} type="checkbox"/> Primer año con varias oficinas en {year}. Dividir el 20 % en partes iguales e ignorar importes.</label>
                    {canEdit&&loadPurchases&&cuit&&<OfficePurchases onApply={changed} load={loadPurchases} cuit={cuit} codes={codes} year={year-1}/>}
                    {codes.map(c=><fieldset key={c}><legend><label><input name={"active"+c} defaultChecked={!!fields["active"+c]} type="checkbox"/>{jurisdictionLabel(c)}</label></legend>
                        {Object.entries({rent:"Alquiler",services:"Servicios",admin:"Administración",other:"Otros directos",shared:"Comunes asignados"}).map(([k,l])=><label key={k}>{l} {field(k+c,l+" "+c)} </label>)}
                        <label>Criterio de prorrateo <input name={"note"+c} defaultValue={fields["note"+c]}/></label>
                    </fieldset>)}
                </fieldset>}
            </>}
            {groups.map((g,i)=><div key={i}>
                <strong>NAES {g.activity} · Art. {g.article} · $ {display(BigInt(g.amount))}</strong>
                {g.article===10 && <label> · Origen sugerido {g.place||"sin asignar"} · Prestación {select("place"+i,"Prestación grupo "+(i+1),codes.includes(g.place)?g.place:"")}</label>}
                {g.article!==2 && g.article!==10 && <div>Distribución manual según el régimen aplicable
                    {codes.map(c=><label key={c}> {c} {field("manual"+i+"-"+c,"Base grupo "+(i+1)+" "+c)}</label>)}</div>}
            </div>)}
            <h3>Bases y alícuotas</h3>
            <table className="table"><thead><tr><th>Jurisdicción</th>{has2&&<th>Coef. art. 2</th>}{activities.map(a=><th key={a}>{a} (%)</th>)}</tr></thead>
            <tbody>{codes.map(c=><tr key={c}><td>{jurisdictionLabel(c)}</td>
                {has2&&<td>{field("cu"+c,"Coeficiente "+c)}</td>}
                {activities.map(a=><td key={a}>{rates[a+"-"+c]==="EXEMPT"?"Exento":rates[a+"-"+c]??"Pendiente"}</td>)}</tr>)}</tbody></table>
            <h3>Deducciones del período y ajustes</h3>
            <p>Las deducciones provienen de los registros del período. Cargá el saldo anterior y los ajustes por fisco. La posición global de IIBB queda fuera de este cálculo.</p>
            <table className="table"><thead><tr><th>CM</th><th>Retenciones</th><th>Percepciones</th><th>SIRCREB</th><th>SIRTAC</th><th>A favor anterior</th><th>Otros créditos y pagos</th><th>Otros débitos</th></tr></thead>
            <tbody>{codes.map(c=><tr key={c}><td>{c}</td>{kinds.map(k=><td key={k}>{display(credits.filter(t=>t.code===c&&t.kind===k).reduce((s,t)=>s+BigInt(t.amount),BigInt(0)))}</td>)}
                <td>{field("prior"+c,"Saldo anterior "+c,"0")}
                {canEdit && prior[c+" a favor"] && <button type="button" className="btn" onClick={e=>{
                    const input=e.currentTarget.form?.elements.namedItem("prior"+c);
                    if(!(input instanceof HTMLInputElement))return;
                    if(Number(input.value.replace(",","."))!==0){setMessage("Se conserva el saldo cargado para "+c+".");return;}
                    input.value=prior[c+" a favor"];setRows([]);save([]);setAdjustments({});setMessage("Saldo sugerido. Recalculá para confirmar.");
                }}>Usar cierre $ {prior[c+" a favor"]}</button>}</td><td>{field("payment"+c,"Pagos "+c,"0")}</td><td>{field("debit"+c,"Débitos "+c,"0")}</td></tr>)}</tbody></table>
            <button disabled={Boolean(blocked)} className="btn btn-primary">{busy?"Guardando…":"Recalcular IIBB"}</button></fieldset>
        </form>
    </section>
    </>;
}
