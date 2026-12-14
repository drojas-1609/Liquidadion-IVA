"use client";
import { usePosition } from "../position";
import {studio} from "@/lib/iibb/cm-annual";
import Link from "next/link";
import { useState, useRef, useEffect } from "react";
import { CmReport } from "./cm-report";
import { display, units } from "@/lib/iibb/cm-draft";
import { settlement, kinds, type Group, type Credit } from "@/lib/iibb/cm-settlement";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";

export function CmSettlement({ client,period,origins,descriptions,year,rates,clientId,codes, groups, credits, pending }: {
    client:string; period:string; origins:Record<string,string>; descriptions:Record<string,string>; year:number; rates:Record<string,string>; clientId:string;  codes:string[]; groups:Group[]; credits:Credit[]; pending:number;
}) {
    const { save } = usePosition();
    const [message,setMessage] = useState("");
    const [rows,setRows] = useState<ReturnType<typeof settlement>>([]);
    const [adjustments,setAdjustments]=useState<Record<string,bigint>>({});
    const result=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        if(rows.length||message){result.current?.focus();result.current?.scrollIntoView({block:"start"});}
    },[rows,message]);
    const activities = [...new Set(groups.map(g=>g.activity))];
    const unresolved = credits.filter(t=>!codes.includes(t.code)||!kinds.includes(t.kind)).length;
    const has10 = groups.some(g=>g.article===10);
    const has2 = groups.some(g=>g.article===2);
    const [multi,setMulti] = useState(false);
    const [office,setOffice]=useState("");
    const missing = activities.flatMap(a=>codes.filter(c=>rates[a+"-"+c]==null).map(c=>a+" · "+jurisdictionLabel(c)));
    const blocked = missing.length || pending || unresolved || !groups.length || !codes.length;
    const field = (name:string,label:string,value="") => <input name={name} aria-label={label} size={9} inputMode="decimal" defaultValue={value}/>;
    const select = (name:string,label:string,initial="") => <select name={name} onChange={e=>{if(name==="office"){setOffice(e.target.value);setMulti(e.target.value==="multi")}}} aria-label={label} required defaultValue={initial}>
        <option value="">Confirmar jurisdicción</option>
        {name==="office" && <option value="multi">Oficinas en varias jurisdicciones</option>}
        {codes.map(c=><option key={c} value={c}>{jurisdictionLabel(c)}</option>)}
    </select>;
    return <>
        <div ref={result} tabIndex={-1} aria-live="polite" style={{scrollMarginTop:80}}>
            {message&&<p role="alert">{message}</p>}
            {!!rows.length&&<p role="status">CM03 calculado · Los saldos se muestran por jurisdicción.</p>}
        {!rows.length && <p role="status"><strong>Liquidación pendiente de cálculo.</strong> {has10&&!office?"Elegí la ubicación del estudio. Si tenés varias oficinas, completá los gastos por jurisdicción. ":""}Revisá los datos y pulsá Recalcular IIBB.</p>}
        </div>
        <CmReport {...{groups,codes,activities,descriptions,rates,origins,credits,rows,adjustments,period,client}}/>
        <section id="datos-cm03" className="card stack" style={{scrollMarginTop:80}}>
        <h2>Datos de la DDJJ de IIBB · CM03</h2>
        <p>Papel de trabajo sin guardar ni presentar. Al salir se pierden los ajustes ingresados. Revisá exenciones, mínimos, adicionales y ajustes. Ingresá importes sin separador de miles.</p>
        {missing.length>0 && <p role="alert">Configurá las alícuotas pendientes o la exención antes de liquidar. {missing.join(" / ")} · <Link href={`/client/${clientId}/edit`}>Datos del cliente</Link></p>}
        {pending>0 && <p role="alert">{pending} comprobante(s) sin actividad fiscal o artículo. Completá la clasificación antes de calcular.</p>}
        {unresolved>0 && <p role="alert">{unresolved} deducción(es) sin jurisdicción válida o tipo reconocido. Revisá Retenciones y percepciones.</p>}
        {!codes.length && <p>Configurá las jurisdicciones en la ficha.</p>}
        <form className="stack" style={{overflowX:"auto"}} onChange={()=>{setRows([]);save([]);setAdjustments({});setMessage("");}} onSubmit={e=>{
            e.preventDefault();
            if (blocked) return;
            const data = new FormData(e.currentTarget);
            try {
                if(data.get("office")==="multi")studio(data,codes).forEach((v,i)=>data.set("cost"+codes[i],String(v/BigInt(100))+"."+String(v%BigInt(100)).padStart(2,"0")));
                const next=Object.fromEntries(codes.flatMap(c=>["prior","payment","debit"].map(k=>[k+c,units(String(data.get(k+c)??"").trim(),2)])));
                const calculated = settlement(codes,groups,credits,key=>{
                if(key.startsWith("rate")) { const r=rates[key.slice(4)];return r==="EXEMPT"?"0":r; }
                return String(data.get(key)??"");
            }); setRows(calculated); save(calculated.map(({code,payable,favor})=>({code,payable,favor}))); setAdjustments(next); }
            catch(err) { setRows([]);save([]);setMessage(err instanceof Error ? err.message : "Revisá los importes."); }
        }}>
            {has10 && <>
                <p>Art. 10 · Verificá el lugar efectivo de prestación de cada grupo (80 %). El 20 % restante se distribuye según los gastos de las oficinas. Si el origen sugerido difiere de la prestación, corregilo antes de calcular.</p>
                <label>Estudio u oficina {select("office","Jurisdicción del estudio")}</label>
                {multi && <fieldset><legend>Gastos de las oficinas · RG CA 1/2021</legend>
                    <p>Marcá solo jurisdicciones con oficina. Incluí gastos computables y no computables efectivamente soportados en {year-1} o del último balance cerrado en ese año. Distribuí cada gasto común una sola vez y documentá el criterio. Los campos vacíos se toman como cero.</p>
                    <label><input name="first" type="checkbox"/> Primer año con varias oficinas en {year}. Dividir el 20 % en partes iguales e ignorar importes.</label>
                    {codes.map(c=><fieldset key={c}><legend><label><input name={"active"+c} type="checkbox"/>{jurisdictionLabel(c)}</label></legend>
                        {Object.entries({rent:"Alquiler",services:"Servicios",admin:"Administración",other:"Otros directos",shared:"Comunes asignados"}).map(([k,l])=><label key={k}>{l} {field(k+c,l+" "+c)} </label>)}
                        <label>Criterio de prorrateo <input name={"note"+c}/></label>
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
                <td>{field("prior"+c,"Saldo anterior "+c,"0")}</td><td>{field("payment"+c,"Pagos "+c,"0")}</td><td>{field("debit"+c,"Débitos "+c,"0")}</td></tr>)}</tbody></table>
            <button disabled={Boolean(blocked)} className="btn btn-primary">Recalcular IIBB</button>
        </form>
    </section>
    </>;
}
