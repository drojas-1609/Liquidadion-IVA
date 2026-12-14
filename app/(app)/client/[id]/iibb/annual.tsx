"use client";
import {useState} from "react";
import {annual} from "@/lib/iibb/cm-annual";
import {display} from "@/lib/iibb/cm-draft";

export function Annual({codes}:{codes:string[]}){
    const [rows,setRows]=useState<ReturnType<typeof annual>>([]);
    const [error,setError]=useState("");
    return <details className="card"><summary>CM05 · control anual de anticipos CM03</summary>
        <p>Solo para un año completo con las mismas jurisdicciones. Pegá el último CM03 vigente de cada mes y jurisdicción, una fila por cada combinación, sin encabezado ni separadores de miles. Separá con tabulaciones o punto y coma.</p>
        <p>AAAAMM · código ({codes.join(", ")}) · base atribuida incluida la exenta · anticipo liquidado · retenciones · percepciones. Indicá cero solo si está confirmado.</p>
        <form className="stack" onChange={()=>{setRows([]);setError("")}} onSubmit={e=>{
            e.preventDefault();
            const data=new FormData(e.currentTarget);
            try{setRows(annual(String(data.get("records")),String(data.get("year")),codes))}
            catch(err){setError(err instanceof Error?err.message:"Revisá los anticipos.")}
        }}>
            <label>Año fiscal <input required name="year" pattern="20[0-9]{2}"/></label>
            <textarea required rows={6} name="records" aria-label="Anticipos mensuales"/>
            <button className="btn btn-primary">Controlar y sumar anticipos</button>
        </form>
        {error&&<p role="alert">{error}</p>}
        {!!rows.length&&<table><thead><tr>{["Jurisdicción","Base","Anticipo","Retenciones","Percepciones"].map(h=><th key={h}>{h}</th>)}</tr></thead>
            <tbody>{rows.map(([c,values])=><tr key={c}><td>{c}</td>{values.map((v,i)=><td key={i}>{display(v)}</td>)}</tr>)}</tbody></table>}
        <p>Control temporal sin guardar ni presentar. Conciliá por separado saldos finales, actividades, exenciones y coeficientes aplicables en SIFERE.</p>
    </details>
}
