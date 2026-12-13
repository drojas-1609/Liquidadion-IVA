"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AxiView } from "@/lib/eecc/axi-service";

const money = (s: string | null) => (s === null ? "—" : Number(s).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const coef = (s: string | null) => (s === null ? "—" : Number(s).toLocaleString("es-AR", { minimumFractionDigits: 6, maximumFractionDigits: 6 }));

export function AxiEditor({ clientId, view, canEdit }: { clientId: string; view: AxiView; canEdit: boolean }) {
    const router = useRouter();
    const url = `/api/clients/${clientId}/fiscal-years/${view.fiscalYear.id}/axi`;
    const [sending, setSending] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const inFlight = useRef(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [recpam, setRecpam] = useState(view.recpamAccountId ?? "");
    const [tolerance, setTolerance] = useState(view.fiscalYear.recpamTolerance);
    const [justification, setJustification] = useState(view.saved?.justification ?? "");

    async function send(method: string, body: unknown, okText: string) {
        if (inFlight.current) return;
        inFlight.current = true; setSending(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación." }); return; }
            setMsg({ ok: true, text: okText });
            startTransition(() => router.refresh());
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setSending(false); }
    }

    const saved = view.saved;
    // Se muestra el papel guardado si está al día; si no, el cálculo actual (sin guardar).
    const paper = saved && !saved.stale ? saved.paper : view.current;
    const label = (id: string | null) => (id ? view.accountLabels[id] ?? id : "—");
    const blocks = paper.issues.filter((i) => i.level === "BLOCK");
    const warns = paper.issues.filter((i) => i.level === "WARN");
    const needsJustification = !paper.recpam.withinTolerance;
    const canPost = canEdit && !!saved && !saved.stale && !paper.blocked && paper.entryLines.length > 0 && (!needsJustification || !!saved.justification);

    return (
        <>
            <section className="card">
                <h2 style={{ marginTop: 0 }}>Estado</h2>
                <p>
                    {!saved && "Todavía no se calculó el ajuste de este ejercicio."}
                    {saved && saved.status === "POSTED" && <>Asiento registrado en el libro ajustado (N° {saved.entryNumber ?? "—"}).</>}
                    {saved && saved.status === "PROPOSED" && "Calculado; el asiento todavía no se registró."}
                    {saved?.stale && <strong> Los datos del ejercicio cambiaron desde el último cálculo: recalculá{saved.status === "POSTED" ? " y volvé a registrar el asiento" : ""}.</strong>}
                </p>
                {!view.editable && <p className="muted">El ejercicio está {view.fiscalYear.status === "ISSUED" ? "emitido" : "cerrado"}: el ajuste ya no se modifica.</p>}
                {canEdit && (
                    <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "end" }}>
                        <label>Cuenta del RECPAM<br />
                            <select value={recpam} onChange={(e) => setRecpam(e.target.value)} disabled={busy}>
                                <option value="">— elegí una cuenta de resultado —</option>
                                {view.resultAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                            </select>
                        </label>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send("POST", { action: "compute", recpamAccountId: recpam || null }, "Ajuste calculado y guardado.")}>{busy ? "Procesando…" : saved ? "Recalcular" : "Calcular"}</button>
                        <button type="button" className="btn" disabled={busy || !canPost} onClick={() => send("POST", { action: "post" }, "Asiento registrado en el libro ajustado.")}>{saved?.status === "POSTED" ? "Volver a registrar el asiento" : "Registrar el asiento"}</button>
                        {saved?.status === "POSTED" && <button type="button" className="btn" disabled={busy} onClick={() => send("DELETE", undefined, "Asiento quitado.")}>Quitar el asiento</button>}
                    </div>
                )}
                <p><a href={`${url}?format=xlsx`}>Descargar el papel de trabajo (Excel)</a></p>
                {msg && <p role="status" style={{ color: msg.ok ? "var(--success)" : "var(--danger)" }}>{msg.text}</p>}
            </section>

            {(blocks.length > 0 || warns.length > 0) && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>Observaciones</h2>
                    <ul>
                        {blocks.map((i, k) => <li key={`b${k}`}><strong>Bloquea:</strong> {i.message}</li>)}
                        {warns.map((i, k) => <li key={`w${k}`}>Revisar: {i.message}</li>)}
                    </ul>
                </section>
            )}

            <section className="card">
                <h2 style={{ marginTop: 0 }}>RECPAM</h2>
                <table className="table">
                    <tbody>
                        <tr><td>Cuenta</td><td>{label(paper.recpam.accountId)}</td></tr>
                        <tr><td>Residual (asiento)</td><td className="num">{money(paper.recpam.residual)}</td></tr>
                        <tr><td>Por partidas monetarias</td><td className="num">{money(paper.recpam.byMonetaryItems)}</td></tr>
                        <tr><td>Diferencia</td><td className="num">{money(paper.recpam.difference)}</td></tr>
                        <tr><td>Tolerancia del ejercicio</td><td className="num">{money(paper.recpam.tolerance)}</td></tr>
                    </tbody>
                </table>
                {canEdit && (
                    <p>
                        <label>Tolerancia ($) <input value={tolerance} onChange={(e) => setTolerance(e.target.value)} inputMode="decimal" size={10} disabled={busy} /></label>{" "}
                        <button type="button" className="btn" disabled={busy} onClick={() => send("POST", { action: "tolerance", tolerance }, "Tolerancia guardada: recalculá el ajuste.")}>Guardar tolerancia</button>
                    </p>
                )}
                {needsJustification && saved && !saved.stale && (
                    <div>
                        <p><strong>La diferencia supera la tolerancia.</strong> Para registrar el asiento (y emitir los EECC) hay que justificarla.</p>
                        <textarea value={justification} onChange={(e) => setJustification(e.target.value)} rows={3} style={{ width: "100%" }} maxLength={2000} disabled={!canEdit || busy} />
                        {canEdit && <button type="button" className="btn" disabled={busy} onClick={() => send("POST", { action: "justify", text: justification }, "Justificación guardada.")}>Guardar justificación</button>}
                    </div>
                )}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Asiento propuesto</h2>
                {paper.entryLines.length === 0 ? <p className="muted">Sin importes para ajustar.</p> : (
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th className="num">Debe</th><th className="num">Haber</th><th>Concepto</th></tr></thead>
                        <tbody>{paper.entryLines.map((l, k) => <tr key={k}><td>{label(l.accountId)}</td><td className="num">{l.debit === "0.00" ? "" : money(l.debit)}</td><td className="num">{l.credit === "0.00" ? "" : money(l.credit)}</td><td>{l.memo}</td></tr>)}</tbody>
                    </table>
                )}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Papel de trabajo</h2>
                <p className="muted">Índice del cierre anterior ({paper.openingMonth}): {paper.openingIndex ?? "—"} · índice del cierre ({paper.closeMonth}): {paper.closeIndex ?? "—"} · coeficiente del ejercicio {coef(paper.annualCoefficient)} · inflación {paper.inflationPct ?? "—"} %.</p>
                <table className="table">
                    <thead><tr><th>Cuenta</th><th>Tratamiento</th><th className="num">Saldo nominal</th><th className="num">Reexpresado</th><th className="num">Ajuste</th></tr></thead>
                    <tbody>
                        {paper.rows.map((r) => (
                            <tr key={r.accountId}>
                                <td>{r.code} {r.name}</td>
                                <td>{r.treatment === "MONETARY" ? "Monetaria" : r.treatment === "CURRENT_VALUE" ? "Valor corriente (inventario)" : "Reexpresada"}</td>
                                <td className="num">{money(r.nominal)}</td>
                                <td className="num">{money(r.restated)}</td>
                                <td className="num">{r.adjustment === "0.00" ? "" : money(r.adjustment)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                <p className="muted text-sm">El detalle por mes de origen y los coeficientes están en el Excel.</p>
            </section>
        </>
    );
}
