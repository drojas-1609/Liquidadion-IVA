"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { JURISDICTIONS, jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import type { Point } from "@/lib/iibb/cm-point";

const date = (n: number) => String(n).slice(4) + "/" + Math.floor(n / 100);
export function CmPoints({ id, history, seen, editable }: {
    id: string; history: Point[]; seen: number[]; editable: boolean;
}) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    return <section className="card stack" id="pdv-cm">
        <h2>Jurisdicción habitual por punto de venta</h2>
        <p>Aplica a ventas existentes y futuras de los meses abiertos de la vigencia, inclusive. Si se superponen reglas, prevalece la última guardada. Las excepciones del período y del comprobante se conservan.</p>
        {editable && <form style={{display:"flex", gap:12, flexWrap:"wrap", alignItems:"end"}} onSubmit={async e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const value = (key: string) => Number(String(form.get(key)).replace("-", ""));
            const pointOfSale = value("pv");
            setBusy(true);
            setMsg("");
            try {
                const res = await fetch(`/api/clients/${encodeURIComponent(id)}/cm-points`, {
                    method: "PUT", headers: {"Content-Type":"application/json"},
                    body: JSON.stringify({ pointOfSale, article: value("article") || null, jurisdiction: form.get("jur") === "auto" ? null : form.get("jur"), since: value("from"), until: value("to") || null }),
                });
                if (!res.ok) { setMsg((await res.json()).error?.message ?? "No se pudo guardar."); return; }
                setMsg("Regla guardada para el PDV " + String(pointOfSale).padStart(5,"0"));
                router.refresh();
            } catch { setMsg("No se pudo confirmar el guardado. Revisá el historial."); }
            finally { setBusy(false); }
        }}>
            <label className="field">PDV<input name="pv" list="pv-cm" required pattern="[0-9]{1,5}" maxLength={5} inputMode="numeric" /></label>
            <datalist id="pv-cm">{seen.map(p => <option key={p} value={String(p).padStart(5,"0")}/>)}</datalist>
            <label className="field">Jurisdicción<select name="jur" required defaultValue="">
                <option disabled value="">Elegir</option>
                {JURISDICTIONS.map(j => <option key={j.code} value={j.code}>{jurisdictionLabel(j.code)}</option>)}
                <option value="auto">Quitar vínculo</option>
            </select></label>
            <label className="field">Artículo habitual<select name="article" defaultValue="">
                <option value="">Sin definir</option>
                {Array.from({length:13},(_,i)=>i+2).map(n=><option key={n} value={n}>Art. {n}</option>)}
            </select></label>
            <label className="field">Desde<input type="month" name="from" required /></label>
            <label className="field">Hasta (opcional)<input type="month" name="to" /></label>
            <button className="btn btn-primary" disabled={busy}>Guardar vínculo</button>
        </form>}
        <span role="status">{msg}</span>
        <h3>Historial de cambios · más recientes primero</h3>
        {history.length === 0 ? <p>Sin vínculos guardados.</p> : <table className="table">
            <thead><tr><th>PDV</th><th>Jurisdicción</th><th>Artículo</th><th>Desde</th><th>Hasta</th></tr></thead>
            <tbody>{history.map((p,i) => <tr key={i}><td>{String(p.pointOfSale).padStart(5,"0")}</td>
                <td>{p.jurisdiction ? jurisdictionLabel(p.jurisdiction) : "Sin vínculo"}</td><td>{p.article ?? "—"}</td><td>{date(p.since)}</td><td>{p.until ? date(p.until) : "Sin vencimiento"}</td></tr>)}</tbody>
        </table>}
    </section>;
}
