"use client";
import { useState } from "react";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import { display, distribute, unified, units } from "@/lib/iibb/cm-draft";

export function CmDraft({ codes, bases, excluded, rates }: { rates:Record<string,string>; codes:string[]; bases:[string,string][]; excluded:number }) {
    const [selected,setSelected] = useState("");
    const [msg,setMsg] = useState("");
    const [result,setResult] = useState<ReturnType<typeof distribute>>([]);
    return <details className="card">
        <summary>Coeficientes y borrador CM03 · artículo 2</summary>
        <p>Se excluyen {excluded} comprobantes por otro artículo o falta de artículo o actividad. Revisá las bases antes de liquidar. Simulación sin guardar, por actividad, antes de ajustes, mínimos, adicionales y deducciones.</p>
        {!codes.length ? <p>Configurá las jurisdicciones del cliente.</p> :
        <form className="stack" style={{overflowX:"auto"}} onChange={()=>{setResult([]);setMsg("");}} onSubmit={e=>{
            e.preventDefault();
            setResult([]);
            const form = e.currentTarget;
            const field = (name:string) => form.elements.namedItem(name) as HTMLInputElement;
            const values = (name:string,d:number) => codes.map(c=>units(field(name+c).value.trim(),d));
            try {
                if ((e.nativeEvent as SubmitEvent).submitter?.id === "calculate-cu") {
                    const weights = unified(values("i",2),values("g",2));
                    weights.forEach((w,k)=>field("w"+codes[k]).value=display(w,4));
                    setMsg("Coeficientes estimados. Revisá el redondeo y cotejá con el CM05.");
                } else {
                    const base = bases.find(([activity])=>activity===selected)?.[1];
                    if (!base) throw Error("Falta seleccionar la actividad.");
                    const rows = distribute(BigInt(base.replace(".","")),values("w",4),codes.map(c=>{const rate=rates[selected+"-"+c];if(rate==null) throw Error("Configurá la alícuota de "+c+" en la ficha.");return units(rate==="EXEMPT"?"0":rate,4);}));
                    setResult(rows);
                    setMsg("Impuesto estimado de la actividad $ " + display(rows.reduce((n,r)=>n+r.tax,BigInt(0))));
                }
            } catch(err) { setMsg(err instanceof Error ? err.message : "Revisá los datos."); }
        }}>
            <p>Ingresá los coeficientes vigentes o estimá su valor con ingresos y gastos computables del ejercicio de referencia. Indicá ceros explícitos y usá coma decimal sin separador de miles.</p>
            <label className="field">Actividad y base del mes
                <select name="base" onChange={e=>{setSelected(e.target.value);}}>
                    <option value="">Elegí una actividad</option>
                    {bases.map(([a,b])=><option key={a} value={a}>{a} · $ {display(BigInt(b.replace(".","")))}</option>)}
                </select>
            </label>
            <table className="table"><thead><tr><th>Jurisdicción</th><th>Ingresos</th><th>Gastos</th><th>Coeficiente</th><th>Alícuota %</th><th>Base distribuida</th><th>Impuesto</th></tr></thead>
                <tbody>{codes.map((c,k)=><tr key={c}><td>{jurisdictionLabel(c)}</td>
                    {["i","g","w"].map((key,j)=><td key={key}><input size={10} inputMode="decimal" name={key+c} aria-label={["Ingresos","Gastos","Coeficiente","Alícuota"][j]+" "+c}/></td>)}
                    <td>{rates[selected+"-"+c]==="EXEMPT"?"Exento":rates[selected+"-"+c]??"—"}</td><td>{result[k] ? display(result[k].amount) : "—"}</td><td>{result[k] ? display(result[k].tax) : "—"}</td>
                </tr>)}</tbody>
            </table>
            <button className="btn btn-secondary" id="calculate-cu" type="submit">Estimar coeficientes con ingresos y gastos</button>
            <button className="btn btn-primary" type="submit" disabled={!bases.length}>Distribuir base y estimar impuesto</button>
            <p role="status">{msg}</p>
        </form>}
    </details>;
}
