"use client";
import { useState } from "react";
import { display } from "@/lib/iibb/cm-draft";
import { settlement, kinds, type Group, type Credit } from "@/lib/iibb/cm-settlement";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";

export function CmSettlement({ codes, groups, credits, pending }: {
    codes:string[]; groups:Group[]; credits:Credit[]; pending:number;
}) {
    const [message,setMessage] = useState("");
    const [rows,setRows] = useState<ReturnType<typeof settlement>>([]);
    const activities = [...new Set(groups.map(g=>g.activity))];
    const unresolved = credits.filter(t=>!codes.includes(t.code)||!kinds.includes(t.kind)).length;
    const has10 = groups.some(g=>g.article===10);
    const has2 = groups.some(g=>g.article===2);
    const blocked = pending || unresolved || !groups.length || !codes.length;
    const field = (name:string,label:string,value="") => <input name={name} aria-label={label} size={9} inputMode="decimal" defaultValue={value}/>;
    const select = (name:string,label:string) => <select name={name} aria-label={label} required defaultValue="">
        <option value="">Confirmar jurisdicción</option>
        {codes.map(c=><option key={c} value={c}>{jurisdictionLabel(c)}</option>)}
    </select>;
    return <details className="card">
        <summary>CM03 · liquidación por jurisdicción y artículo 10</summary>
        <p>Papel de trabajo sin guardar ni presentar. Revisá exenciones, mínimos, adicionales y ajustes. Ingresá importes sin separador de miles.</p>
        {pending>0 && <p role="alert">{pending} comprobante(s) sin actividad fiscal o artículo. Completá la clasificación antes de calcular.</p>}
        {unresolved>0 && <p role="alert">{unresolved} deducción(es) sin jurisdicción válida o tipo reconocido. Revisá Retenciones y percepciones.</p>}
        {!codes.length && <p>Configurá las jurisdicciones en la ficha.</p>}
        <form className="stack" style={{overflowX:"auto"}} onChange={()=>{setRows([]);setMessage("");}} onSubmit={e=>{
            e.preventDefault();
            if (blocked) return;
            const data = new FormData(e.currentTarget);
            try { setRows(settlement(codes,groups,credits,key=>String(data.get(key)??""))); }
            catch(err) { setRows([]);setMessage(err instanceof Error ? err.message : "Revisá los importes."); }
        }}>
            {has10 && <>
                <p>Art. 10 · Profesionales con estudio en una sola jurisdicción. Confirmá el lugar efectivo de prestación por grupo. Si difiere del estudio, se atribuye 80 % a la prestación y 20 % al estudio. Si coinciden, se concentra el importe allí. Para varias oficinas se requiere revisión aparte.</p>
                <label>Estudio u oficina {select("office","Jurisdicción del estudio")}</label>
            </>}
            {groups.map((g,i)=><div key={i}>
                <strong>NAES {g.activity} · Art. {g.article} · $ {display(BigInt(g.amount))}</strong>
                {g.article===10 && <label> · Origen sugerido {g.place||"sin asignar"} · Prestación {select("place"+i,"Prestación grupo "+(i+1))}</label>}
                {g.article!==2 && g.article!==10 && <div>Distribución manual según el régimen aplicable
                    {codes.map(c=><label key={c}> {c} {field("manual"+i+"-"+c,"Base grupo "+(i+1)+" "+c)}</label>)}</div>}
            </div>)}
            <h3>Bases y alícuotas</h3>
            <table className="table"><thead><tr><th>Jurisdicción</th>{has2&&<th>Coef. art. 2</th>}{activities.map(a=><th key={a}>{a} (%)</th>)}</tr></thead>
            <tbody>{codes.map(c=><tr key={c}><td>{jurisdictionLabel(c)}</td>
                {has2&&<td>{field("cu"+c,"Coeficiente "+c)}</td>}
                {activities.map(a=><td key={a}>{field("rate"+a+"-"+c,"Alícuota "+a+" "+c)}</td>)}</tr>)}</tbody></table>
            <h3>Deducciones del período y ajustes</h3>
            <p>Las deducciones provienen de los registros del período. Cargá el saldo anterior y los ajustes por fisco. La posición global de IIBB queda fuera de este cálculo.</p>
            <table className="table"><thead><tr><th>CM</th><th>Retenciones</th><th>Percepciones</th><th>SIRCREB</th><th>SIRTAC</th><th>A favor anterior</th><th>Otros créditos y pagos</th><th>Otros débitos</th></tr></thead>
            <tbody>{codes.map(c=><tr key={c}><td>{c}</td>{kinds.map(k=><td key={k}>{display(credits.filter(t=>t.code===c&&t.kind===k).reduce((s,t)=>s+BigInt(t.amount),BigInt(0)))}</td>)}
                <td>{field("prior"+c,"Saldo anterior "+c,"0")}</td><td>{field("payment"+c,"Pagos "+c,"0")}</td><td>{field("debit"+c,"Débitos "+c,"0")}</td></tr>)}</tbody></table>
            <button disabled={Boolean(blocked)} className="btn btn-primary">Calcular posición por jurisdicción</button>
            {message&&<p role="alert">{message}</p>}
            {rows.length>0&&<table className="table"><thead><tr><th>CM</th><th>Actividad · base · impuesto</th><th>Impuesto</th><th>Deducciones registradas</th><th>A pagar</th><th>A favor</th></tr></thead>
            <tbody>{rows.map(r=><tr key={r.code}><td>{r.code}</td><td>{r.detail.map(a=><div key={a.activity}>{a.activity} · {display(a.base)} · {display(a.amount)}</div>)}</td>
                <td>{display(r.tax)}</td><td>{display(r.deductions)}</td><td>{display(r.payable)}</td><td>{display(r.favor)}</td></tr>)}</tbody></table>}
        </form>
    </details>;
}
