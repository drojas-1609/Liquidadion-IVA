"use client";
import {useRouter} from "next/navigation";
import {useState} from "react";
import type {MatchPreview, PreviewRow} from "@/lib/bank-statements/collections";
import type {FilterColumn} from "@/lib/table-filter";
import {ColumnFilters, useColumnFilters} from "@/app/(app)/_components/column-filters";

// TES-02: vista previa de sólo lectura del cruce con extractos y confirmación de los pares elegidos.
// Entrar, filtrar o cancelar no escribe nada. Sólo se pueden marcar coincidencias únicas.
const ars = (v: string) => "$ " + Number(v).toLocaleString("es-AR", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const dmy = (s: string) => s.split("-").reverse().join("/");
const STATE: Record<PreviewRow["state"], string> = {
    UNIQUE: "Coincidencia única", AMBIGUOUS: "Ambiguos", PARTIAL: "Parciales para distribución manual", NO_MATCH: "Sin coincidencia",
};
const REASON: Record<PreviewRow["reason"], string> = {
    UNIQUE: "Misma ficha, importe exacto, fecha compatible e identificación confirmada.",
    SEVERAL_INVOICES: "Hay más de una factura de la ficha con ese saldo: elegí en la distribución manual.",
    SEVERAL_MOVEMENTS: "Hay más de un movimiento de la ficha por el mismo importe: elegí en la distribución manual.",
    MOVEMENT_PARTLY_USED: "El movimiento ya tiene aplicaciones: el remanente queda para distribución manual.",
    AMOUNT_BELOW_DUE: "El importe no cancela ninguna factura completa: distribuilo manualmente.",
    DATE_BEFORE_INVOICE: "La única factura con ese saldo es posterior al movimiento.",
    WEAK_IDENTITY: "La ficha del movimiento no está confirmada por CUIT, regla o imputación manual.",
    NO_INVOICE: "Ninguna factura de la ficha tiene ese saldo.",
};
const ORDER: PreviewRow["state"][] = ["UNIQUE", "AMBIGUOUS", "PARTIAL", "NO_MATCH"];
const factura = (r: PreviewRow) => r.proposal ? r.proposal.label : r.candidates ? r.candidates + " factura(s) de la ficha" : "—";
const COLUMNS: FilterColumn<PreviewRow>[] = [
    {key: "fecha", label: "Fecha", kind: "date", text: r => dmy(r.date)}, {key: "banco", label: "Banco o billetera", kind: "options", text: r => r.account},
    {key: "referencia", label: "Referencia", text: r => r.description ?? ""}, {key: "contraparte", label: "Contraparte", text: r => r.counterparty ?? ""},
    {key: "disponible", label: "Disponible", kind: "amount", text: r => ars(r.available)}, {key: "factura", label: "Factura", text: factura},
    {key: "saldo", label: "Saldo anterior", kind: "amount", text: r => r.proposal ? ars(r.proposal.due) : "—"},
    {key: "aplicar", label: "A aplicar", kind: "amount", text: r => r.proposal && r.state === "UNIQUE" ? ars(r.proposal.apply) : "—"},
    {key: "resultante", label: "Saldo resultante", kind: "amount", text: r => r.proposal && r.state === "UNIQUE" ? ars(r.proposal.after) : "—"},
    {key: "razon", label: "Razón", kind: "options", text: r => REASON[r.reason]},
];

export function MatchReview({clientId, sales, query}: {clientId: string; sales: boolean; query: string}) {
    const router = useRouter();
    const [preview, setPreview] = useState<MatchPreview | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    const post = async (body: Record<string, unknown>) => {
        const res = await fetch("/api/clients/" + clientId + "/bank-statements", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({...body, sales, query})});
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error?.message ?? "No se pudo completar. Actualizá la página y revisá el historial.");
        return data;
    };
    const load = async () => {
        setBusy(true); setMessage("");
        try {
            const data: MatchPreview = await post({mode: "previewMatches"});
            setPreview(data);
            setPicked(new Set(data.rows.filter(r => r.state === "UNIQUE").map(r => r.movementId)));
        } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); }
    };
    // Se aplica sólo lo marcado que está a la vista: lo que oculta un filtro no se toca.
    const unique = useColumnFilters(preview?.rows.filter(r => r.state === "UNIQUE") ?? [], COLUMNS);
    const selected = unique.rows.filter(r => picked.has(r.movementId));
    const total = selected.reduce((s, r) => s + Math.round(Number(r.proposal!.apply) * 100), 0) / 100;
    const confirm = async () => {
        if (!selected.length || !window.confirm(`¿Aplicar ${selected.length} cruce(s) por ${ars(total.toFixed(2))}? No genera asientos ni cambia la liquidación de impuestos.`)) return;
        setBusy(true); setMessage("");
        try {
            const data = await post({mode: "confirmMatches", pairs: selected.map(r => ({movementId: r.movementId, invoiceId: r.proposal!.id, amount: r.proposal!.apply, due: r.proposal!.due}))});
            setPreview(null);
            setMessage(data.count ? `Aplicaciones registradas · ${data.count} · ${ars(data.total)}. Para deshacer una, usá «Desvincular aplicación» en la factura.` : `Los ${data.already} cruces ya estaban aplicados: no se repitió nada.`);
            router.refresh();
        } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); }
    };
    const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    if (!preview) return <div className="stack">
        <div><button type="button" className="btn btn-primary" disabled={busy} onClick={load}>Revisar cruce con extractos</button></div>
        <span role="status">{busy ? "Calculando…" : message}</span>
    </div>;

    return <section className="stack" aria-label="Vista previa del cruce">
        <p className="muted">
            {sales ? "Cobranzas" : "Pagos a proveedores"} · {preview.scope === "book" ? "Se revisa todo el libro." : <>Filtro «{preview.query}»: se muestran sólo los movimientos de esas facturas. {preview.hiddenByFilter > 0 && <strong>Hay {preview.hiddenByFilter} movimiento(s) con candidatos fuera del filtro.</strong>}</>}
            {" "}La ambigüedad se evalúa sobre todo el libro: un filtro no la resuelve. Nada se aplica hasta confirmar.
        </p>
        <table className="table">
            <thead><tr><th scope="col">Estado</th><th scope="col">Movimientos</th><th scope="col">Importe disponible</th></tr></thead>
            <tbody>{ORDER.map(s => <tr key={s}><td>{STATE[s]}</td><td>{preview.summary[s].count}</td><td>{ars(preview.summary[s].amount)}</td></tr>)}</tbody>
        </table>
        {preview.rows.length === 0 && <p>{preview.scope === "book" ? "No hay movimientos con ficha sin aplicar." : "Sin coincidencias para el filtro."}</p>}
        {ORDER.map(s => {
            const rows = preview.rows.filter(r => r.state === s);
            if (!rows.length) return null;
            return <details key={s} open={s === "UNIQUE"}>
                <summary>{STATE[s]} · {rows.length}</summary>
                <ColumnFilters rows={rows} columns={COLUMNS}>{own => { const f = s === "UNIQUE" ? unique : own; return <div style={{overflowX: "auto"}}>
                    {f.bar(s === "UNIQUE" ? "Se aplican sólo los marcados que se ven." : "")}
                    <table className="table">
                        <thead><tr>{s === "UNIQUE" && <th scope="col">Aplicar</th>}{COLUMNS.map(c => <th key={c.key} scope="col">{f.head(c.key)}</th>)}</tr></thead>
                        <tbody>{f.rows.map(r => <tr key={r.movementId}>
                            {s === "UNIQUE" && <td><input type="checkbox" aria-label={"Aplicar movimiento del " + dmy(r.date)} checked={picked.has(r.movementId)} onChange={() => toggle(r.movementId)} disabled={busy}/></td>}
                            <td>{dmy(r.date)}</td><td>{r.account}</td><td>{r.description}</td><td>{r.counterparty}</td><td>{ars(r.available)}</td>
                            <td>{factura(r)}</td>
                            <td>{r.proposal ? ars(r.proposal.due) : "—"}</td>
                            <td>{r.proposal && s === "UNIQUE" ? ars(r.proposal.apply) : "—"}</td>
                            <td>{r.proposal && s === "UNIQUE" ? ars(r.proposal.after) : "—"}</td>
                            <td>{REASON[r.reason]}</td>
                        </tr>)}</tbody>
                    </table>
                </div>; }}</ColumnFilters>
            </details>;
        })}
        <p>Seleccionados: <strong>{selected.length} · {ars(total.toFixed(2))}</strong>. Lo no seleccionado queda disponible para la distribución manual de abajo.</p>
        <div style={{display: "flex", gap: 12, flexWrap: "wrap"}}>
            <button type="button" className="btn btn-primary" disabled={busy || !selected.length} onClick={confirm}>Aplicar seleccionados</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={load}>Recalcular</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setPreview(null); setMessage("Vista previa cancelada: no se aplicó nada."); }}>Cancelar</button>
        </div>
        <span role="status">{busy ? "Procesando…" : message}</span>
    </section>;
}
