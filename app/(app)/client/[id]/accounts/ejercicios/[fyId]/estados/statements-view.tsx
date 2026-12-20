"use client";

import { Fragment, useRef, useState, useTransition } from "react";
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
    // Entidad sin fines de lucro: estado de recursos y gastos y anexos de CENCyA 28.
    const esfl = p.model === "ESFL";
    const prior = p.comparative !== null;
    const rec = view.comparative.record;
    const edit = canEdit && view.editable;

    async function send(method: string, body: unknown, okText: string): Promise<boolean> {
        if (inFlight.current) return false;
        inFlight.current = true; setSending(true); setMsg(null);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ ok: false, text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación." }); return false; }
            if (j && j.ok === false) {
                const errs = Array.isArray(j.issues) ? (j.issues as { level: string; message: string }[]).filter((i) => i.level === "ERROR").map((i) => i.message) : [];
                setMsg({ ok: false, text: errs.join(" ") || "No se pudo leer el PDF." });
                return false;
            }
            setMsg({ ok: true, text: okText });
            setDirty(false);
            startTransition(() => router.refresh());
            return true;
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar con el servidor." });
            return false;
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

    const eq = view.equity;
    const ax = view.annexes;
    const cf = view.cashFlow;
    const rp = view.relatedParties;
    const nt = view.notes;
    const allIssues = [...p.issues, ...eq.issues, ...cf.issues, ...ax.issues, ...rp.issues, ...nt.issues];
    const blocks = allIssues.filter((i) => i.level === "BLOCK");
    const warns = allIssues.filter((i) => i.level === "WARN");
    const allControls = [...p.controls, ...eq.controls, ...cf.controls, ...ax.controls, ...rp.controls];
    const choiceLabel = Object.fromEntries(eq.choices.map((c) => [c.key, c.label]));
    const efeChoiceLabel = Object.fromEntries(cf.choices.map((c) => [c.key, c.label]));
    const efeRow = (r: View["cashFlow"]["opening"], indent = false) => (
        <tr key={r.key} style={{ fontWeight: r.subtotal ? 600 : undefined }}>
            <td style={{ paddingLeft: indent ? "1.5rem" : undefined }}>{r.label}</td><td></td>{amountCells(r.current, r.prior, r.subtotal)}
        </tr>
    );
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
            <p>
                <a href={`${url}?format=xlsx`}>Descargar en Excel</a>
                {" · "}
                {view.fiscalYear.issued
                    ? <><a href={`${url}?format=pdf`}>Descargar PDF emitido (versión {view.issuance.issues.find((i) => i.active)?.version})</a>{" · "}<a href={`${url}?format=pdf&draft=1`}>borrador con las cifras actuales</a></>
                    : <a href={`${url}?format=pdf`}>Descargar PDF para la firma (borrador)</a>}
            </p>
            <form method="get" action={url} style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                <input type="hidden" name="format" value="libro" />
                <span>Libro Inventarios y Balances (inventario detallado al cierre y transcripción de los estados){view.fiscalYear.issued ? "" : ", en borrador hasta la emisión"}:</span>
                <label>primer folio libre <input name="folio" type="number" min={1} max={99999} defaultValue={1} style={{ width: "6em" }} /></label>
                <button type="submit" className="btn">Descargar PDF</button>
            </form>
            <p style={{ fontSize: "0.85em", color: "var(--muted, #666)" }}>
                El PDF sale con la marca «BORRADOR – NO APTO PARA PRESENTACIÓN» mientras falten la Memoria aprobada y el informe del auditor con su fecha. Lo que no está cargado figura como «[INFORMACIÓN FALTANTE: …]».
            </p>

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
                <h2 style={{ marginTop: 0 }}>{esfl ? "Estado de recursos y gastos" : "Estado de resultados"}</h2>
                <p className="muted">Por el ejercicio finalizado el {dmy(view.fiscalYear.endDate)}{prior ? `, comparativo con el ejercicio anterior` : ""}.</p>
                <table className="table">
                    {head}
                    <tbody>
                        {p.er.map((r) => <tr key={r.key}><td style={{ fontWeight: r.subtotal ? 600 : undefined, paddingLeft: r.subtotal ? undefined : "1.5rem" }}>{r.label}</td><td className="muted">{r.ref}</td>{amountCells(r.current, r.prior, r.subtotal)}</tr>)}
                    </tbody>
                </table>
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>{eq.combined ? "Estado de evolución del patrimonio neto y de recursos y gastos (combinado)" : "Estado de evolución del patrimonio neto"}</h2>
                <p className="muted">Por el ejercicio finalizado el {dmy(view.fiscalYear.endDate)}. {eq.combined
                    ? "La entidad no tiene capital ni aportes: el patrimonio son los superávits (déficits) acumulados (RT 54, párr. 733)."
                    : "Capital y aportes a valor nominal; su reexpresión, en las columnas de ajuste."}</p>
                {eq.classified.length > 0 && (
                    <div style={{ marginBottom: "1rem" }}>
                        <h3>Movimientos del patrimonio a clasificar</h3>
                        <p className="muted">Mueven resultados no asignados o reservas contra cuentas que no son del patrimonio: elegí a qué renglón van.</p>
                        <table className="table">
                            <thead><tr><th>Asiento</th><th>Fecha</th><th>Concepto</th><th style={num}>Importe</th><th>Renglón</th></tr></thead>
                            <tbody>
                                {eq.classified.map((c) => (
                                    <tr key={c.entryId}>
                                        <td>N.º {c.number}</td><td>{dmy(c.date)}</td><td>{c.description}</td><td style={num}>{money(c.amount)}</td>
                                        <td>
                                            {edit ? (
                                                <select aria-label={`Renglón del asiento ${c.number}`} value={c.choice ?? ""} disabled={busy}
                                                    onChange={(e) => send("POST", { action: "classify", entryId: c.entryId, category: e.target.value || null }, "Clasificación guardada.")}>
                                                    <option value="">— Elegir —</option>
                                                    {eq.choices.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                                                </select>
                                            ) : (c.choice ? choiceLabel[c.choice] : <span style={{ color: "var(--danger, #b00)" }}>Sin clasificar</span>)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <div style={{ overflowX: "auto" }}>
                    <table className="table">
                        <thead><tr>
                            <th>Rubros</th>
                            {eq.columns.map((c) => <th key={c.key} style={num}>{c.label}</th>)}
                            {!eq.combined && <><th style={num}>Total aportes</th><th style={num}>{esfl ? "Total superávits acumulados" : "Total resultados acumulados"}</th></>}
                            <th style={num}>Total {dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>Total {dmy(p.comparative!.endDate)}</th>}
                        </tr></thead>
                        <tbody>
                            {eq.rows.map((r) => (
                                <tr key={r.key} style={{ fontWeight: r.subtotal ? 600 : undefined }}>
                                    <td style={{ paddingLeft: r.subtotal ? undefined : "1.5rem" }}>{r.label}</td>
                                    {eq.columns.map((c) => <td key={c.key} style={num}>{money(r.cells[c.key])}</td>)}
                                    {!eq.combined && <><td style={num}>{money(r.contributions)}</td><td style={num}>{money(r.accumulated)}</td></>}<td style={num}>{money(r.total)}</td>
                                    {prior && <td style={num}>{money(r.prior)}</td>}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {prior && !eq.priorBreakdown && <p className="muted">Del ejercicio anterior se muestran el resultado y los saldos al cierre presentados (el PDF no trae el desglose).</p>}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Estado de flujo de efectivo</h2>
                <p className="muted">Por el ejercicio finalizado el {dmy(view.fiscalYear.endDate)}. Método directo{cf.synthetic ? "; presentación sintética de las actividades operativas (entidad pequeña)" : ""}. Efectivo: caja, bancos y equivalentes.</p>
                {cf.classified.length > 0 && (
                    <div style={{ marginBottom: "1rem" }}>
                        <h3>Movimientos de efectivo a clasificar</h3>
                        <p className="muted">Mueven efectivo contra cuentas sin clasificación de flujo: elegí a qué actividad corresponden.</p>
                        <table className="table">
                            <thead><tr><th>Asiento</th><th>Fecha</th><th>Concepto</th><th style={num}>Efectivo</th><th>Concepto del EFE</th></tr></thead>
                            <tbody>
                                {cf.classified.map((c) => (
                                    <tr key={c.entryId}>
                                        <td>N.º {c.number}</td><td>{dmy(c.date)}</td><td>{c.description}</td><td style={num}>{money(c.amount)}</td>
                                        <td>
                                            {edit ? (
                                                <select aria-label={`Concepto del EFE del asiento ${c.number}`} value={c.choice ?? ""} disabled={busy}
                                                    onChange={(e) => send("POST", { action: "classify", purpose: "EFE", entryId: c.entryId, category: e.target.value || null }, "Clasificación guardada.")}>
                                                    <option value="">— Elegir —</option>
                                                    {cf.choices.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                                                </select>
                                            ) : (c.choice ? efeChoiceLabel[c.choice] : <span style={{ color: "var(--danger, #b00)" }}>Sin clasificar</span>)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <table className="table">
                    {head}
                    <tbody>
                        <tr><td colSpan={prior ? 4 : 3} style={{ fontWeight: 700 }}>VARIACIÓN DEL EFECTIVO</td></tr>
                        {efeRow(cf.opening, true)}
                        {efeRow(cf.change, true)}
                        {efeRow(cf.closing, true)}
                        <tr><td colSpan={prior ? 4 : 3} style={{ fontWeight: 700, paddingTop: "1rem" }}>CAUSAS DE LA VARIACIÓN DEL EFECTIVO</td></tr>
                        {cf.sections.map((s) => (
                            <Fragment key={s.activity}>
                                {s.rows.length > 0 && <tr><td colSpan={prior ? 4 : 3} style={{ fontStyle: "italic" }}>{s.label}</td></tr>}
                                {s.rows.map((r) => efeRow(r, true))}
                                {efeRow(s.total)}
                            </Fragment>
                        ))}
                        {efeRow({ ...cf.change, key: "CHANGE", label: "Aumento (disminución) neta del efectivo" })}
                    </tbody>
                </table>
                {prior && !cf.priorBreakdown && <p className="muted">Del ejercicio anterior se muestra el efectivo al cierre presentado (el PDF no trae el desglose).</p>}
            </section>

            {ax.fixedAssets.map((a) => (
                <section className="card" key={a.annex}>
                    <h2 style={{ marginTop: 0 }}>{a.title}</h2>
                    <div style={{ overflowX: "auto" }}>
                        <table className="table">
                            <thead>
                                <tr><th></th><th colSpan={4} style={{ textAlign: "center" }}>Valores de origen</th><th colSpan={4} style={{ textAlign: "center" }}>Amortizaciones</th><th colSpan={2} style={{ textAlign: "center" }}>Neto resultante</th></tr>
                                <tr><th>Rubro</th><th style={num}>Al inicio</th><th style={num}>Altas</th><th style={num}>Bajas</th><th style={num}>Al cierre</th><th style={num}>Acum. al inicio</th><th style={num}>Bajas</th><th style={num}>Del ejercicio</th><th style={num}>Acum. al cierre</th><th style={num}>{dmy(view.fiscalYear.endDate)}</th><th style={num}>Al inicio</th></tr>
                            </thead>
                            <tbody>
                                {[...a.rows.map((r) => ({ k: r.category, f: r.figures, strong: false })), { k: "Totales", f: a.total, strong: true }].map((r) => (
                                    <tr key={r.k} style={{ fontWeight: r.strong ? 600 : undefined }}>
                                        <td>{r.k}</td>
                                        {(["costStart", "additions", "disposals", "costEnd", "accumStart", "accumDisposals", "depreciation", "accumEnd", "netEnd", "netStart"] as const).map((key) => <td key={key} style={num}>{money(r.f[key])}</td>)}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            ))}

            <section className="card">
                <h2 style={{ marginTop: 0 }}>{esfl ? "Anexo VII — Gastos por productos consumidos o vendidos o servicios prestados" : "Anexo III — Costo de los bienes vendidos y servicios prestados"}</h2>
                <table className="table">
                    <thead><tr><th></th><th style={num}>{dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>{dmy(p.comparative!.endDate)}</th>}</tr></thead>
                    <tbody>
                        {ax.annex3.rows.map((r) => <tr key={r.key} style={{ fontWeight: r.subtotal ? 600 : undefined }}><td style={{ paddingLeft: r.subtotal ? undefined : "1.5rem" }}>{r.label}</td><td style={num}>{money(r.current)}</td>{prior && <td style={num}>{money(r.prior)}</td>}</tr>)}
                    </tbody>
                </table>
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>{esfl ? "Anexo VIII — Gastos" : "Anexo IV — Gastos por naturaleza y función (art. 64 inc. b, Ley 19.550)"}</h2>
                {ax.annex4.rows.length === 0 ? <p className="muted">{esfl ? "Sin gastos ordinarios, de administración ni otros gastos operativos." : "Sin gastos de costo, comercialización o administración."}</p> : (
                    <table className="table">
                        <thead><tr><th>Concepto</th>{ax.annex4.columns.map((c) => <th key={c.key} style={num}>{c.label}</th>)}<th style={num}>Total {dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>Total {dmy(p.comparative!.endDate)}</th>}</tr></thead>
                        <tbody>
                            {ax.annex4.rows.map((r) => <tr key={r.nature}><td>{r.label}</td>{ax.annex4.columns.map((c) => <td key={c.key} style={num}>{money(r.cells[c.key])}</td>)}<td style={num}>{money(r.total)}</td>{prior && <td style={num}>{money(r.prior)}</td>}</tr>)}
                            <tr style={{ fontWeight: 600 }}><td>Totales</td>{ax.annex4.columns.map((c) => <td key={c.key} style={num}>{money(ax.annex4.totals[c.key])}</td>)}<td style={num}>{money(ax.annex4.total)}</td>{prior && <td style={num}>{money(ax.annex4.priorTotal)}</td>}</tr>
                        </tbody>
                    </table>
                )}
            </section>

            {ax.annex9 && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>{ax.annex9.title}</h2>
                    {ax.annex9.rows.length === 0 ? <p className="muted">Sin recursos en el ejercicio.</p> : (
                        <table className="table">
                            <thead><tr><th>Concepto</th>{ax.annex9.columns.map((c) => <th key={c.key} style={num}>{c.label}</th>)}<th style={num}>Total {dmy(view.fiscalYear.endDate)}</th></tr></thead>
                            <tbody>
                                {ax.annex9.rows.map((r) => <tr key={r.accountId}><td>{r.label}</td>{ax.annex9!.columns.map((c) => <td key={c.key} style={num}>{money(r.cells[c.key])}</td>)}<td style={num}>{money(r.total)}</td></tr>)}
                                <tr style={{ fontWeight: 600 }}><td>Totales</td>{ax.annex9.columns.map((c) => <td key={c.key} style={num}>{money(ax.annex9!.totals[c.key])}</td>)}<td style={num}>{money(ax.annex9.total)}</td></tr>
                                {prior && ax.annex9.priorTotals && <tr className="muted"><td>Totales {dmy(p.comparative!.endDate)}</td>{ax.annex9.columns.map((c) => <td key={c.key} style={num}>{money(ax.annex9!.priorTotals![c.key])}</td>)}<td style={num}>{money(ax.annex9.priorTotal)}</td></tr>}
                            </tbody>
                        </table>
                    )}
                </section>
            )}

            {rp.persons.length > 0 && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>{esfl ? "Partes relacionadas" : "Anexo V — Partes relacionadas"}</h2>
                    <table className="table">
                        <thead><tr><th>Saldos al cierre</th><th>Rubro</th><th style={num}>{dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>{dmy(p.comparative!.endDate)}</th>}</tr></thead>
                        <tbody>
                            {rp.persons.map((person) => (
                                <Fragment key={person.partnerId}>
                                    <tr style={{ fontWeight: 600 }}><td colSpan={prior ? 4 : 3}>{person.fullName} — CUIT {person.cuit}</td></tr>
                                    {person.accounts.map((a) => (
                                        <tr key={a.accountId}><td style={{ paddingLeft: "1.5rem" }}>{a.side === "RECEIVABLE" ? "Crédito" : "Deuda"}: {a.name}</td><td>{a.groupLabel}</td><td style={num}>{money(a.current)}</td>{prior && <td style={num}>{money(a.prior)}</td>}</tr>
                                    ))}
                                </Fragment>
                            ))}
                            <tr style={{ fontWeight: 600 }}><td colSpan={2}>Total créditos con partes relacionadas</td><td style={num}>{money(rp.totals.receivables)}</td>{prior && <td style={num}>{money(rp.totals.priorReceivables)}</td>}</tr>
                            <tr style={{ fontWeight: 600 }}><td colSpan={2}>Total deudas con partes relacionadas</td><td style={num}>{money(rp.totals.payables)}</td>{prior && <td style={num}>{money(rp.totals.priorPayables)}</td>}</tr>
                        </tbody>
                    </table>
                    {rp.persons.some((x) => x.transactions.length > 0) && (
                        <table className="table">
                            <thead><tr><th>Transacciones del ejercicio (en moneda de cierre)</th><th style={num}>{dmy(view.fiscalYear.endDate)}</th></tr></thead>
                            <tbody>
                                {rp.persons.filter((x) => x.transactions.length > 0).map((person) => (
                                    <Fragment key={person.partnerId}>
                                        <tr style={{ fontWeight: 600 }}><td colSpan={2}>{person.fullName}</td></tr>
                                        {person.transactions.map((t) => <tr key={t.kind}><td style={{ paddingLeft: "1.5rem" }}>{t.label}</td><td style={num}>{money(t.amount)}</td></tr>)}
                                    </Fragment>
                                ))}
                            </tbody>
                        </table>
                    )}
                </section>
            )}

            {ax.annex6.items.length > 0 && (
                <section className="card">
                    <h2 style={{ marginTop: 0 }}>{esfl ? "Inversiones" : "Anexo VI — Inversiones"}</h2>
                    <table className="table">
                        <thead><tr><th>Características</th><th>Moneda</th><th style={num}>Cantidad</th><th style={num}>Cotización</th><th style={num}>Valor contable</th></tr></thead>
                        <tbody>
                            {ax.annex6.items.map((i, k) => <tr key={k}><td>{i.kindLabel} — {i.description}</td><td>{i.currency}</td><td style={num}>{i.quantity}</td><td style={num}>{i.unitPrice}</td><td style={num}>{money(i.value)}</td></tr>)}
                            <tr style={{ fontWeight: 600 }}><td colSpan={4}>Total</td><td style={num}>{money(ax.annex6.total)}</td></tr>
                        </tbody>
                    </table>
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th style={num}>Costo reexpresado</th><th style={num}>Valor contable {dmy(view.fiscalYear.endDate)}</th>{prior && <th style={num}>Valor contable {dmy(p.comparative!.endDate)}</th>}</tr></thead>
                        <tbody>
                            {ax.annex6.accounts.map((a) => <tr key={a.accountId}><td>{a.label}</td><td style={num}>{a.restatedCost === null ? "—" : money(a.restatedCost)}</td><td style={num}>{money(a.value)}</td>{prior && <td></td>}</tr>)}
                            {prior && <tr style={{ fontWeight: 600 }}><td>Total</td><td></td><td style={num}>{money(ax.annex6.total)}</td><td style={num}>{money(ax.annex6.priorTotal)}</td></tr>}
                        </tbody>
                    </table>
                </section>
            )}

            <MemoriaSection memo={view.memoria} endDate={view.fiscalYear.endDate} edit={edit} busy={busy} send={(body, okText) => send("POST", body, okText)} />

            <AuditReportSection report={view.auditReport} edit={edit} busy={busy} send={(body, okText) => send("POST", body, okText)} />

            <IssuanceSection iss={view.issuance} url={url} edit={edit} canEdit={canEdit} busy={busy} send={(body, okText) => send("POST", body, okText)} />

            <NotesSection notes={nt} edit={edit} busy={busy} save={(noteKey, body, okText) => send("POST", { action: "note", noteKey, body }, okText)} />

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
                        {allControls.map((c, k) => <tr key={k}><td>{c.code}</td><td>{c.label}</td><td style={{ color: c.ok ? undefined : "var(--danger, #b00)" }}>{c.ok ? "Cumple" : "No cumple"}</td><td style={num}>{money(c.difference)}</td></tr>)}
                    </tbody>
                </table>
                {p.comparative && Number(p.equity.priorRounding) !== 0 && <p className="muted">Redondeo de la reexpresión imputado al patrimonio neto anterior: {money(p.equity.priorRounding)}.</p>}
            </section>
        </>
    );
}

type NotesData = View["notes"];
/** Texto con los faltantes resaltados. */
function NoteBody({ text }: { text: string }) {
    const parts = text.split(/(\[INFORMACIÓN FALTANTE:[^\]]*\])/g);
    return <p style={{ whiteSpace: "pre-line", marginTop: 0 }}>{parts.map((t, k) => (t.startsWith("[INFORMACIÓN FALTANTE") ? <mark key={k}>{t}</mark> : <Fragment key={k}>{t}</Fragment>))}</p>;
}

function NotesSection({ notes, edit, busy, save }: { notes: NotesData; edit: boolean; busy: boolean; save: (noteKey: string, body: string | null, okText: string) => Promise<boolean> }) {
    const [open, setOpen] = useState<string | null>(null);
    const [draft, setDraft] = useState("");
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Notas a los estados contables</h2>
            <p className="muted">
                Modelo {notes.model.code} «{notes.model.name}» v{notes.model.version} ({notes.model.status.toLowerCase()}), con las cifras del ejercicio.
                Lo resaltado es información que la app no tiene: completala ajustando el texto de la nota.
            </p>
            {notes.notes.map((n) => (
                <div key={n.key} style={{ borderTop: "1px solid var(--border, #ddd)", paddingTop: "0.75rem", marginTop: "0.75rem" }}>
                    <h3 style={{ margin: "0 0 0.5rem" }}>
                        Nota {n.number} — {n.title}
                        {n.edited && <span className="muted" style={{ fontWeight: 400 }}> · texto ajustado</span>}
                        {n.outdated && <span style={{ fontWeight: 400, color: "var(--danger, #b00)" }}> · ajustado sobre otra versión del modelo</span>}
                    </h3>
                    {n.table ? <p className="muted">Detalle calculado a continuación.</p> : open === n.key ? (
                        <div>
                            <textarea className="input" rows={Math.min(24, Math.max(6, draft.split("\n").length + 2))} value={draft} maxLength={20000}
                                onChange={(e) => setDraft(e.target.value)} style={{ width: "100%" }} aria-label={`Texto de la nota ${n.number}`} />
                            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.5rem" }}>
                                <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await save(n.key, draft, `Nota ${n.number} guardada.`)) setOpen(null); }}>Guardar</button>
                                {n.edited && <button type="button" className="btn btn-secondary" disabled={busy} onClick={async () => { if (await save(n.key, null, `Nota ${n.number}: se volvió al modelo.`)) setOpen(null); }}>Restaurar modelo</button>}
                                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(null)}>Cancelar</button>
                            </div>
                            {n.edited && n.model && <details style={{ marginTop: "0.5rem" }}><summary>Texto del modelo con las cifras actuales</summary><NoteBody text={n.model} /></details>}
                        </div>
                    ) : (
                        <>
                            <NoteBody text={n.body ?? ""} />
                            {n.missing.length > 0 && <p className="muted" style={{ marginTop: 0 }}>Falta: {n.missing.join("; ")}.</p>}
                            {edit && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setDraft(n.body ?? ""); setOpen(n.key); }}>Ajustar texto</button>}
                        </>
                    )}
                </div>
            ))}
        </section>
    );
}

// ——— Memoria (E5b) ———
type MemoriaData = View["memoria"];
type MemoriaKey = "activityContext" | "situationComments" | "debtRegularization" | "outlook" | "lgsPosition" | "resultProposal" | "feesProposal" | "closingText";
/** Rótulos (copia de lib/eecc/memoria.ts: el componente de cliente sólo importa tipos). */
const MEMORIA_FIELDS: { key: MemoriaKey; label: string; max: number }[] = [
    { key: "activityContext", label: "1. Contexto de la actividad (mercado, estacionalidad, personal, cambios)", max: 4000 },
    { key: "situationComments", label: "2. Comentarios adicionales sobre la situación patrimonial y los resultados", max: 4000 },
    { key: "debtRegularization", label: "3. Estado de regularización de deudas vencidas", max: 2000 },
    { key: "outlook", label: "4. Medidas y plan para el próximo ejercicio (perspectivas) — obligatorio", max: 4000 },
    { key: "lgsPosition", label: "4. Posición frente a los arts. 94 inc. 5 y 206 de la Ley 19.550", max: 2000 },
    { key: "resultProposal", label: "5. Destino del resultado propuesto por la administración", max: 2000 },
    { key: "feesProposal", label: "5. Honorarios y retribución de la administración", max: 1000 },
    { key: "closingText", label: "Cierre (agradecimientos u otras consideraciones)", max: 1000 },
];
const STATUS_LABEL = { DRAFT: "Borrador", APPROVED: "Aprobada por la administración", OUTDATED: "Aprobación sin efecto: el texto o las cifras cambiaron" } as const;

function MemoriaBlocks({ blocks }: { blocks: MemoriaData["blocks"] }) {
    return (
        <div>
            {blocks.map((b, k) => {
                if (b.kind === "heading") return <h3 key={k} style={{ margin: "1rem 0 0.5rem" }}>{b.text}</h3>;
                if (b.kind === "paragraph") return <div key={k} style={b.bold ? { fontWeight: 600 } : undefined}><NoteBody text={b.text} /></div>;
                if (b.kind === "spacer") return <div key={k} style={{ height: "0.5rem" }} />;
                if (b.kind === "table") return (
                    <table key={k} className="table" style={{ marginBottom: "0.75rem" }}>
                        <thead><tr>{b.columns.map((c, j) => <th key={j} style={c.align === "right" ? num : undefined}>{c.header}</th>)}</tr></thead>
                        <tbody>{b.rows.map((r, j) => <tr key={j} style={r.bold ? { fontWeight: 600 } : undefined}>{r.cells.map((c, m) => <td key={m} style={b.columns[m]?.align === "right" ? num : undefined}>{c}</td>)}</tr>)}</tbody>
                    </table>
                );
                return null;
            })}
        </div>
    );
}

function MemoriaSection({ memo, endDate, edit, busy, send }: { memo: MemoriaData; endDate: string; edit: boolean; busy: boolean; send: (body: unknown, okText: string) => Promise<boolean> }) {
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<Record<string, string>>({});
    const [place, setPlace] = useState("");
    const [lgs, setLgs] = useState<"" | "yes" | "no">("");
    const [approvedOn, setApprovedOn] = useState("");
    const start = () => {
        setDraft(Object.fromEntries(MEMORIA_FIELDS.map((f) => [f.key, memo.texts[f.key] ?? ""])));
        setPlace(memo.texts.place ?? "");
        setLgs(memo.texts.lgsNoteInEecc === null ? "" : memo.texts.lgsNoteInEecc ? "yes" : "no");
        setOpen(true);
    };
    const save = async () => {
        const texts: Record<string, unknown> = { ...draft, place, lgsNoteInEecc: lgs === "" ? null : lgs === "yes" };
        if (await send({ action: "memoria", texts }, "Memoria guardada.")) setOpen(false);
    };
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Memoria del órgano de administración</h2>
            <p className="muted">
                Borrador armado por el sistema (modelo {memo.model.code} v{memo.model.version}). La administración completa lo suyo y la aprueba con la fecha real;
                si después cambian las cifras o los textos, la aprobación deja de valer. Estado: <strong>{STATUS_LABEL[memo.status]}</strong>
                {memo.approvedOn && <> el {dmy(memo.approvedOn)}</>}.
            </p>
            {memo.alert.active && (
                <p role="alert" style={{ color: "var(--danger, #b00)" }}>
                    {memo.alert.message} El contador tiene que registrar si los estados contables llevan una nota al respecto, y la administración su posición en la Memoria.
                </p>
            )}
            {memo.reviewNotice && <p role="note" style={{ color: "var(--warning, #8a5a00)" }}>{memo.reviewNotice}</p>}
            {memo.missing.length > 0 && <p className="muted">Falta para aprobar: {memo.missing.join("; ")}.</p>}
            {open ? (
                <div style={{ display: "grid", gap: "0.75rem" }}>
                    {MEMORIA_FIELDS.map((f) => (
                        <label key={f.key} style={{ display: "grid", gap: "0.25rem" }}>
                            <span>{f.label}</span>
                            <textarea className="input" rows={4} maxLength={f.max} value={draft[f.key] ?? ""} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
                        </label>
                    ))}
                    <label style={{ display: "grid", gap: "0.25rem" }}>
                        <span>Lugar (por ejemplo, ciudad y provincia)</span>
                        <input className="input" maxLength={150} value={place} onChange={(e) => setPlace(e.target.value)} />
                    </label>
                    {memo.alert.active && (
                        <label style={{ display: "grid", gap: "0.25rem" }}>
                            <span>Decisión del contador: ¿los estados contables incluyen una nota sobre los arts. 94/206?</span>
                            <select className="input" value={lgs} onChange={(e) => setLgs(e.target.value as "" | "yes" | "no")}>
                                <option value="">Sin decidir</option>
                                <option value="yes">Sí, con nota</option>
                                <option value="no">No</option>
                            </select>
                        </label>
                    )}
                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Guardar</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
                    </div>
                </div>
            ) : (
                <>
                    <MemoriaBlocks blocks={memo.blocks} />
                    {edit && (
                        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginTop: "0.75rem" }}>
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={start}>Completar textos de la administración</button>
                            {memo.status !== "APPROVED" ? (
                                <>
                                    <label>Fecha de aprobación por la administración{" "}
                                        <input className="input" type="date" min={endDate} value={approvedOn} onChange={(e) => setApprovedOn(e.target.value)} />
                                    </label>
                                    <button type="button" className="btn btn-primary" disabled={busy || !approvedOn || memo.missing.length > 0}
                                        onClick={() => send({ action: "memoria_approve", approvedOn }, "Aprobación de la Memoria registrada.")}>Registrar aprobación</button>
                                </>
                            ) : (
                                <button type="button" className="btn btn-secondary" disabled={busy}
                                    onClick={() => send({ action: "memoria_unapprove" }, "Aprobación de la Memoria dejada sin efecto.")}>Dejar sin efecto la aprobación</button>
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}


// ——— Informe del auditor (E5c) ———
type AuditData = View["auditReport"];
type AuditText = "opinionText" | "basisText" | "emphasisText" | "otherMattersText" | "otherInfoText" | "booksText" | "amlNormText" | "otherLegalText";
/** Copia de lib/eecc/audit-report.ts (el componente de cliente sólo importa tipos). */
const OPINION_OPTIONS = [
    { value: "FAVORABLE", label: "Favorable (no modificada)" }, { value: "QUALIFIED", label: "Con salvedades" },
    { value: "ADVERSE", label: "Adversa" }, { value: "DISCLAIMER", label: "Abstención de opinión" },
] as const;
const AUDIT_STATUS = { DRAFT: "Sin fecha", ISSUED: "Fechado por el auditor", OUTDATED: "Fecha sin efecto: cambió el texto, la Memoria o un asiento" } as const;
const triState = (v: boolean | null) => (v === null ? "" : v ? "yes" : "no");
const fromTri = (v: string) => (v === "" ? null : v === "yes");

function AuditReportSection({ report, edit, busy, send }: { report: AuditData; edit: boolean; busy: boolean; send: (body: unknown, okText: string) => Promise<boolean> }) {
    const d = report.decisions;
    const [open, setOpen] = useState(false);
    const [f, setF] = useState<Record<string, string>>({});
    const [sipa, setSipa] = useState<string[]>([]);
    const [reportDate, setReportDate] = useState("");
    const start = () => {
        setF({
            opinion: d.opinion ?? "", goingConcern: triState(d.goingConcern), booksTranscribed: triState(d.booksTranscribed),
            opinionText: d.opinionText ?? "", basisText: d.basisText ?? "", emphasisText: d.emphasisText ?? "", otherMattersText: d.otherMattersText ?? "",
            otherInfoText: d.otherInfoText ?? "", booksText: d.booksText ?? "", amlNormText: d.amlNormText ?? "", otherLegalText: d.otherLegalText ?? "",
            sipaExigible: d.sipaExigible ?? "", place: d.place ?? "",
        });
        setSipa(d.sipaAccountIds);
        setOpen(true);
    };
    const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
    const save = async () => {
        const decisions: Record<string, unknown> = {
            opinion: f.opinion || null, goingConcern: fromTri(f.goingConcern), booksTranscribed: fromTri(f.booksTranscribed),
            sipaAccountIds: sipa, sipaExigible: f.sipaExigible.trim() || null, place: f.place,
        };
        for (const k of ["opinionText", "basisText", "emphasisText", "otherMattersText", "otherInfoText", "booksText", "amlNormText", "otherLegalText"] as AuditText[]) decisions[k] = f[k];
        if (await send({ action: "audit_report", decisions }, "Informe guardado.")) setOpen(false);
    };
    const area = (k: AuditText, label: string, max: number, rows = 3) => (
        <label style={{ display: "grid", gap: "0.25rem" }}><span>{label}</span><textarea className="input" rows={rows} maxLength={max} value={f[k] ?? ""} onChange={set(k)} /></label>
    );
    const modified = f.opinion && f.opinion !== "FAVORABLE";
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Informe del auditor independiente</h2>
            <p className="muted">
                El tipo de opinión, los párrafos adicionales y la fecha los decide el auditor; el sistema arma el resto (modelo {report.model.code} v{report.model.version}).
                La fecha no puede ser anterior al cierre, a la aprobación de la Memoria ni al último asiento modificado del ejercicio, y se copia en todas las leyendas de firma.
                Estado: <strong>{AUDIT_STATUS[report.status]}</strong>{report.reportDate && <> el {dmy(report.reportDate)}</>}.
            </p>
            {report.warnings.map((w) => <p key={w} role="status" style={{ color: "var(--danger, #b00)" }}>{w}</p>)}
            {report.missing.length > 0 && <p className="muted">Falta para fechar: {report.missing.join("; ")}.</p>}
            <p className="muted">
                Pasivo SIPA al cierre: {money(report.sipa.total)} (exigible {money(report.sipa.exigible)}, no exigible {money(report.sipa.notDue)}).
                Lo no exigible propuesto es lo devengado en el mes de cierre.
            </p>
            {open ? (
                <div style={{ display: "grid", gap: "0.75rem" }}>
                    <label style={{ display: "grid", gap: "0.25rem" }}>
                        <span>Tipo de opinión</span>
                        <select className="input" value={f.opinion} onChange={set("opinion")}>
                            <option value="">Sin decidir</option>
                            {OPINION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                    </label>
                    {modified && area("opinionText", "Párrafo de opinión (lo redacta el auditor)", 4000, 5)}
                    {modified && area("basisText", "Fundamento de la opinión modificada (lo redacta el auditor)", 4000, 5)}
                    {report.goingConcern.uncertainty && (
                        <label style={{ display: "grid", gap: "0.25rem" }}>
                            <span>La nota de empresa en funcionamiento está activa: ¿incluir el párrafo de incertidumbre significativa?</span>
                            <select className="input" value={f.goingConcern} onChange={set("goingConcern")}>
                                <option value="">Sin decidir</option><option value="yes">Sí, incluirlo</option><option value="no">No incluirlo</option>
                            </select>
                        </label>
                    )}
                    {area("emphasisText", "Párrafo de énfasis (opcional; empieza con «Sin modificar mi opinión…»)", 4000)}
                    {area("otherMattersText", "Otras cuestiones (opcional)", 4000)}
                    {area("otherInfoText", "Otra información: incongruencia detectada en la Memoria (vacío = «No tengo nada que informar al respecto»)", 2000)}
                    <label style={{ display: "grid", gap: "0.25rem" }}>
                        <span>a) ¿Los estados contables están transcriptos en el libro Inventarios y Balances?</span>
                        <select className="input" value={f.booksTranscribed} onChange={set("booksTranscribed")}>
                            <option value="">Sin confirmar</option><option value="yes">Sí</option><option value="no">No (describir la situación)</option>
                        </select>
                    </label>
                    {f.booksTranscribed === "no" && area("booksText", "Situación de los libros y registros", 1000)}
                    <fieldset style={{ display: "grid", gap: "0.25rem" }}>
                        <legend>b) Cuentas que integran el pasivo SIPA (Deudas laborales y previsionales)</legend>
                        {report.candidates.length === 0 && <span className="muted">No hay cuentas imputables en «Deudas laborales y previsionales».</span>}
                        {report.candidates.map((c) => (
                            <label key={c.id} style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                                <input type="checkbox" checked={sipa.includes(c.id)} onChange={(e) => setSipa(e.target.checked ? [...sipa, c.id] : sipa.filter((x) => x !== c.id))} />
                                <span>{c.code} {c.name} — saldo {money(String(-Number(c.balance)))}; devengado en el mes de cierre {money(c.closeMonthCredits)}</span>
                            </label>
                        ))}
                    </fieldset>
                    <label style={{ display: "grid", gap: "0.25rem" }}>
                        <span>Exigible SIPA corregido por el auditor (vacío = propuesto {money(report.sipa.proposedExigible)})</span>
                        <input className="input" inputMode="decimal" placeholder="0.00" value={f.sipaExigible} onChange={set("sipaExigible")} />
                    </label>
                    {area("amlNormText", "c) Norma profesional vigente de prevención del lavado de activos (cita del auditor)", 500, 2)}
                    {area("otherLegalText", "d) Otros requerimientos de la jurisdicción (opcional)", 2000)}
                    <label style={{ display: "grid", gap: "0.25rem" }}>
                        <span>Lugar</span><input className="input" maxLength={150} value={f.place} onChange={set("place")} />
                    </label>
                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}>Guardar</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
                    </div>
                </div>
            ) : (
                <>
                    <MemoriaBlocks blocks={report.blocks} />
                    {edit && (
                        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginTop: "0.75rem" }}>
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={start}>Completar decisiones del auditor</button>
                            {report.status !== "ISSUED" ? (
                                <>
                                    <label>Fecha del informe{" "}
                                        <input className="input" type="date" min={report.minDate ?? undefined} value={reportDate} onChange={(e) => setReportDate(e.target.value)} />
                                    </label>
                                    <button type="button" className="btn btn-primary" disabled={busy || !reportDate || report.missing.length > 0}
                                        onClick={() => send({ action: "audit_report_date", reportDate }, "Fecha del informe registrada.")}>Registrar fecha</button>
                                </>
                            ) : (
                                <button type="button" className="btn btn-secondary" disabled={busy}
                                    onClick={() => send({ action: "audit_report_revoke" }, "Fecha del informe dejada sin efecto.")}>Dejar sin efecto la fecha</button>
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

type IssuanceData = View["issuance"];
const DOC_LABEL = { DRAFT: "BORRADOR", REVIEWED: "REVISADO", APPROVED: "APROBADO", ISSUED: "EMITIDO" } as const;
const PC_LABEL = { DONE: "Cumplido", NOT_DONE: "No cumplido", NA: "No aplica" } as const;
const dmyTime = (iso: string) => new Date(iso).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short" });

function Blockers({ title, items }: { title: string; items: string[] }) {
    if (!items.length) return null;
    return (
        <div style={{ marginTop: "0.5rem" }}>
            <strong>{title}</strong>
            <ul style={{ margin: "0.25rem 0 0 1.1rem" }}>{items.slice(0, 12).map((t, k) => <li key={k}>{t}</li>)}{items.length > 12 && <li>… y {items.length - 12} más</li>}</ul>
        </div>
    );
}

/** E5d: checklist de pre-cierre (§6), estados del documento (§12) y emisión versionada. */
function IssuanceSection({ iss, url, edit, canEdit, busy, send }: { iss: IssuanceData; url: string; edit: boolean; canEdit: boolean; busy: boolean; send: (body: unknown, okText: string) => Promise<boolean> }) {
    const [row, setRow] = useState<{ code: string; state: string; justification: string } | null>(null);
    const [reason, setReason] = useState("");
    const active = iss.issues.find((i) => i.active) ?? null;
    const steps = (["DRAFT", "REVIEWED", "APPROVED", "ISSUED"] as const);
    const reached = steps.indexOf(iss.status);
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Pre-cierre y emisión</h2>
            <p style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                {steps.map((st, k) => (
                    <Fragment key={st}>
                        {k > 0 && <span className="muted">→</span>}
                        <span style={{ fontWeight: k === reached ? 700 : 400, opacity: k <= reached ? 1 : 0.5 }}>{DOC_LABEL[st]}</span>
                    </Fragment>
                ))}
            </p>
            {iss.reviewOutdated && <p className="hint">La revisión del Contador quedó sin efecto: las cifras o las notas cambiaron después de revisar.</p>}
            {iss.issuedOutdated && <p className="hint">Las cifras actuales difieren de las emitidas. Para corregir, anulá la emisión con el motivo y emití una nueva versión.</p>}

            <h3>Checklist de pre-cierre</h3>
            <p className="muted">Cada ítem queda Cumplido, No cumplido o No aplica (con justificación). Los marcados «automático» los propone el sistema con lo que ya está cargado; lo que marques vos manda.</p>
            <table className="table">
                <thead><tr><th>#</th><th>Control</th><th>Estado</th><th>Justificación / origen</th>{edit && <th></th>}</tr></thead>
                <tbody>
                    {iss.preClose.rows.map((r) => (
                        <tr key={r.code}>
                            <td>{r.code}</td>
                            <td>{r.label}{r.when ? <span className="muted"> ({r.when})</span> : null}</td>
                            <td style={{ whiteSpace: "nowrap", fontWeight: r.pending ? 600 : 400 }}>{r.state ? PC_LABEL[r.state] : "Pendiente"}{r.source === "AUTO" ? " · automático" : ""}</td>
                            <td>{r.justification ?? (r.source === "AUTO" ? r.proposal?.reason : r.proposal ? <span className="muted">Propuesta: {PC_LABEL[r.proposal.state]} — {r.proposal.reason}</span> : "")}</td>
                            {edit && <td><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRow({ code: r.code, state: r.source === "MANUAL" && r.state ? r.state : "DONE", justification: r.source === "MANUAL" ? r.justification ?? "" : "" })}>Marcar</button></td>}
                        </tr>
                    ))}
                </tbody>
            </table>
            {row && (
                <div style={{ display: "grid", gap: "0.5rem", maxWidth: "40rem" }}>
                    <strong>{row.code} — {iss.preClose.rows.find((r) => r.code === row.code)?.label}</strong>
                    <select className="input" value={row.state} onChange={(e) => setRow({ ...row, state: e.target.value })}>
                        <option value="DONE">Cumplido</option><option value="NOT_DONE">No cumplido</option><option value="NA">No aplica</option>
                    </select>
                    <textarea className="input" rows={2} maxLength={1000} placeholder={row.state === "NA" ? "Justificación del Contador (obligatoria)" : "Observación (opcional)"} value={row.justification} onChange={(e) => setRow({ ...row, justification: e.target.value })} />
                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { if (await send({ action: "pre_close", code: row.code, state: row.state, justification: row.justification }, `${row.code} guardado.`)) setRow(null); }}>Guardar</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={async () => { if (await send({ action: "pre_close", code: row.code, state: null }, `${row.code}: vuelve a la propuesta del sistema.`)) setRow(null); }}>Quitar marca</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setRow(null)}>Cancelar</button>
                    </div>
                </div>
            )}

            <h3>Revisión del Contador</h3>
            {iss.review?.current && !iss.reviewOutdated
                ? <p>Revisado el {dmyTime(iss.review.reviewedAt)}.</p>
                : <Blockers title="Para marcar REVISADO falta:" items={iss.blockers.review} />}
            {edit && (
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-primary" disabled={busy || !iss.canReview} onClick={() => send({ action: "review" }, "EECC marcados como REVISADOS.")}>Marcar revisado</button>
                    {iss.review && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => send({ action: "unreview" }, "Revisión quitada.")}>Quitar revisión</button>}
                </div>
            )}
            {iss.status !== "ISSUED" && <Blockers title="Para el estado APROBADO falta:" items={iss.blockers.approve} />}

            <h3>Emisión</h3>
            {active ? (
                <p>Emitidos el {dmyTime(active.issuedAt)} (versión {active.version}). Las fechas del ejercicio no admiten asientos nuevos ni cambios.
                    {" "}<a href={`${url}?format=pdf&version=${active.version}`}>Descargar PDF emitido</a>
                    <br /><span className="muted">Huella SHA-256 del PDF: {active.pdfSha256}</span>
                </p>
            ) : (
                <>
                    <Blockers title="Para emitir falta:" items={iss.blockers.issue} />
                    {edit && (
                        <button type="button" className="btn btn-primary" disabled={busy || !iss.canIssue}
                            onClick={() => { if (window.confirm("¿Emitir los EECC? Se guarda el PDF definitivo y el ejercicio deja de admitir asientos y cambios hasta anular la emisión.")) void send({ action: "issue" }, "EECC emitidos."); }}>Emitir EECC</button>
                    )}
                </>
            )}
            {active && canEdit && (
                <div style={{ display: "grid", gap: "0.5rem", maxWidth: "40rem", marginTop: "0.5rem" }}>
                    <textarea className="input" rows={2} maxLength={1000} placeholder="Motivo de la anulación (obligatorio)" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div>
                        <button type="button" className="btn btn-secondary" disabled={busy || reason.trim().length < 5}
                            onClick={async () => { if (window.confirm(`¿Anular la emisión versión ${active.version}? El PDF queda guardado y el ejercicio vuelve a admitir cambios.`) && await send({ action: "revoke_issue", reason }, "Emisión anulada.")) setReason(""); }}>Anular emisión</button>
                    </div>
                </div>
            )}
            {iss.issues.length > 0 && (
                <table className="table" style={{ marginTop: "0.75rem" }}>
                    <thead><tr><th>Versión</th><th>Emitida</th><th>Estado</th><th></th></tr></thead>
                    <tbody>
                        {iss.issues.map((i) => (
                            <tr key={i.version}>
                                <td>{i.version}</td>
                                <td>{dmyTime(i.issuedAt)}</td>
                                <td>{i.active ? "Vigente" : `Anulada el ${i.revokedAt ? dmyTime(i.revokedAt) : "—"}: ${i.revokeReason ?? ""}`}</td>
                                <td><a href={`${url}?format=pdf&version=${i.version}`}>PDF</a></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}
