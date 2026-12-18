"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ASSET_GROUPS, ESP_GROUP_LABEL, LIABILITY_GROUPS } from "@/lib/eecc/catalog";
import type { StatementsView as View } from "@/lib/eecc/statements-service";
import type { StoredLine } from "@/lib/eecc/comparative-pdf";

/** Importe contable: negativos entre paréntesis, cero como «-». */
const money = (s: string | null | undefined) => {
    if (s == null || s === "") return "";
    const v = Number(s);
    if (v === 0) return "-";
    const t = Math.abs(v).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return v < 0 ? `(${t})` : t;
};
const dmy = (iso: string | null | undefined) => (iso ? iso.split("-").reverse().join("/") : "—");
const num = { textAlign: "right" as const, whiteSpace: "nowrap" as const };

async function toBase64(file: File): Promise<string> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
}

const TERM_LABEL = { CURRENT: "corriente", NON_CURRENT: "no corriente" } as const;
const ESP_OPTIONS = [...ASSET_GROUPS, ...LIABILITY_GROUPS].flatMap((g) => (["CURRENT", "NON_CURRENT"] as const).map((t) => ({ value: `${g}|${t}`, label: `${ESP_GROUP_LABEL[g]} (${TERM_LABEL[t]})` })));
const TOTAL_LABEL: Record<string, string> = {
    ASSET_CURRENT: "Total activo corriente", ASSET_NON_CURRENT: "Total activo no corriente", ASSETS: "Total del activo",
    LIAB_CURRENT: "Total pasivo corriente", LIAB_NON_CURRENT: "Total pasivo no corriente", LIABILITIES: "Total del pasivo", LIAB_EQUITY: "Total pasivo y PN",
    GROSS: "Resultado bruto", PRE_TAX: "Resultado antes de impuesto", RESULT: "Resultado del ejercicio",
};

/** Valor del selector de asignación de un renglón. */
function assignOf(l: StoredLine): string {
    if (l.kind === "ITEM") return l.statement === "ESP" ? `ITEM|${l.group}|${l.term}` : `ITEM|${l.line}`;
    if (l.kind === "TOTAL") return `TOTAL|${l.total}`;
    return l.kind;
}
function withAssign(l: StoredLine, v: string): StoredLine {
    const base = { statement: l.statement, label: l.label, amount: l.amount };
    const [kind, a, b] = v.split("|");
    if (kind === "ITEM" && l.statement === "ESP") return { ...base, kind: "ITEM", group: a as StoredLine["group"], term: b as StoredLine["term"] };
    if (kind === "ITEM") return { ...base, kind: "ITEM", line: a as StoredLine["line"] };
    if (kind === "TOTAL") return { ...base, kind: "TOTAL", total: a as StoredLine["total"] };
    return { ...base, kind: kind as StoredLine["kind"] };
}

export function StatementsView({ clientId, view, canEdit }: { clientId: string; view: View; canEdit: boolean }) {
    const router = useRouter();
    const url = `/api/clients/${clientId}/fiscal-years/${view.fiscalYear.id}/statements`;
    const [sending, setSending] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const inFlight = useRef(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [lines, setLines] = useState<StoredLine[]>(view.comparative.record?.lines ?? []);
    const [dirty, setDirty] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const p = view.paper;
    const prior = p.comparative !== null;
    const rec = view.comparative.record;
    const edit = canEdit && view.editable;

    async function send(method: string, body: unknown, okText: string) {
        if (inFlight.current) return;
        inFlight.current = true; setSending(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación." }); return; }
            if (j && j.ok === false) {
                const errs = Array.isArray(j.issues) ? (j.issues as { level: string; message: string }[]).filter((i) => i.level === "ERROR").map((i) => i.message) : [];
                setMsg({ ok: false, text: errs.join(" ") || "No se pudo leer el PDF." });
                return;
            }
            setMsg({ ok: true, text: okText });
            setDirty(false);
            startTransition(() => router.refresh());
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setSending(false); }
    }

    async function importPdf() {
        const file = fileRef.current?.files?.[0];
        if (!file) { setMsg({ ok: false, text: "Elegí el PDF de los estados contables del ejercicio anterior." }); return; }
        if (file.size > 4 * 1024 * 1024) { setMsg({ ok: false, text: "El PDF supera los 4 MB." }); return; }
        await send("POST", { action: "import", file: await toBase64(file), name: file.name }, "PDF leído. Revisá las cifras, asigná lo pendiente y confirmá.");
    }
    const setLine = (i: number, l: StoredLine) => { setLines((ls) => ls.map((x, k) => (k === i ? l : x))); setDirty(true); };
    const addLine = (statement: "ESP" | "ER") => { setLines((ls) => [...ls, { statement, kind: "UNASSIGNED", label: "", amount: "0.00" }]); setDirty(true); };
    const removeLine = (i: number) => { setLines((ls) => ls.filter((_, k) => k !== i)); setDirty(true); };

    const blocks = p.issues.filter((i) => i.level === "BLOCK");
    const warns = p.issues.filter((i) => i.level === "WARN");
    const head = (
        <thead><tr><th></th><th>Ref.</th><th style={num}>{dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>{dmy(p.comparative!.endDate)}</th>}</tr></thead>
    );
    const amountCells = (cur: string, pri: string | null, strong = false) => (
        <>
            <td style={{ ...num, fontWeight: strong ? 600 : undefined }}>{money(cur)}</td>
            {prior && <td style={{ ...num, fontWeight: strong ? 600 : undefined }}>{money(pri)}</td>}
        </>
    );
    const section = (title: string, s: View["paper"]["assets"]["current"], total: string) => (
        <>
            <tr><td colSpan={prior ? 4 : 3} style={{ fontWeight: 600, paddingTop: "0.75rem" }}>{title}</td></tr>
            {s.rows.map((r) => <tr key={`${r.group}${r.term}`}><td style={{ paddingLeft: "1.5rem" }}>{r.label}</td><td className="muted">{r.ref}</td>{amountCells(r.current, r.prior)}</tr>)}
            <tr><td>Total del {total}</td><td></td>{amountCells(s.total, s.priorTotal, true)}</tr>
        </>
    );

    return (
        <>
            {msg && <p role="status" style={{ color: msg.ok ? "var(--success, green)" : "var(--danger, #b00)" }}>{msg.text}</p>}
            <p><a href={`${url}?format=xlsx`}>Descargar en Excel</a></p>

            {(blocks.length > 0 || warns.length > 0) && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>Observaciones</h2>
                    {blocks.length > 0 && <p><strong>Falta completar para emitir:</strong></p>}
                    <ul>{blocks.map((i, k) => <li key={`b${k}`}>{i.message}</li>)}</ul>
                    {warns.length > 0 && <p><strong>Revisar:</strong></p>}
                    <ul>{warns.map((i, k) => <li key={`w${k}`}>{i.message}</li>)}</ul>
                </section>
            )}

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Ejercicio anterior (comparativo)</h2>
                {view.comparative.mode === "APP" && <p>Las cifras salen del ejercicio anterior registrado en la app ({view.comparative.priorFiscalYear?.name}), reexpresadas a moneda de cierre{p.comparative ? <> con el coeficiente {Number(p.comparative.coefficient).toLocaleString("es-AR", { maximumFractionDigits: 6 })}</> : null}.</p>}
                {view.comparative.mode === "FIRST" && <p>Es el primer ejercicio económico: los estados no llevan comparativo.</p>}
                {view.comparative.mode === "FIRST" && rec && (
                    <p>
                        Quedaron cargadas cifras de un ejercicio anterior ({rec.source === "PDF" ? `PDF «${rec.sourceName}»` : "carga manual"}, al {dmy(rec.priorEndDate)}): no se usan porque es el primer ejercicio.{" "}
                        {edit && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (window.confirm("¿Borrar las cifras cargadas del ejercicio anterior?")) void send("DELETE", undefined, "Cifras del ejercicio anterior borradas."); }}>Borrar</button>}
                    </p>
                )}
                {view.comparative.mode === "PDF" && (
                    <>
                        <p>El ejercicio anterior (cierre {dmy(view.comparative.priorEndDate)}) no está en la app. Subí el PDF de los estados contables presentados: la app lee la situación patrimonial y los resultados, y vos revisás y confirmás las cifras antes de usarlas. Se reexpresan con los índices FACPCE{p.comparative ? <> (coeficiente {Number(p.comparative.coefficient).toLocaleString("es-AR", { maximumFractionDigits: 6 })})</> : null}.</p>
                        {rec && (
                            <p>
                                {rec.source === "PDF" ? <>PDF «{rec.sourceName}», leído el {dmy(rec.importedAt.slice(0, 10))}</> : <>Cargado a mano el {dmy(rec.importedAt.slice(0, 10))}</>} · cifras al {dmy(rec.priorEndDate)} ·{" "}
                                <strong>{rec.status === "CONFIRMED" ? `confirmadas el ${dmy(rec.confirmedAt?.slice(0, 10))}` : "sin confirmar"}</strong>
                            </p>
                        )}
                        {edit && (
                            <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "center" }}>
                                <input ref={fileRef} type="file" accept=".pdf,application/pdf" disabled={busy} />
                                <button type="button" className="btn" disabled={busy} onClick={importPdf}>{rec ? "Leer otro PDF" : "Leer el PDF"}</button>
                                {!rec && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { addLine("ESP"); }}>Cargar a mano</button>}
                            </div>
                        )}
                        {rec?.reading && rec.reading.issues.length > 0 && (
                            <ul className="muted">{rec.reading.issues.filter((i) => i.code !== "UNREAD_LINES").map((i, k) => <li key={k}>{i.message}</li>)}</ul>
                        )}
                        {(rec || lines.length > 0) && (
                            <>
                                <table className="table" style={{ marginTop: "1rem" }}>
                                    <thead><tr><th>Estado</th><th>Rótulo</th><th>Asignación</th><th style={num}>Importe</th>{edit && <th></th>}</tr></thead>
                                    <tbody>
                                        {lines.map((l, i) => (
                                            <tr key={i} style={l.kind === "UNASSIGNED" && Number(l.amount) !== 0 ? { background: "var(--warning-bg, #fff6e0)" } : undefined}>
                                                <td>{l.statement === "ESP" ? "Situación patrimonial" : "Resultados"}</td>
                                                <td>{edit ? <input value={l.label} maxLength={200} disabled={busy} onChange={(e) => setLine(i, { ...l, label: e.target.value })} style={{ width: "100%" }} /> : l.label}</td>
                                                <td>
                                                    {edit ? (
                                                        <select value={assignOf(l)} disabled={busy} onChange={(e) => setLine(i, withAssign(l, e.target.value))}>
                                                            <option value="UNASSIGNED">— Sin asignar —</option>
                                                            <option value="IGNORED">Descartar</option>
                                                            {l.statement === "ESP"
                                                                ? <>
                                                                    <option value="EQUITY">Patrimonio neto (total)</option>
                                                                    {ESP_OPTIONS.map((o) => <option key={o.value} value={`ITEM|${o.value}`}>{o.label}</option>)}
                                                                    {["ASSET_CURRENT", "ASSET_NON_CURRENT", "ASSETS", "LIAB_CURRENT", "LIAB_NON_CURRENT", "LIABILITIES", "LIAB_EQUITY"].map((t) => <option key={t} value={`TOTAL|${t}`}>{TOTAL_LABEL[t]} (control)</option>)}
                                                                </>
                                                                : <>
                                                                    {view.erLineOptions.map((o) => <option key={o.key} value={`ITEM|${o.key}`}>{o.label}</option>)}
                                                                    {["GROSS", "PRE_TAX", "RESULT"].map((t) => <option key={t} value={`TOTAL|${t}`}>{TOTAL_LABEL[t]} (control)</option>)}
                                                                </>}
                                                        </select>
                                                    ) : assignOf(l)}
                                                </td>
                                                <td style={num}>{edit ? <input value={l.amount} disabled={busy} inputMode="decimal" onChange={(e) => setLine(i, { ...l, amount: e.target.value })} style={{ width: "9rem", textAlign: "right" }} /> : money(l.amount)}</td>
                                                {edit && <td><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => removeLine(i)} aria-label="Quitar renglón">×</button></td>}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                <p className="muted">Importes como figuran en el PDF (en la moneda de cierre del ejercicio anterior): activo y pasivo en positivo; en resultados, las pérdidas en negativo. Los totales sólo sirven para controlar la lectura.</p>
                                {rec && rec.checks.length > 0 && !dirty && <ul>{rec.checks.map((c, k) => <li key={k} style={{ color: c.level === "ERROR" ? "var(--danger, #b00)" : undefined }}>{c.message}</li>)}</ul>}
                                {edit && (
                                    <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => addLine("ESP")}>Agregar renglón patrimonial</button>
                                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => addLine("ER")}>Agregar renglón de resultados</button>
                                        <button type="button" className="btn" disabled={busy || !dirty} onClick={() => send("POST", { action: "save", lines }, "Cifras guardadas. Confirmalas para usarlas en el comparativo.")}>Guardar cambios</button>
                                        {rec && <button type="button" className="btn" disabled={busy || dirty || rec.status === "CONFIRMED" || rec.checks.some((c) => c.level === "ERROR")} onClick={() => send("POST", { action: "confirm" }, "Cifras del ejercicio anterior confirmadas.")}>Confirmar cifras</button>}
                                        {rec && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (window.confirm("¿Borrar las cifras cargadas del ejercicio anterior?")) void send("DELETE", undefined, "Cifras del ejercicio anterior borradas."); }}>Borrar</button>}
                                    </div>
                                )}
                            </>
                        )}
                    </>
                )}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Estado de situación patrimonial</h2>
                <p className="muted">Al {dmy(view.fiscalYear.endDate)}{prior ? `, comparativo con el ${dmy(p.comparative!.endDate)}` : ""}. En moneda homogénea.</p>
                <table className="table">
                    {head}
                    <tbody>
                        <tr><td colSpan={prior ? 4 : 3} style={{ fontWeight: 700 }}>ACTIVO</td></tr>
                        {section("Activo corriente", p.assets.current, "activo corriente")}
                        {section("Activo no corriente", p.assets.nonCurrent, "activo no corriente")}
                        <tr><td style={{ fontWeight: 700 }}>TOTAL DEL ACTIVO</td><td></td>{amountCells(p.assets.total, p.assets.priorTotal, true)}</tr>
                        <tr><td colSpan={prior ? 4 : 3} style={{ fontWeight: 700, paddingTop: "1rem" }}>PASIVO</td></tr>
                        {section("Pasivo corriente", p.liabilities.current, "pasivo corriente")}
                        {section("Pasivo no corriente", p.liabilities.nonCurrent, "pasivo no corriente")}
                        <tr><td style={{ fontWeight: 700 }}>TOTAL DEL PASIVO</td><td></td>{amountCells(p.liabilities.total, p.liabilities.priorTotal, true)}</tr>
                        <tr><td style={{ fontWeight: 700, paddingTop: "1rem" }}>PATRIMONIO NETO (según estado respectivo)</td><td></td>{amountCells(p.equity.current, p.equity.prior, true)}</tr>
                        <tr><td style={{ fontWeight: 700 }}>TOTAL DEL PASIVO Y PATRIMONIO NETO</td><td></td>{amountCells(p.liabilitiesAndEquity.current, p.liabilitiesAndEquity.prior, true)}</tr>
                    </tbody>
                </table>
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Estado de resultados</h2>
                <p className="muted">Por el ejercicio finalizado el {dmy(view.fiscalYear.endDate)}{prior ? `, comparativo con el ejercicio anterior` : ""}.</p>
                <table className="table">
                    {head}
                    <tbody>
                        {p.er.map((r) => <tr key={r.key}><td style={{ fontWeight: r.subtotal ? 600 : undefined, paddingLeft: r.subtotal ? undefined : "1.5rem" }}>{r.label}</td><td className="muted">{r.ref}</td>{amountCells(r.current, r.prior, r.subtotal)}</tr>)}
                    </tbody>
                </table>
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Nota 4 — Composición de los principales rubros</h2>
                {p.compositionNotes.length === 0 && <p className="muted">Sin rubros con saldo.</p>}
                {p.compositionNotes.map((n) => (
                    <div key={n.number} style={{ marginBottom: "1rem" }}>
                        <h3>{n.number}. {n.title}</h3>
                        <table className="table">
                            <tbody>
                                {n.lines.map((l, k) => <tr key={k}><td style={{ paddingLeft: "1.5rem" }}>{l.label}</td><td></td>{amountCells(l.current, l.prior)}</tr>)}
                                <tr><td>Total</td><td></td>{amountCells(n.total, n.priorTotal, true)}</tr>
                            </tbody>
                        </table>
                    </div>
                ))}
                <h2>Nota {p.rfytNote.number} — Resultados financieros y por tenencia, incluido el RECPAM</h2>
                <table className="table">
                    <tbody>
                        {p.rfytNote.lines.map((l) => <tr key={l.component}><td style={{ paddingLeft: "1.5rem" }}>{l.label}</td><td></td>{amountCells(l.current, p.rfytNote.priorBreakdown ? l.prior : null)}</tr>)}
                        <tr><td>Total</td><td></td>{amountCells(p.rfytNote.total, p.rfytNote.priorTotal, true)}</tr>
                    </tbody>
                </table>
                {prior && !p.rfytNote.priorBreakdown && <p className="muted">Del ejercicio anterior se muestra sólo el total presentado (el PDF no trae el desglose).</p>}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Controles</h2>
                <table className="table">
                    <thead><tr><th>Código</th><th>Control</th><th>Resultado</th><th style={num}>Diferencia</th></tr></thead>
                    <tbody>
                        {p.controls.map((c, k) => <tr key={k}><td>{c.code}</td><td>{c.label}</td><td style={{ color: c.ok ? undefined : "var(--danger, #b00)" }}>{c.ok ? "Cumple" : "No cumple"}</td><td style={num}>{money(c.difference)}</td></tr>)}
                    </tbody>
                </table>
                {p.comparative && Number(p.equity.priorRounding) !== 0 && <p className="muted">Redondeo de la reexpresión imputado al patrimonio neto anterior: {money(p.equity.priorRounding)}.</p>}
            </section>
        </>
    );
}
