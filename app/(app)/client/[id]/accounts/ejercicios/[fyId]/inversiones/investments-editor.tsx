"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { InvestmentsView } from "@/lib/eecc/investments-service";
import { INVESTMENT_KIND_LABEL } from "@/lib/eecc/investments";

const money = (s: string | null | undefined) => (s == null ? "—" : Number(s).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const qty = (s: string | null) => (s == null ? "—" : Number(s).toLocaleString("es-AR", { maximumFractionDigits: 6 }));
const dmy = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");
const SHOWN = 200;

async function toBase64(file: File): Promise<string> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
}

type SheetIssue = { level: "ERROR" | "WARN"; row: number | null; message: string };

export function InvestmentsEditor({ clientId, view, canEdit }: { clientId: string; view: InvestmentsView; canEdit: boolean }) {
    const router = useRouter();
    const url = `/api/clients/${clientId}/fiscal-years/${view.fiscalYear.id}/investments`;
    const [sending, setSending] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const inFlight = useRef(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [sheetIssues, setSheetIssues] = useState<SheetIssue[]>([]);
    const [defaultAccountId, setDefaultAccountId] = useState(view.investmentAccounts.length === 1 ? view.investmentAccounts[0].id : "");
    const [resultAccountId, setResultAccountId] = useState(view.resultAccountId ?? "");
    const [showAll, setShowAll] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);

    async function send(method: string, body: unknown, okText: string | ((j: Record<string, unknown>) => string)) {
        if (inFlight.current) return;
        inFlight.current = true; setSending(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación." }); return; }
            if (j && Array.isArray(j.issues)) setSheetIssues(j.issues as SheetIssue[]);
            if (j && j.ok === false) { setMsg({ ok: false, text: "La planilla tiene errores: no se importó nada." }); return; }
            setMsg({ ok: true, text: typeof okText === "string" ? okText : okText(j ?? {}) });
            startTransition(() => router.refresh());
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setSending(false); }
    }

    async function importFile() {
        const file = fileRef.current?.files?.[0];
        if (!file) { setMsg({ ok: false, text: "Elegí la planilla de inversiones." }); return; }
        if (file.size > 2 * 1024 * 1024) { setMsg({ ok: false, text: "La planilla supera los 2 MB." }); return; }
        setSheetIssues([]);
        await send("POST", { action: "import", file: await toBase64(file), name: file.name, defaultAccountId: defaultAccountId || null }, (j) => `Planilla importada: ${String(j.items ?? 0)} inversiones. Calculá la valuación.`);
    }

    const saved = view.saved;
    const paper = saved && !saved.stale ? saved.paper : view.current;
    const label = (id: string | null) => (id ? view.accountLabels[id] ?? id : "—");
    const blocks = paper.issues.filter((i) => i.level === "BLOCK");
    const warns = paper.issues.filter((i) => i.level === "WARN");
    const edit = canEdit && view.editable;
    const canPost = edit && !!saved && !saved.stale && !paper.blocked && paper.entryLines.length > 0;
    const items = showAll ? view.items : view.items.slice(0, SHOWN);

    return (
        <>
            <section className="card">
                <h2 style={{ marginTop: 0 }}>Tenencia al cierre</h2>
                <p>
                    {view.source ? <>Planilla «{view.source.name}», importada el {dmy(view.source.importedAt.slice(0, 10))}: {view.items.length} inversiones.</> : "Todavía no se importó la planilla de inversiones de este ejercicio."}
                </p>
                {!view.editable && <p className="muted">El ejercicio está {view.fiscalYear.status === "ISSUED" ? "emitido" : "cerrado"}: las inversiones ya no se modifican.</p>}
                {edit && (
                    <>
                        <p className="muted">Excel o CSV con «Descripción» y «Cantidad» con «Cotización» de cierre (cuotapartes × valor de la cuotaparte, nominales × precio), o sólo «Valuación» (por ejemplo, un plazo fijo con sus intereses devengados). Opcionales: «Tipo» (FCI, plazo fijo, títulos), «Moneda» y «Tipo de cambio» (obligatorio en moneda extranjera), «Vencimiento», «Valuación» (se controla) y «Cuenta» (código del plan; si no está, va a la cuenta elegida). Importar reemplaza la planilla anterior.</p>
                        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "center" }}>
                            <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" disabled={busy} />
                            <label>Cuenta de inversiones{" "}
                                <select value={defaultAccountId} onChange={(e) => setDefaultAccountId(e.target.value)} disabled={busy}>
                                    <option value="">— según la columna «Cuenta» —</option>
                                    {view.investmentAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                                </select>
                            </label>
                            <button type="button" className="btn" disabled={busy} onClick={importFile}>{busy ? "Procesando…" : "Importar la planilla"}</button>
                            {view.source && saved?.status !== "POSTED" && <button type="button" className="btn" disabled={busy} onClick={() => send("POST", { action: "clear" }, "Planilla borrada.")}>Borrar la planilla</button>}
                        </div>
                        {view.investmentAccounts.length === 0 && <p className="muted">Ninguna cuenta del plan tiene el rubro «Inversiones» en los atributos de EECC: marcalas primero o usá la columna «Cuenta».</p>}
                    </>
                )}
                {sheetIssues.length > 0 && (
                    <ul>{sheetIssues.map((i, k) => <li key={k} style={{ color: i.level === "ERROR" ? "var(--danger)" : undefined }}>{i.level === "ERROR" ? "Error" : "Aviso"}: {i.message}</li>)}</ul>
                )}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Valuación al cierre y resultado por tenencia</h2>
                <p>
                    {!saved && view.source && "Todavía no se calculó la valuación."}
                    {saved && saved.status === "POSTED" && <>Asiento registrado en el libro histórico (N° {saved.entryNumber ?? "—"}).</>}
                    {saved && saved.status === "PROPOSED" && "Calculado; el asiento todavía no se registró."}
                    {saved?.stale && <strong> La planilla o el mayor cambiaron desde el último cálculo: recalculá{saved.status === "POSTED" ? " y volvé a registrar el asiento (y después el ajuste por inflación)" : ""}.</strong>}
                </p>
                {edit && view.source && (
                    <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "center" }}>
                        <label>Resultado por tenencia{" "}
                            <select value={resultAccountId} onChange={(e) => setResultAccountId(e.target.value)} disabled={busy}>
                                <option value="">— elegí una cuenta —</option>
                                {view.resultAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                            </select>
                        </label>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send("POST", { action: "compute", resultAccountId: resultAccountId || null }, "Valuación calculada y guardada.")}>{busy ? "Procesando…" : saved ? "Recalcular" : "Calcular"}</button>
                        <button type="button" className="btn" disabled={busy || !canPost} onClick={() => send("POST", { action: "post" }, "Asiento registrado. Recalculá el ajuste por inflación.")}>{saved?.status === "POSTED" ? "Volver a registrar el asiento" : "Registrar el asiento"}</button>
                        {saved?.status === "POSTED" && <button type="button" className="btn" disabled={busy} onClick={() => send("DELETE", undefined, "Asiento quitado.")}>Quitar el asiento</button>}
                    </div>
                )}
                {view.source && <p><a href={`${url}?format=xlsx`}>Descargar el papel de trabajo (Excel)</a></p>}
                {msg && <p role="status" style={{ color: msg.ok ? "var(--success)" : "var(--danger)" }}>{msg.text}</p>}

                {paper.rows.length > 0 && (
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th className="num">Inversiones</th><th className="num">Valor al cierre</th><th className="num">Saldo del mayor</th><th className="num">Ajuste</th></tr></thead>
                        <tbody>
                            {paper.rows.map((r) => <tr key={r.accountId}><td>{label(r.accountId)}</td><td className="num">{r.items}</td><td className="num">{money(r.closingValue)}</td><td className="num">{money(r.ledger)}</td><td className="num">{money(r.adjustment)}</td></tr>)}
                            <tr style={{ fontWeight: 600 }}><td>Total</td><td className="num">{paper.rows.reduce((a, r) => a + r.items, 0)}</td><td className="num">{money(paper.total.closingValue)}</td><td className="num">{money(paper.total.ledger)}</td><td className="num">{money(paper.total.adjustment)}</td></tr>
                        </tbody>
                    </table>
                )}
                {paper.result.accountId && <p>{label(paper.result.accountId)}: saldo {money(paper.result.before)} antes del asiento y {money(paper.result.after)} después.</p>}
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
                <h2 style={{ marginTop: 0 }}>Asiento propuesto</h2>
                {paper.entryLines.length === 0 ? <p className="muted">Sin diferencias para registrar.</p> : (
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th className="num">Debe</th><th className="num">Haber</th><th>Concepto</th></tr></thead>
                        <tbody>{paper.entryLines.map((l, k) => <tr key={k}><td>{label(l.accountId)}</td><td className="num">{l.debit === "0.00" ? "" : money(l.debit)}</td><td className="num">{l.credit === "0.00" ? "" : money(l.credit)}</td><td>{l.memo}</td></tr>)}</tbody>
                    </table>
                )}
            </section>

            {view.items.length > 0 && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>Detalle de la tenencia</h2>
                    <div style={{ overflowX: "auto" }}>
                        <table className="table">
                            <thead><tr><th className="num">Fila</th><th>Cuenta</th><th>Tipo</th><th>Descripción</th><th>Moneda</th><th className="num">Cantidad</th><th className="num">Cotización</th><th className="num">Tipo de cambio</th><th>Vencimiento</th><th className="num">Valor</th></tr></thead>
                            <tbody>{items.map((i) => <tr key={i.position}><td className="num">{i.position}</td><td>{label(i.accountId)}</td><td>{INVESTMENT_KIND_LABEL[i.kind]}</td><td>{i.description}</td><td>{i.currency}</td><td className="num">{qty(i.quantity)}</td><td className="num">{qty(i.unitPrice)}</td><td className="num">{qty(i.exchangeRate)}</td><td>{dmy(i.maturityDate)}</td><td className="num">{money(i.value)}</td></tr>)}</tbody>
                        </table>
                    </div>
                    {view.items.length > SHOWN && <p><button type="button" className="btn" onClick={() => setShowAll((v) => !v)}>{showAll ? "Mostrar menos" : `Mostrar las ${view.items.length} inversiones`}</button></p>}
                </section>
            )}
        </>
    );
}
