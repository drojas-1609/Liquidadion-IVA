"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatMoney } from "@/lib/format";

export interface EditorLine { accountCode: string; debit: string; credit: string; cuit: string | null; name: string | null }
type Account = { code: string; name: string; role: string | null };
type Ficha = { accountCode: string; cuit: string; name: string; debit: string; credit: string };

/** «1.234,56» o «1234.56» → centavos (entero); vacío → 0; inválido → null. */
function cents(v: string): number | null {
    let t = v.trim().replace(/\$|\s/g, "");
    if (t === "") return 0;
    if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    return Math.round(Number(t) * 100);
}
const show = (dec: string) => (Number(dec) === 0 ? "" : dec.replace(".", ","));
const fmtCents = (c: number) => formatMoney((c / 100).toFixed(2));

async function toBase64(file: File): Promise<string> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
}

/**
 * Apertura de un libro: grilla de cuentas patrimoniales (Debe / Haber), detalle
 * por ficha para Proveedores y Deudores, importación de la planilla de saldos
 * del sistema anterior y, en el libro ajustado, copia del histórico.
 */
export function OpeningEditor(props: { clientId: string; fiscalYearId: string; ledger: "HISTORIC" | "ADJUSTED"; title: string; entry: { number: number } | null; accounts: Account[]; initial: EditorLine[]; canEdit: boolean; canCopyHistoric?: boolean }) {
    const router = useRouter();
    const split = (ls: EditorLine[]) => {
        const general: Record<string, { debit: string; credit: string }> = {};
        const fichas: Ficha[] = [];
        for (const l of ls) {
            if (l.cuit) fichas.push({ accountCode: l.accountCode, cuit: l.cuit, name: l.name ?? "", debit: show(l.debit), credit: show(l.credit) });
            else general[l.accountCode] = { debit: show(l.debit), credit: show(l.credit) };
        }
        return { general, fichas };
    };
    const init = split(props.initial);
    const [general, setGeneral] = useState(init.general);
    const [fichas, setFichas] = useState<Ficha[]>(init.fichas);
    const [filter, setFilter] = useState("");
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
    const [issues, setIssues] = useState<string[]>([]);
    const [open, setOpen] = useState(props.initial.length > 0);
    const inFlight = useRef(false);
    const base = `/api/clients/${encodeURIComponent(props.clientId)}/fiscal-years/${encodeURIComponent(props.fiscalYearId)}/opening`;
    const fichaAccounts = props.accounts.filter((a) => a.role === "SUPPLIERS" || a.role === "CUSTOMERS" || a.code.startsWith("1.03") || a.code.startsWith("2.01"));

    const totals = useMemo(() => {
        let d = 0, c = 0, bad = false;
        const add = (x: string, y: string) => { const a = cents(x), b = cents(y); if (a === null || b === null) bad = true; else { d += a; c += b; } };
        Object.values(general).forEach((g) => add(g.debit, g.credit));
        fichas.forEach((f) => add(f.debit, f.credit));
        return { d, c, bad };
    }, [general, fichas]);

    function lines(): EditorLine[] {
        const out: EditorLine[] = [];
        for (const [code, g] of Object.entries(general)) if ((cents(g.debit) ?? 0) + (cents(g.credit) ?? 0) > 0) out.push({ accountCode: code, debit: g.debit, credit: g.credit, cuit: null, name: null });
        for (const f of fichas) if (f.cuit.trim() && (cents(f.debit) ?? 0) + (cents(f.credit) ?? 0) > 0) out.push({ accountCode: f.accountCode, debit: f.debit, credit: f.credit, cuit: f.cuit.replace(/\D/g, ""), name: f.name });
        return out;
    }
    function load(ls: EditorLine[]) { const s = split(ls); setGeneral(s.general); setFichas(s.fichas); setOpen(true); }

    async function call(fn: () => Promise<void>) {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try { await fn(); } catch { setMsg({ kind: "error", text: "No se pudo conectar con el servidor." }); } finally { inFlight.current = false; setBusy(false); }
    }
    const save = () => call(async () => {
        const res = await fetch(base, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ledger: props.ledger, lines: lines() }) });
        const j = await res.json().catch(() => null);
        if (!res.ok) { setMsg({ kind: "error", text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo grabar la apertura." }); return; }
        setMsg({ kind: "ok", text: `Apertura grabada: asiento N° ${j.number}${j.replaced ? " (reemplazado)" : ""}${j.createdFichas ? ` · ${j.createdFichas} fichas nuevas` : ""}.` });
        router.refresh();
    });
    const importFile = (file: File) => call(async () => {
        const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: await toBase64(file), name: file.name }) });
        const j = await res.json().catch(() => null);
        if (!res.ok) { setMsg({ kind: "error", text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo leer la planilla." }); return; }
        load(j.lines as EditorLine[]);
        setIssues((j.issues as { row: number | null; message: string }[]).map((i) => (i.row ? `Fila ${i.row}: ${i.message}` : i.message)));
        setMsg({ kind: "ok", text: `Planilla leída: ${j.lines.length} saldos. Revisalos y grabá la apertura.` });
    });
    const copyHistoric = () => call(async () => {
        const res = await fetch(`${base}?ledger=HISTORIC`);
        const j = await res.json().catch(() => null);
        if (!res.ok) { setMsg({ kind: "error", text: "No se pudo leer la apertura histórica." }); return; }
        load(j.lines as EditorLine[]);
        setMsg({ kind: "ok", text: "Se copiaron los saldos históricos: ajustalos si corresponde y grabá." });
    });

    const shown = props.accounts.filter((a) => !filter || `${a.code} ${a.name}`.toLowerCase().includes(filter.toLowerCase()) || (general[a.code] && (cents(general[a.code].debit) || cents(general[a.code].credit))));
    const diff = totals.d - totals.c;
    const ro = !props.canEdit || busy;
    return (
        <section className="card" style={{ marginTop: "var(--spacing-lg)" }}>
            <h2 style={{ marginTop: 0 }}>{props.title}</h2>
            <p className="text-sm muted">{props.entry ? `Asiento N° ${props.entry.number} en el libro diario.` : "Sin cargar."} {props.ledger === "ADJUSTED" && "Saldos en moneda homogénea al inicio del ejercicio, según el balance ajustado anterior. Se graba en el libro ajustado y no se mezcla con los saldos históricos."}</p>
            {props.canEdit && (
                <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "center" }}>
                    <label className="text-sm">Importar planilla de saldos (Excel o CSV: Código, Debe, Haber o Saldo; opcional CUIT y Nombre)<br />
                        <input type="file" accept=".xlsx,.xls,.csv" disabled={ro} onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ""; }} />
                    </label>
                    {props.ledger === "ADJUSTED" && props.canCopyHistoric && <button type="button" className="btn btn-secondary" disabled={ro} onClick={copyHistoric}>Copiar del histórico</button>}
                    {!open && <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>Cargar en la grilla</button>}
                </div>
            )}
            {issues.length > 0 && <ul role="alert" className="text-sm">{issues.map((i) => <li key={i}>{i}</li>)}</ul>}
            {open && (
                <>
                    <p style={{ marginTop: "var(--spacing-md)" }}><input type="search" placeholder="Buscar cuenta" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 280 }} aria-label="Buscar cuenta" /></p>
                    <div style={{ maxHeight: 420, overflowY: "auto" }}>
                        <table className="table">
                            <thead><tr><th>Cuenta</th><th style={{ textAlign: "right" }}>Debe</th><th style={{ textAlign: "right" }}>Haber</th></tr></thead>
                            <tbody>
                                {shown.map((a) => {
                                    const g = general[a.code] ?? { debit: "", credit: "" };
                                    const set = (k: "debit" | "credit", v: string) => setGeneral((s) => ({ ...s, [a.code]: { ...g, [k]: v } }));
                                    return (
                                        <tr key={a.code}>
                                            <td className="text-sm">{a.code} · {a.name}{fichas.some((f) => f.accountCode === a.code) && <span className="muted"> (+ detalle por ficha)</span>}</td>
                                            <td><input aria-label={`Debe ${a.code}`} value={g.debit} disabled={ro} inputMode="decimal" onChange={(e) => set("debit", e.target.value)} style={{ width: 140, textAlign: "right" }} /></td>
                                            <td><input aria-label={`Haber ${a.code}`} value={g.credit} disabled={ro} inputMode="decimal" onChange={(e) => set("credit", e.target.value)} style={{ width: 140, textAlign: "right" }} /></td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <h3>Detalle por ficha (Proveedores y Deudores)</h3>
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th>CUIT</th><th>Nombre</th><th style={{ textAlign: "right" }}>Debe</th><th style={{ textAlign: "right" }}>Haber</th><th></th></tr></thead>
                        <tbody>
                            {fichas.map((f, i) => {
                                const set = (k: keyof Ficha, v: string) => setFichas((s) => s.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
                                return (
                                    <tr key={i}>
                                        <td><select value={f.accountCode} disabled={ro} onChange={(e) => set("accountCode", e.target.value)} aria-label="Cuenta de la ficha">{fichaAccounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select></td>
                                        <td><input value={f.cuit} disabled={ro} maxLength={13} onChange={(e) => set("cuit", e.target.value)} style={{ width: 130 }} aria-label="CUIT" /></td>
                                        <td><input value={f.name} disabled={ro} maxLength={200} onChange={(e) => set("name", e.target.value)} aria-label="Nombre" /></td>
                                        <td><input value={f.debit} disabled={ro} inputMode="decimal" onChange={(e) => set("debit", e.target.value)} style={{ width: 120, textAlign: "right" }} aria-label="Debe de la ficha" /></td>
                                        <td><input value={f.credit} disabled={ro} inputMode="decimal" onChange={(e) => set("credit", e.target.value)} style={{ width: 120, textAlign: "right" }} aria-label="Haber de la ficha" /></td>
                                        <td>{props.canEdit && <button type="button" className="btn btn-secondary" disabled={ro} onClick={() => setFichas((s) => s.filter((_, j) => j !== i))}>Quitar</button>}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {props.canEdit && fichaAccounts.length > 0 && <button type="button" className="btn btn-secondary" disabled={ro} onClick={() => setFichas((s) => [...s, { accountCode: fichaAccounts.find((a) => a.role === "SUPPLIERS")?.code ?? fichaAccounts[0].code, cuit: "", name: "", debit: "", credit: "" }])}>Agregar ficha</button>}
                    <p role="status" style={{ marginTop: "var(--spacing-md)" }}>
                        <strong>Debe {fmtCents(totals.d)} · Haber {fmtCents(totals.c)}</strong>
                        {totals.bad ? <span style={{ color: "var(--danger, #dc2626)" }}> · hay importes inválidos</span> : diff !== 0 ? <span style={{ color: "var(--danger, #dc2626)" }}> · diferencia {fmtCents(diff)}</span> : totals.d > 0 ? " · cuadra" : ""}
                    </p>
                    {props.canEdit && <button type="button" className="btn btn-primary" disabled={ro || totals.bad || diff !== 0 || totals.d === 0} onClick={save}>{busy ? "Grabando…" : props.entry ? "Grabar (reemplaza la apertura)" : "Grabar apertura"}</button>}
                </>
            )}
            {msg && <p role={msg.kind === "error" ? "alert" : "status"} className="text-sm" style={msg.kind === "error" ? { color: "var(--danger, #dc2626)" } : undefined}>{msg.text}</p>}
        </section>
    );
}
