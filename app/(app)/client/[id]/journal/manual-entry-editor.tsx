"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export interface EditorEntryLine { accountId: string; debit: string; credit: string; memo: string; counterpartyId: string | null }
export interface EditorEntry { id: string; number: number; date: string; description: string; lines: EditorEntryLine[] }

const empty = (): EditorEntryLine => ({ accountId: "", debit: "", credit: "", memo: "", counterpartyId: null });
/** Importe escrito con coma o punto decimal → número (0 si está vacío o no se entiende). */
const toNum = (s: string) => {
    const raw = s.trim();
    const t = raw.includes(",") ? raw.replace(/\./g, "").replace(",", ".") : raw;
    const n = Number(t);
    return t === "" || !Number.isFinite(n) ? 0 : n;
};
const toApi = (s: string) => { const n = toNum(s); return n === 0 ? "" : n.toFixed(2); };
const fmt = (n: number) => n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Alta de un asiento manual o corrección de uno ya registrado (conserva el
 * número). Debe y Haber tienen que cuadrar; la fecha tiene que caer en un
 * ejercicio abierto (lo controla el servidor).
 */
export function ManualEntryEditor({ clientId, accounts, fichas = [], entry, automatic, onClose }: {
    clientId: string;
    accounts: { id: string; label: string }[];
    /** Fichas de proveedores y clientes, para imputar la línea a una contraparte. */
    fichas?: { id: string; label: string }[];
    entry?: EditorEntry;
    /** El asiento salió de un proceso automático: si se vuelve a generar, se reemplaza. */
    automatic?: boolean;
    onClose?: () => void;
}) {
    const router = useRouter();
    const inFlight = useRef(false);
    const listId = useId();
    const fichaById = useMemo(() => new Map(fichas.map((f) => [f.id, f.label])), [fichas]);
    const fichaByLabel = useMemo(() => new Map(fichas.map((f) => [f.label, f.id])), [fichas]);
    const [fichaText, setFichaText] = useState<string[]>(() => (entry?.lines ?? [empty(), empty()]).map((l) => (l.counterpartyId ? fichaById.get(l.counterpartyId) ?? "(ficha)" : "")));
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [date, setDate] = useState(entry?.date ?? new Date().toISOString().slice(0, 10));
    const [description, setDescription] = useState(entry?.description ?? "");
    const [lines, setLines] = useState<EditorEntryLine[]>(entry?.lines.map((l) => ({ ...l, debit: Number(l.debit) ? l.debit : "", credit: Number(l.credit) ? l.credit : "" })) ?? [empty(), empty()]);
    const totals = useMemo(() => ({ debit: lines.reduce((t, l) => t + toNum(l.debit), 0), credit: lines.reduce((t, l) => t + toNum(l.credit), 0) }), [lines]);
    const diff = Math.round((totals.debit - totals.credit) * 100) / 100;
    const badFicha = fichaText.some((t, i) => t.trim() !== "" && lines[i] && !lines[i].counterpartyId);
    const setFicha = (i: number, text: string) => {
        setFichaText((ts) => ts.map((t, k) => (k === i ? text : t)));
        setLine(i, { counterpartyId: text.trim() === "" ? null : fichaByLabel.get(text) ?? null });
    };

    const setLine = (i: number, patch: Partial<EditorEntryLine>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

    async function save(e: React.FormEvent) {
        e.preventDefault();
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const body = { date, description, lines: lines.filter((l) => l.accountId || toNum(l.debit) || toNum(l.credit)).map((l) => ({ ...l, debit: toApi(l.debit), credit: toApi(l.credit) })) };
            const url = entry ? `/api/clients/${encodeURIComponent(clientId)}/journal/${encodeURIComponent(entry.id)}` : `/api/clients/${encodeURIComponent(clientId)}/journal`;
            const res = await fetch(url, { method: entry ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo guardar el asiento." }); return; }
            setMsg({ ok: true, text: entry ? `Asiento N.º ${j.number} corregido.` : `Asiento N.º ${j.number} registrado.` });
            if (!entry) { setDescription(""); setLines([empty(), empty()]); setFichaText(["", ""]); }
            router.refresh();
            onClose?.();
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setBusy(false); }
    }

    return (
        <form onSubmit={save} className="stack" aria-label={entry ? `Editar asiento N.º ${entry.number}` : "Nuevo asiento manual"}>
            {automatic && <p className="hint">Este asiento salió de un proceso automático: si lo volvés a generar desde su origen, se reemplaza y se pierde esta corrección.</p>}
            <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
                <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                    <label>Fecha<input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></label>
                    <label style={{ flex: 1, minWidth: "18rem" }}>Concepto<input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} required /></label>
                </div>
                <table className="table" style={{ width: "100%" }}>
                    <thead><tr><th>Cuenta</th><th>Detalle</th><th style={{ textAlign: "right" }}>Debe</th><th style={{ textAlign: "right" }}>Haber</th><th></th></tr></thead>
                    <tbody>
                        {lines.map((l, i) => (
                            <tr key={i}>
                                <td>
                                    <select className="input" aria-label={`Cuenta de la línea ${i + 1}`} value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })}>
                                        <option value="">— Elegir cuenta —</option>
                                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                                    </select>
                                    {fichas.length > 0 && (
                                        <input className="input" list={listId} aria-label={`Ficha de la línea ${i + 1} (opcional)`} placeholder="Ficha (opcional): nombre o CUIT"
                                            value={fichaText[i] ?? ""} onChange={(e) => setFicha(i, e.target.value)}
                                            aria-invalid={(fichaText[i] ?? "").trim() !== "" && !l.counterpartyId} style={{ marginTop: "0.25rem" }} />
                                    )}
                                </td>
                                <td><input className="input" aria-label={`Detalle de la línea ${i + 1}`} value={l.memo} onChange={(e) => setLine(i, { memo: e.target.value })} maxLength={200} /></td>
                                <td><input className="input" aria-label={`Debe de la línea ${i + 1}`} inputMode="decimal" style={{ textAlign: "right" }} value={l.debit} onChange={(e) => setLine(i, { debit: e.target.value })} placeholder="0,00" /></td>
                                <td><input className="input" aria-label={`Haber de la línea ${i + 1}`} inputMode="decimal" style={{ textAlign: "right" }} value={l.credit} onChange={(e) => setLine(i, { credit: e.target.value })} placeholder="0,00" /></td>
                                <td><button type="button" className="btn btn-secondary" aria-label={`Quitar la línea ${i + 1}`} onClick={() => { setLines((ls) => ls.filter((_, k) => k !== i)); setFichaText((ts) => ts.filter((_, k) => k !== i)); }} disabled={lines.length <= 2}>Quitar</button></td>
                            </tr>
                        ))}
                        <tr>
                            <td colSpan={2}><strong>Totales</strong>{diff !== 0 && <span role="status" style={{ color: "var(--danger, #b00)" }}> · diferencia {fmt(Math.abs(diff))}</span>}</td>
                            <td style={{ textAlign: "right" }}><strong>{fmt(totals.debit)}</strong></td>
                            <td style={{ textAlign: "right" }}><strong>{fmt(totals.credit)}</strong></td>
                            <td></td>
                        </tr>
                    </tbody>
                </table>
                <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-secondary" onClick={() => { setLines((ls) => [...ls, empty()]); setFichaText((ts) => [...ts, ""]); }}>Agregar línea</button>
                    <button type="submit" className="btn btn-primary" disabled={diff !== 0 || totals.debit === 0 || badFicha}>{busy ? "Guardando…" : entry ? "Guardar corrección" : "Registrar asiento"}</button>
                    {onClose && <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>}
                </div>
                {badFicha && <p className="hint" role="status">Hay una ficha escrita que no coincide con ninguna: elegila de la lista o dejá el campo vacío.</p>}
                {fichas.length > 0 && <datalist id={listId}>{fichas.map((f) => <option key={f.id} value={f.label} />)}</datalist>}
            </fieldset>
            {msg && <p role={msg.ok ? "status" : "alert"} style={{ color: msg.ok ? undefined : "var(--danger, #b00)" }}>{msg.text}</p>}
        </form>
    );
}

/** Botón «Editar» de un asiento del libro diario: abre el editor en el lugar. */
export function EditEntryButton({ clientId, accounts, fichas, entry, automatic }: { clientId: string; accounts: { id: string; label: string }[]; fichas?: { id: string; label: string }[]; entry: EditorEntry; automatic: boolean }) {
    const [open, setOpen] = useState(false);
    if (!open) return <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>Editar</button>;
    return (
        <div style={{ flexBasis: "100%" }}>
            <ManualEntryEditor clientId={clientId} accounts={accounts} fichas={fichas} entry={entry} automatic={automatic} onClose={() => setOpen(false)} />
        </div>
    );
}
