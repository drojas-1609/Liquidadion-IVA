"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EDITABLE_VOUCHER_FIELDS } from "@/lib/libro-iva-import/pending-fields";
import type { PendingRowView } from "@/lib/libro-iva-import/pending-list";

type Check = { status: string; messages: string[]; warnings: string[]; taxedNet: string | null; vat: string | null; total: string | null; informedTotal: string | null };

/**
 * Pendientes de importación del período (módulo Comprobantes, A2). Cada fila
 * se resuelve de tres maneras: corrigiéndola acá mismo (validar y cargar),
 * con el alta manual precargada, o descartándola con un motivo. El servidor
 * vuelve a validar todo con el motor de la importación.
 */
export function PendingRows({ options, clientId, periodId, rows, alreadyLoaded }: { options:{id:string;month:number;year:number}[]; clientId: string; periodId: string; rows: PendingRowView[]; alreadyLoaded: number }) {
    return (
        <section id="pendientes" className="card" aria-labelledby="pendientes-titulo">
            <h2 id="pendientes-titulo">Pendientes de importación ({rows.length})</h2>
            <p className="muted text-sm">
                Filas de importaciones anteriores que no entraron. Corregilas en la misma fila, abrí el alta manual con los datos del archivo o descartalas con un motivo.
                {alreadyLoaded > 0 && ` ${alreadyLoaded} ya se cargaron por otra vía y se cierran en la próxima importación.`}
            </p>
            {rows.length === 0 ? <p>No hay filas pendientes en este período.</p> : (
                <div className="stack-sm">
                    {rows.map((r) => <PendingRow options={options} key={`${r.id}-${r.updatedAt}`} clientId={clientId} periodId={periodId} row={r} />)}
                </div>
            )}
        </section>
    );
}

function PendingRow({ options, clientId, periodId, row }: { options:{id:string;month:number;year:number}[]; clientId: string; periodId: string; row: PendingRowView }) {
    const router = useRouter();
    const [mode, setMode] = useState<"view" | "edit" | "discard">("view");
    const [voucher, setVoucher] = useState<Record<string, string>>(row.voucher);
    const [aliquots, setAliquots] = useState(row.aliquots);
    const [acceptRounding, setAcceptRounding] = useState(false);
    const [acceptReportedVat, setAcceptReportedVat] = useState(false);
    const [dest,setDest]=useState("");
    const [reason, setReason] = useState("");
    const [check, setCheck] = useState<Check | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inFlight = useRef(false);
    const purchases = row.category === "PURCHASES";
    const number = row.pointOfSale !== null && row.number !== null ? `${String(row.pointOfSale).padStart(5, "0")}-${String(row.number).padStart(8, "0")}` : "—";
    const manualHref = `/client/${clientId}/period/${periodId}/${purchases ? "purchases" : "sales"}/new?pendiente=${encodeURIComponent(row.id)}`;

    function edits() {
        const v = Object.fromEntries(Object.entries(voucher).filter(([k, val]) => row.voucher[k] !== val));
        const a = Object.fromEntries(aliquots.flatMap((line, i) => {
            const orig = row.aliquots[i];
            const changed = Object.fromEntries(Object.entries(line).filter(([k, val]) => orig[k as keyof typeof orig] !== val));
            return Object.keys(changed).length ? [[String(i), changed]] : [];
        }));
        return { ...(Object.keys(v).length ? { voucher: v } : {}), ...(Object.keys(a).length ? { aliquots: a } : {}) };
    }
    const corrections = () => (acceptRounding || acceptReportedVat ? { ...(acceptRounding ? { acceptRounding: true } : {}), ...(acceptReportedVat ? { acceptReportedVat: true } : {}) } : undefined);

    async function send(action: "check" | "confirm" | "discard") {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        try {
            const body = action === "discard"
                ? { action, reason, expectedUpdatedAt: row.updatedAt }
                : { action, edits: edits(), corrections: corrections(), ...(action === "confirm" ? { expectedUpdatedAt: row.updatedAt } : {}) };
            const res = await fetch(`/api/import-pending/${encodeURIComponent(row.id)}?destino=${encodeURIComponent(dest)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const json = (await res.json().catch(() => null)) as { check?: Check; error?: { message?: string } } | null;
            if (!res.ok) {
                setError(typeof json?.error?.message === "string" && res.status < 500 ? json.error.message : "No se pudo completar. Probá de nuevo.");
                return;
            }
            if (action === "check") setCheck(json?.check ?? null);
            else router.refresh();
        } catch {
            setError("No se pudo conectar con el servidor. Probá de nuevo.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const dirty = () => { setCheck(null); setError(null); };

    return (
        <article className="card" style={{ border: "1px solid var(--border)" }} aria-label={`Pendiente: línea ${row.line}`}>
            <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "baseline" }}>
                <strong>{purchases ? "Compra" : "Venta"} · tipo {row.voucherCode ?? "—"} · {number}</strong>
                <span>{row.date ?? "—"}</span>
                <span>{row.name || row.docNumber || "Sin contraparte"}</span>
                {row.informedTotal && <span>Total informado ${row.informedTotal}</span>}
                <span className="muted text-sm">línea {row.line} · {row.status === "ERROR" ? "con error" : "para revisar"}</span>
            </div>
            <ul style={{ margin: "var(--spacing-xs) 0" }}>{row.messages.map((m, i) => <li key={i}>{m}</li>)}</ul>

            {mode === "view" && (
                <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                    {!purchases && row.source === "PORTAL_CSV" && row.voucherCode === 6 && Number(row.voucher.docType) === 86 && !row.name && (
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setMode("edit"); void send("check"); }}>
                            Revalidar con CUIL
                        </button>
                    )}
                    <button type="button" className="btn btn-primary" onClick={() => setMode("edit")}>Editar en la fila</button>
                    <Link href={manualHref} className="btn btn-secondary">Corregir y cargar (alta manual)</Link>
                    <button type="button" className="btn btn-secondary" onClick={() => setMode("discard")}>Descartar</button>
                </div>
            )}

            {mode === "edit" && (
                <div className="stack-sm">
                    <label>Imputar al período<select value={dest} onChange={e=>{setDest(e.target.value);dirty()}}>
                        <option value="">Período actual · elegir para confirmar un mes anterior faltante</option>
                        {options.map(o=><option key={o.id} value={o.id}>{String(o.month).padStart(2,"0")}/{o.year}</option>)}
                    </select></label>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "var(--spacing-sm)" }}>
                        {Object.keys(voucher).map((k) => (
                            <label key={k}>{EDITABLE_VOUCHER_FIELDS[k as keyof typeof EDITABLE_VOUCHER_FIELDS]?.label ?? k}
                                <input value={voucher[k]} disabled={busy||(k==="date"&&!!row.date)} onChange={(e) => { setVoucher({ ...voucher, [k]: e.target.value }); dirty(); }} style={{ width: "100%" }} />
                            </label>
                        ))}
                    </div>
                    {aliquots.length > 0 && (
                        <table className="table">
                            <thead><tr><th>Alícuota (código)</th><th className="num">Neto</th><th className="num">IVA</th></tr></thead>
                            <tbody>
                                {aliquots.map((a, i) => (
                                    <tr key={i}>
                                        {(["rateCode", "net", "vat"] as const).map((k) => (
                                            <td key={k}>
                                                <input aria-label={`${k === "rateCode" ? "Código de alícuota" : k === "net" ? "Neto" : "IVA"} ${i + 1}`} value={a[k]} disabled={busy}
                                                    onChange={(e) => { setAliquots(aliquots.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x))); dirty(); }} />
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <p className="muted text-sm">Importes con punto decimal (por ejemplo 1234.56). Códigos de alícuota: 3 = 0 %, 4 = 10,5 %, 5 = 21 %, 6 = 27 %, 8 = 5 %, 9 = 2,5 %.</p>
                    <label className="check"><input type="checkbox" checked={acceptRounding} disabled={busy} onChange={(e) => { setAcceptRounding(e.target.checked); dirty(); }} /> Aceptar diferencias de redondeo (hasta $0,02)</label>
                    <label className="check"><input type="checkbox" checked={acceptReportedVat} disabled={busy} onChange={(e) => { setAcceptReportedVat(e.target.checked); dirty(); }} /> Registrar el IVA informado (diferencia hasta $1 por alícuota)</label>
                    <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => send("check")}>{busy ? "Validando…" : "Validar"}</button>
                        <button type="button" className="btn btn-primary" disabled={busy || check?.status !== "OK"} onClick={() => send("confirm")}>Cargar comprobante</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setMode("view"); setVoucher(row.voucher); setAliquots(row.aliquots); setCheck(null); }}>Cancelar</button>
                    </div>
                    {check && (
                        <div role="status">
                            {check.status === "OK"
                                ? <p>Queda bien: neto ${check.taxedNet}, IVA ${check.vat}, total ${check.total}{check.informedTotal ? ` (informado ${check.informedTotal})` : ""}. Ya podés cargarlo.</p>
                                : <><p>Todavía {check.status === "ERROR" ? "tiene errores" : "queda para revisar"}:</p><ul>{check.messages.map((m, i) => <li key={i}>{m}</li>)}</ul></>}
                            {check.warnings.length > 0 && <ul className="muted text-sm">{check.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
                        </div>
                    )}
                </div>
            )}

            {mode === "discard" && (
                <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", alignItems: "flex-end" }}>
                    <label style={{ flex: "1 1 260px" }}>Motivo del descarte
                        <input value={reason} maxLength={300} disabled={busy} onChange={(e) => setReason(e.target.value)} style={{ width: "100%" }} placeholder="Por ejemplo: comprobante anulado, ya incluido en otro período" />
                    </label>
                    <button type="button" className="btn btn-primary" disabled={busy || reason.trim() === ""} onClick={() => send("discard")}>Descartar fila</button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setMode("view")}>Cancelar</button>
                </div>
            )}
            {error && <p role="alert" style={{ color: "var(--error)" }}>{error}</p>}
        </article>
    );
}
