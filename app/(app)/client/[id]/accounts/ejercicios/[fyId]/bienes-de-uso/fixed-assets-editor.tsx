"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { DepreciationView, FixedAssetList } from "@/lib/eecc/fixed-assets-service";
import type { FaAnnex } from "@/lib/eecc/fixed-assets";

const money = (s: string | null | undefined) => (s == null ? "—" : Number(s).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");
// Copia local (lib/eecc/fixed-assets.ts arrastra Prisma al navegador).
const FA_ANNEXES: readonly FaAnnex[] = ["I", "II"];
const FA_ANNEX_LABEL: Record<FaAnnex, string> = { I: "Anexo I — Bienes de uso", II: "Anexo II — Activos intangibles" };
const STATUS = { ACTIVE: "Vigente", ADDED: "Alta", DISPOSED: "Baja", ADDED_DISPOSED: "Alta y baja" } as const;

export function FixedAssetsEditor({ clientId, view, list, canEdit }: { clientId: string; view: DepreciationView; list: FixedAssetList; canEdit: boolean }) {
    const router = useRouter();
    const runUrl = `/api/clients/${clientId}/fiscal-years/${view.fiscalYear.id}/fixed-assets`;
    const [sending, setSending] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const busy = sending || refreshing;
    const inFlight = useRef(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [restated, setRestated] = useState(false);

    async function send(url: string, method: string, body: unknown, okText: string) {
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
    const paper = saved && !saved.stale ? saved.paper : view.current;
    const label = (id: string | null) => (id ? view.accountLabels[id] ?? id : "—");
    const blocks = paper.issues.filter((i) => i.level === "BLOCK");
    const warns = paper.issues.filter((i) => i.level === "WARN");
    const editRun = canEdit && view.editable;
    const canPost = editRun && !!saved && !saved.stale && !paper.blocked && paper.entryLines.length > 0;
    const fig = (f: Record<string, string> | null) => f ?? null;

    return (
        <>
            <section className="card">
                <h2 style={{ marginTop: 0 }}>Amortizaciones del ejercicio</h2>
                <p>
                    {!saved && "Todavía no se calcularon las amortizaciones de este ejercicio."}
                    {saved && saved.status === "POSTED" && <>Asiento registrado en el libro histórico (N° {saved.entryNumber ?? "—"}).</>}
                    {saved && saved.status === "PROPOSED" && "Calculadas; el asiento todavía no se registró."}
                    {saved?.stale && <strong> Los bienes o el mayor cambiaron desde el último cálculo: recalculá{saved.status === "POSTED" ? " y volvé a registrar el asiento (y después el ajuste por inflación)" : ""}.</strong>}
                </p>
                {!view.editable && <p className="muted">El ejercicio está {view.fiscalYear.status === "ISSUED" ? "emitido" : "cerrado"}: las amortizaciones ya no se modifican.</p>}
                {editRun && (
                    <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => send(runUrl, "POST", { action: "compute" }, "Amortizaciones calculadas y guardadas.")}>{busy ? "Procesando…" : saved ? "Recalcular" : "Calcular"}</button>
                        <button type="button" className="btn" disabled={busy || !canPost} onClick={() => send(runUrl, "POST", { action: "post" }, "Asiento registrado. Recalculá el ajuste por inflación.")}>{saved?.status === "POSTED" ? "Volver a registrar el asiento" : "Registrar el asiento"}</button>
                        {saved?.status === "POSTED" && <button type="button" className="btn" disabled={busy} onClick={() => send(runUrl, "DELETE", undefined, "Asiento quitado.")}>Quitar el asiento</button>}
                    </div>
                )}
                <p><a href={`${runUrl}?format=xlsx`}>Descargar el papel de trabajo (Excel)</a></p>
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
                <h2 style={{ marginTop: 0 }}>Anexos</h2>
                <p><label><input type="checkbox" checked={restated} onChange={(e) => setRestated(e.target.checked)} /> En moneda de cierre (reexpresado desde el mes de alta)</label></p>
                {paper.rows.length === 0 && <p className="muted">No hay bienes vigentes en el ejercicio.</p>}
                {FA_ANNEXES.filter((a) => paper.rows.some((r) => r.annex === a)).map((a) => {
                    const rows = paper.rows.filter((r) => r.annex === a);
                    const total = fig(restated ? paper.totals[a].restated : paper.totals[a].historic);
                    return (
                        <div key={a} style={{ overflowX: "auto" }}>
                            <h3>{FA_ANNEX_LABEL[a]}</h3>
                            <table className="table">
                                <thead><tr><th>Rubro</th><th className="num">Al inicio</th><th className="num">Altas</th><th className="num">Bajas</th><th className="num">Al cierre</th><th className="num">Amort. acum. al inicio</th><th className="num">Bajas</th><th className="num">Del ejercicio</th><th className="num">Amort. acum. al cierre</th><th className="num">Neto al cierre</th><th className="num">Neto al inicio</th></tr></thead>
                                <tbody>
                                    {[...rows.map((r) => ({ key: r.category, name: r.category, f: fig(restated ? r.restated : r.historic) })), { key: "__total", name: "Total", f: total }].map((r) => (
                                        <tr key={r.key} style={r.key === "__total" ? { fontWeight: 600 } : undefined}>
                                            <td>{r.name}</td>
                                            {(["costStart", "additions", "disposals", "costEnd", "accumStart", "accumDisposals", "depreciation", "accumEnd", "netEnd", "netStart"] as const).map((k) => <td key={k} className="num">{r.f ? money(r.f[k]) : "—"}</td>)}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    );
                })}
                {restated && (paper.totals.I.restated === null || paper.totals.II.restated === null) && <p className="muted">Faltan índices FACPCE para completar la reexpresión (ver observaciones).</p>}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Asiento propuesto</h2>
                {paper.entryLines.length === 0 ? <p className="muted">Sin amortizaciones ni bajas para registrar.</p> : (
                    <table className="table">
                        <thead><tr><th>Cuenta</th><th className="num">Debe</th><th className="num">Haber</th><th>Concepto</th></tr></thead>
                        <tbody>{paper.entryLines.map((l, k) => <tr key={k}><td>{label(l.accountId)}</td><td className="num">{l.debit === "0.00" ? "" : money(l.debit)}</td><td className="num">{l.credit === "0.00" ? "" : money(l.credit)}</td><td>{l.memo}</td></tr>)}</tbody>
                    </table>
                )}
                {paper.ledger.length > 0 && (
                    <>
                        <h3>Control contra el mayor (con el asiento)</h3>
                        <table className="table">
                            <thead><tr><th>Cuenta</th><th>Tipo</th><th className="num">Según anexo</th><th className="num">Según mayor</th><th className="num">Diferencia</th></tr></thead>
                            <tbody>{paper.ledger.map((l) => <tr key={l.accountId}><td>{label(l.accountId)}</td><td>{l.kind === "COST" ? "Origen" : "Amort. acumulada"}</td><td className="num">{money(l.expected)}</td><td className="num">{money(l.ledger)}</td><td className="num" style={l.difference !== "0.00" ? { color: "var(--danger)" } : undefined}>{l.difference === "0.00" ? "" : money(l.difference)}</td></tr>)}</tbody>
                        </table>
                    </>
                )}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Registro de bienes del cliente</h2>
                {list.lockedUntil && <p className="muted text-sm">Hay ejercicios cerrados hasta el {dmy(list.lockedUntil)}: los bienes anteriores sólo admiten cambios de rubro, descripción o una baja posterior.</p>}
                <div style={{ overflowX: "auto" }}>
                    <table className="table">
                        <thead><tr><th>Anexo</th><th>Rubro</th><th>Bien</th><th>Alta</th><th className="num">Costo</th><th className="num">Vida útil</th><th>Baja</th><th>En este ejercicio</th></tr></thead>
                        <tbody>
                            {list.assets.length === 0 && <tr><td colSpan={8} className="muted">Sin bienes cargados.</td></tr>}
                            {list.assets.map((a) => {
                                const d = paper.details.find((x) => x.assetId === a.id);
                                return (
                                    <tr key={a.id}>
                                        <td>{a.annex}</td><td>{a.category}</td><td>{a.description}</td><td>{dmy(a.acquisitionDate)}</td>
                                        <td className="num">{money(a.cost)}</td><td className="num">{a.usefulLifeYears === 0 ? "No se amortiza" : `${a.usefulLifeYears} años`}</td>
                                        <td>{dmy(a.disposalDate)}</td>
                                        <td>{d ? `${STATUS[d.status]} · amort. ${money(d.historic.depreciation)}` : <span className="muted">fuera del ejercicio</span>}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <p><Link href={`/client/${clientId}/bienes-de-uso`}>Altas, bajas y facturas: ir a «Bienes de uso»</Link></p>
            </section>
        </>
    );
}
