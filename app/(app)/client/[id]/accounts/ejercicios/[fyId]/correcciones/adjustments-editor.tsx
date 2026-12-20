"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
const STATUS_LABEL = { PROPOSED: "Propuesta", ACCEPTED: "Aceptada", REJECTED: "Rechazada" } as const;
import type { AdjustmentsView } from "@/lib/eecc/adjustments-service";

type Line = { accountId: string; debit: string; credit: string; memo: string };
const EMPTY: Line = { accountId: "", debit: "", credit: "", memo: "" };
const num = (s: string) => Number(s.replace(",", ".")) || 0;
const money = (n: number) => n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function AdjustmentsEditor({ clientId, view, canEdit }: { clientId: string; view: AdjustmentsView; canEdit: boolean }) {
    const router = useRouter();
    const url = `/api/clients/${clientId}/fiscal-years/${view.fiscalYear.id}/adjustments`;
    const [sending, setSending] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const inFlight = useRef(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [editing, setEditing] = useState<string | null>(null);
    const [description, setDescription] = useState("");
    const [lines, setLines] = useState<Line[]>([{ ...EMPTY }, { ...EMPTY }]);
    const [notes, setNotes] = useState<Record<string, string>>({});
    const editable = canEdit && view.fiscalYear.editable;
    const accountLabel = new Map(view.accounts.map((a) => [a.id, `${a.code} ${a.name}`]));
    const debit = lines.reduce((t, l) => t + num(l.debit), 0), credit = lines.reduce((t, l) => t + num(l.credit), 0);

    async function send(body: unknown, okText: string | ((j: Record<string, unknown>) => string)) {
        if (inFlight.current) return false;
        inFlight.current = true; setSending(true); setMsg(null);
        try {
            const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación." }); return false; }
            setMsg({ ok: true, text: typeof okText === "string" ? okText : okText(j ?? {}) });
            startTransition(() => router.refresh());
            return true;
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
            return false;
        } finally { inFlight.current = false; setSending(false); }
    }

    function reset() { setEditing(null); setDescription(""); setLines([{ ...EMPTY }, { ...EMPTY }]); }
    function edit(item: AdjustmentsView["items"][number]) { setEditing(item.id); setDescription(item.description); setLines(item.lines.map((l) => ({ ...l }))); }
    const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

    async function save() {
        const body = { action: editing ? "update" : "propose", id: editing ?? undefined, description, lines };
        if (await send(body, editing ? "Corrección actualizada." : (j) => `Corrección N° ${String(j.number ?? "")} propuesta.`)) reset();
    }

    return (
        <>
            {msg && <p role="status" style={{ color: msg.ok ? "var(--success)" : "var(--danger)" }}>{msg.text}</p>}
            {!view.fiscalYear.editable && <p className="muted">El ejercicio está cerrado o los estados están emitidos: la hoja es sólo de consulta.</p>}
            <p><strong>{view.pending === 0 ? "No hay correcciones pendientes." : `${view.pending} ${view.pending === 1 ? "corrección pendiente" : "correcciones pendientes"} de resolver.`}</strong></p>

            {view.items.length > 0 && (
                <table className="table">
                    <thead><tr><th>N°</th><th>Motivo y asiento</th><th>Estado</th><th></th></tr></thead>
                    <tbody>
                        {view.items.map((it) => (
                            <tr key={it.id}>
                                <td>{it.number}</td>
                                <td>
                                    <div>{it.description}</div>
                                    <ul className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
                                        {it.lines.map((l, k) => <li key={k}>{accountLabel.get(l.accountId) ?? "cuenta borrada"}: {Number(l.debit) ? `Debe $${money(Number(l.debit))}` : `Haber $${money(Number(l.credit))}`}{l.memo ? ` (${l.memo})` : ""}</li>)}
                                    </ul>
                                    {it.decisionNote && <div className="muted">Motivo del rechazo: {it.decisionNote}</div>}
                                </td>
                                <td>{STATUS_LABEL[it.status]}{it.entryNumber ? ` (asiento N° ${it.entryNumber})` : ""}</td>
                                <td>
                                    {editable && it.status === "PROPOSED" && (
                                        <>
                                            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send({ action: "accept", id: it.id }, (j) => `Corrección aceptada: asiento N° ${String(j.entryNumber ?? "")}.`)}>Aceptar</button>{" "}
                                            <button type="button" className="btn" disabled={busy} onClick={() => edit(it)}>Editar</button>{" "}
                                            <button type="button" className="btn" disabled={busy} onClick={() => send({ action: "delete", id: it.id }, "Corrección borrada.")}>Borrar</button>
                                            <div style={{ marginTop: 4 }}>
                                                <input aria-label={`Motivo del rechazo de la corrección ${it.number}`} placeholder="Motivo del rechazo" value={notes[it.id] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [it.id]: e.target.value }))} maxLength={1000} />{" "}
                                                <button type="button" className="btn" disabled={busy} onClick={() => send({ action: "reject", id: it.id, note: notes[it.id] ?? "" }, "Corrección rechazada.")}>Rechazar</button>
                                            </div>
                                        </>
                                    )}
                                    {editable && it.status !== "PROPOSED" && <button type="button" className="btn" disabled={busy} onClick={() => send({ action: "reopen", id: it.id }, it.status === "ACCEPTED" ? "Corrección reabierta: se quitó su asiento." : "Corrección reabierta.")}>Reabrir</button>}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            {editable && (
                <section className="card" style={{ marginTop: "1.5rem" }}>
                    <h2>{editing ? "Editar la corrección" : "Nueva corrección"}</h2>
                    <label>Motivo<br /><input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} style={{ width: "100%" }} /></label>
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th>Debe</th><th>Haber</th><th>Leyenda</th><th></th></tr></thead>
                        <tbody>
                            {lines.map((l, i) => (
                                <tr key={i}>
                                    <td><select aria-label={`Cuenta del renglón ${i + 1}`} value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })}>
                                        <option value="">Elegí la cuenta</option>
                                        {view.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                                    </select></td>
                                    <td><input aria-label={`Debe del renglón ${i + 1}`} inputMode="decimal" value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value })} size={12} /></td>
                                    <td><input aria-label={`Haber del renglón ${i + 1}`} inputMode="decimal" value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value })} size={12} /></td>
                                    <td><input aria-label={`Leyenda del renglón ${i + 1}`} value={l.memo} onChange={(e) => setLine(i, { memo: e.target.value })} maxLength={200} /></td>
                                    <td>{lines.length > 2 && <button type="button" className="btn" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}>Quitar</button>}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot><tr><td>Totales</td><td>${money(debit)}</td><td>${money(credit)}</td><td colSpan={2}>{Math.abs(debit - credit) < 0.005 ? "" : "El asiento no cuadra"}</td></tr></tfoot>
                    </table>
                    <p>
                        <button type="button" className="btn" onClick={() => setLines((ls) => [...ls, { ...EMPTY }])}>Agregar renglón</button>{" "}
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>{editing ? "Guardar los cambios" : "Proponer la corrección"}</button>{" "}
                        {editing && <button type="button" className="btn" onClick={reset}>Cancelar</button>}
                    </p>
                </section>
            )}
        </>
    );
}
