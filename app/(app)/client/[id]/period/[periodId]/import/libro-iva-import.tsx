"use client";

import { hasExemptSaleWithoutCode, hasRoundingDifference, hasSmallReportedVatDifference, hasZeroRateWithoutCode } from "@/lib/libro-iva-import/rounding";
import { OPERATION_CODES } from "@/lib/arca/catalogs";
import { useCallback, useEffect, useRef, useState } from "react";
import { ColumnFilters } from "@/app/(app)/_components/column-filters";
import type { FilterColumn } from "@/lib/table-filter";
import { useRouter } from "next/navigation";
import { readApiError } from "@/lib/new-client-submit";
import { failureText, operatorState, RESULT_WAIT_MS, resultText, type Attempt, type ImportOperationView, type OperationResult } from "@/lib/libro-iva-import/operation";

/**
 * Importación del Libro IVA Digital: el operador elige el libro (ventas o
 * compras) y los DOS archivos TXT del mismo período (comprobantes y alícuotas),
 * revisa la vista previa (estado por fila y conciliación) y confirma. La API es
 * la autoridad: acá no se valida ni se calcula nada fiscal.
 */

type Category = "SALES" | "PURCHASES";
type Format = "LID_TXT" | "PORTAL_CSV" | "MIS_COMPROBANTES";
type Totals = Record<string, string | number>;
interface PreviewRow {
    line: number;
    aliquotLines: number[];
    status: "OK" | "DUPLICATE" | "REVIEW" | "ERROR";
    messages: string[];
    warnings: string[];
    voucherCode: number | null;
    pointOfSale: number | null;
    number: number | null;
    date: string | null;
    docNumber: string | null;
    name: string | null;
    informedTotal: string | null;
    taxedNet: string | null;
    vat: string | null;
    total: string | null;
    /** AAAA-MM-DD en que se eliminó de la app (null si no). */
    deletedOn: string | null;
}
interface Preview {
    token: string;
    /** Filas de comprobantes importados que se eliminaron de la app. */
    deletedCount: number;
    reimportDeleted: boolean;
    periodOpen: boolean;
    turivaFile: boolean;
    fileErrors: string[];
    rows: PreviewRow[];
    reconciliation: {
        files: Record<string, number>;
        informed: Record<string, string>;
        statusCounts: Record<PreviewRow["status"], number>;
        importable: { GENERAL: Totals; TURIVA: Totals; CONSOLIDATED: Totals };
        byRate: Record<string, { net: string; vat: string }>;
        byVoucherType: { voucherCode: number; label: string; sign: 1 | -1; rows: number; importableRows: number; informedTotal: string; signedTotal: string }[];
        signBridge: { unsignedTotal: string; creditNotesTotal: string; creditNotesCount: number; signedTotal: string };
        notImported: { REVIEW: Totals; DUPLICATE: Totals; ERROR: { count: number; informedTotal: string }; reviewWithoutModel: number };
    };
}

const STATUS_LABEL: Record<PreviewRow["status"], string> = { OK: "Se importa", DUPLICATE: "Ya cargado", REVIEW: "Revisar", ERROR: "Error" };
const OUT_LABELS: [string, string][] = [["count", "Comprobantes"], ["taxedNet", "Neto gravado"], ["vat", "IVA"], ["exempt", "Exento"], ["total", "Total"], ["computableCredit", "Crédito computable"]];
const TOTAL_LABELS: [string, string][] = [
    ["count", "Comprobantes"], ["taxedNet", "Neto gravado"], ["vat", "IVA"], ["netWithoutVatBreakdown", "Neto sin discriminar"],
    ["nonTaxed", "No gravado"], ["exempt", "Exento"], ["vatPerception", "Percepciones IVA"], ["nationalPerception", "Perc. nacionales"],
    ["iibbPerception", "Perc. IIBB"], ["municipalPerception", "Perc. municipales"], ["internalTaxes", "Imp. internos"],
    ["otherTaxes", "Otros tributos"], ["total", "Total"], ["turivaRefund", "Reintegro TurIVA"], ["computableCredit", "Crédito computable"],
];

/**
 * Confirmación pendiente de este período, guardada en el navegador ANTES de
 * enviarla: si la respuesta se corta o la página se recarga, se consulta su
 * resultado por operationId. Es sólo una comodidad local: la verdad está en el
 * AuditLog (GET /api/periods/[id]/libro-iva-import).
 */
interface PendingOp {
    operationId: string;
    /** Envíos de esta operación, en orden. Un reintento con los mismos archivos agrega uno. */
    attempts: Attempt[];
    category: Category;
    format: Format;
    vouchersSha256: string;
    aliquotsSha256: string;
}
const pendingKey = (periodId: string) => `lid-import-op:${periodId}`;
function readPending(periodId: string): PendingOp | null {
    try {
        const raw = window.localStorage.getItem(pendingKey(periodId));
        const v = raw ? (JSON.parse(raw) as PendingOp & { startedAt?: unknown }) : null;
        if (!v || typeof v.operationId !== "string") return null;
        if (Array.isArray(v.attempts)) return v;
        // Guardada por la versión anterior (sin attemptId): su falla no se puede atribuir, sólo su aplicación.
        return typeof v.startedAt === "number" ? { ...v, attempts: [{ attemptId: "", startedAt: v.startedAt }] } : null;
    } catch {
        return null;
    }
}
function writePending(periodId: string, v: PendingOp | null) {
    try {
        if (v) window.localStorage.setItem(pendingKey(periodId), JSON.stringify(v));
        else window.localStorage.removeItem(pendingKey(periodId));
    } catch {
        // Sin almacenamiento: la operación igual queda en el historial del período.
    }
}
/**
 * Resultado ya confirmado que sigue visible tras recargar la página (también si
 * router.refresh() termina en una navegación completa, como pasó en la
 * Preview), hasta DONE_TTL_MS o hasta la próxima vista previa o confirmación.
 * Sólo texto para el operador: la verdad está en el historial del período.
 */
const DONE_TTL_MS = 10 * 60_000;
const doneKey = (periodId: string) => `lid-import-done:${periodId}`;
/**
 * Filas que NO se importaron en la confirmación (revisar / error / ya
 * cargadas): siguen visibles después de confirmar, con su motivo. Sin
 * documento ni importes: sólo línea, estado, comprobante y motivo.
 */
const PREVIEW_COLUMNS: FilterColumn<PreviewRow>[] = [
    { key: "linea", label: "Línea", text: (r) => String(r.line) }, { key: "estado", label: "Estado", kind: "options", text: (r) => STATUS_LABEL[r.status] },
    { key: "comprobante", label: "Comprobante", text: (r) => `${r.voucherCode ?? "—"} ${r.pointOfSale ?? ""}-${r.number ?? ""}` }, { key: "fecha", label: "Fecha", kind: "date", text: (r) => r.date ?? "—" },
    { key: "documento", label: "Documento", text: (r) => r.docNumber ?? "—" }, { key: "denominacion", label: "Denominación", text: (r) => r.name ?? "—" },
    { key: "total", label: "Total archivo", kind: "amount", text: (r) => r.informedTotal ?? "—" }, { key: "neto", label: "Neto", kind: "amount", text: (r) => r.taxedNet ?? "—" }, { key: "iva", label: "IVA", kind: "amount", text: (r) => r.vat ?? "—" },
    { key: "detalle", label: "Detalle", text: (r) => [...r.messages, ...r.warnings].join(" · ") },
];
interface PendingAfterConfirm { line: number; status: string; voucher: string; date: string | null; reason: string }
function pendingOf(p: Preview | null): PendingAfterConfirm[] {
    if (!p) return [];
    return p.rows.filter((r) => r.status !== "OK").map((r) => ({
        line: r.line,
        status: r.status,
        voucher: r.voucherCode !== null ? `${String(r.voucherCode).padStart(3, "0")} ${r.pointOfSale ?? "—"}-${r.number ?? "—"}` : "—",
        date: r.date,
        reason: r.messages.join(" · "),
    }));
}
function keepDone(periodId: string, text: string, pending: PendingAfterConfirm[] = []) {
    try {
        window.sessionStorage.setItem(doneKey(periodId), JSON.stringify({ text, pending, at: Date.now() }));
    } catch {
        // Sin almacenamiento: el resultado igual figura en el historial del período.
    }
}
function readDone(periodId: string): { text: string; pending: PendingAfterConfirm[] } {
    const none = { text: "", pending: [] };
    try {
        const raw = window.sessionStorage.getItem(doneKey(periodId));
        const v = raw ? (JSON.parse(raw) as { text?: unknown; pending?: unknown; at?: unknown }) : null;
        if (v && typeof v.text === "string" && typeof v.at === "number" && Date.now() - v.at < DONE_TTL_MS) {
            return { text: v.text, pending: Array.isArray(v.pending) ? (v.pending as PendingAfterConfirm[]) : [] };
        }
        // Vencido o ilegible: una visita posterior no repite un resultado viejo.
        if (raw) window.sessionStorage.removeItem(doneKey(periodId));
        return none;
    } catch {
        return none;
    }
}
function clearDone(periodId: string) {
    try {
        window.sessionStorage.removeItem(doneKey(periodId));
    } catch {
        // Sin almacenamiento: nada que borrar.
    }
}
async function sha256Hex(file: File | null): Promise<string> {
    if (!file) return "";
    const d = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
const POLL_MS = 4000;
const CATEGORY_LABEL: Record<string, string> = { SALES: "Ventas", PURCHASES: "Compras" };
const FORMAT_LABEL: Record<string, string> = { LID_TXT: "TXT", PORTAL_CSV: "Portal IVA", MIS_COMPROBANTES: "Mis Comprobantes" };

async function toBase64(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}


/** Correcciones elegidas por la persona en la importación manual (las mismas que admite la automática). */
type ManualCorrections = { acceptRounding?: true; acceptReportedVat?: true; zeroRateOperationCode?: string; exemptSaleOperationCode?: string };
export function LibroIvaImport({ clientId, periodId, turivaIncluded, prorationMode }: { clientId: string; periodId: string; turivaIncluded: boolean; prorationMode: string }) {
    const router = useRouter();
    const [category, setCategory] = useState<Category>("SALES");
    const [format, setFormat] = useState<Format>("LID_TXT");
    const [vouchers, setVouchers] = useState<File | null>(null);
    const [aliquots, setAliquots] = useState<File | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [acceptPartial, setAcceptPartial] = useState(false);
    // Volver a importar los importados eliminados de la app: confirmación expresa (por defecto quedan para revisar).
    const [reimportDeleted, setReimportDeleted] = useState(false);
    // Diferencias de redondeo de ARCA (hasta $0,02) entre el total y la suma de componentes.
    const [corrections, setCorrections] = useState<ManualCorrections>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState<string>("");
    const [donePending, setDonePending] = useState<PendingAfterConfirm[]>([]);
    const [tracking, setTracking] = useState<PendingOp | null>(null);
    const [trackingNote, setTrackingNote] = useState("");
    // Pasó el plazo sin registro de aplicación ni de falla de todos los envíos: no se afirma nada.
    // `reached`: la última consulta llegó a la API (no hay registro) o no se pudo hacer.
    const [unconfirmed, setUnconfirmed] = useState<{ op: PendingOp; checkedAt: number; reached: boolean } | null>(null);
    const [recent, setRecent] = useState<ImportOperationView[]>([]);
    const inFlight = useRef(false);

    const loadRecent = useCallback(async () => {
        try {
            const res = await fetch(`/api/periods/${periodId}/libro-iva-import`, { cache: "no-store" });
            if (res.ok) setRecent(((await res.json()) as { recent: ImportOperationView[] }).recent);
        } catch {
            // Sin red: el historial se vuelve a pedir en la próxima acción.
        }
    }, [periodId]);

    // Al abrir (o recargar) la página: historial y, si había una confirmación sin respuesta, seguirla.
    useEffect(() => {
        void loadRecent();
        const kept = readDone(periodId);
        if (kept.text) {
            setDone(kept.text);
            setDonePending(kept.pending);
        }
        const p = readPending(periodId);
        if (p) setTracking(p);
    }, [periodId, loadRecent]);

    // Seguimiento de una confirmación cuya respuesta no llegó. Sólo el AuditLog
    // (o una respuesta de error de la app) permite decir «aplicada» o «fallida».
    useEffect(() => {
        if (!tracking) return;
        let stop = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tick = async () => {
            let view: ImportOperationView | null = null;
            try {
                const res = await fetch(`/api/periods/${periodId}/libro-iva-import?operationId=${tracking.operationId}`, { cache: "no-store" });
                if (res.ok) view = ((await res.json()) as { operation: ImportOperationView }).operation;
            } catch {
                // Sin red: se reintenta en el próximo ciclo.
            }
            if (stop) return;
            const now = Date.now();
            const ref = `operación ${tracking.operationId}`;
            if (!view) {
                // Sin respuesta de la consulta: no se sabe nada nuevo.
                const last = Math.max(...tracking.attempts.map((x) => x.startedAt));
                if (now - last >= RESULT_WAIT_MS) {
                    setTracking(null);
                    setTrackingNote("");
                    setUnconfirmed({ op: tracking, checkedAt: now, reached: false });
                    return;
                }
                setTrackingNote(`No se pudo consultar el resultado (${ref}). Se vuelve a intentar…`);
                timer = setTimeout(tick, POLL_MS);
                return;
            }
            const state = operatorState(view, tracking.attempts, now);
            if (state === "APPLIED" && view.result) {
                writePending(periodId, null);
                setTracking(null);
                setUnconfirmed(null);
                setTrackingNote("");
                setError("");
                setPreview(null);
                const text = `Confirmación aplicada (${ref}, según el registro del período). ${resultText(view.result)}`;
                keepDone(periodId, text);
                setDone(text);
                router.refresh();
                void loadRecent();
                return;
            }
            if (state === "FAILED") {
                writePending(periodId, null);
                setTracking(null);
                setUnconfirmed(null);
                setTrackingNote("");
                setError(`La confirmación no se aplicó (${ref}): ${failureText(view.failure?.code ?? "INTERNAL")}. Todos sus envíos están registrados como fallidos: no se escribió nada.`);
                void loadRecent();
                return;
            }
            if (state === "UNCONFIRMED") {
                setTracking(null);
                setTrackingNote("");
                setUnconfirmed({ op: tracking, checkedAt: now, reached: true });
                void loadRecent();
                return;
            }
            const last = Math.max(...tracking.attempts.map((x) => x.startedAt));
            setTrackingNote(`La respuesta no llegó. Verificando si la confirmación se aplicó (${ref}, enviada hace ${Math.round((now - last) / 1000)} s)…`);
            timer = setTimeout(tick, POLL_MS);
        };
        void tick();
        return () => {
            stop = true;
            if (timer) clearTimeout(timer);
        };
    }, [tracking, periodId, router, loadRecent]);

    function verifyAgain() {
        if (!unconfirmed) return;
        // Misma operación (y mismos envíos) que quedó sin confirmar; se relee del almacenamiento por si cambió.
        const p = readPending(periodId);
        const op = p && p.operationId === unconfirmed.op.operationId ? p : unconfirmed.op;
        setUnconfirmed(null);
        setTrackingNote("");
        setTracking(op);
    }

    function applyCorrections(next: ManualCorrections) {
        const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as ManualCorrections;
        setCorrections(clean);
        // Las correcciones cambian qué se importa: se vuelve a generar la vista previa.
        void send("preview", { corrections: clean });
    }

    async function send(kind: "preview" | "confirm", overrides: { reimportDeleted?: boolean; corrections?: ManualCorrections } = {}) {
        const reimport = overrides.reimportDeleted ?? reimportDeleted;
        const chosen = overrides.corrections ?? corrections;
        if (inFlight.current || !vouchers || (format === "LID_TXT" && !aliquots)) return;
        inFlight.current = true;
        setBusy(true);
        setError("");
        setDone("");
        setDonePending([]);
        clearDone(periodId);
        if (kind === "confirm") setUnconfirmed(null);
        let op: PendingOp | null = null;
        try {
            const body: Record<string, unknown> = { clientId, category, format, vouchersFile: await toBase64(vouchers), reimportDeleted: reimport };
            if (Object.keys(chosen).length > 0) body.corrections = chosen;
            if (format === "LID_TXT" && aliquots) body.aliquotsFile = await toBase64(aliquots);
            if (kind === "confirm" && preview) {
                // Mismo operationId si se reintenta lo mismo después de un corte: si ya se aplicó, la API devuelve ese resultado.
                const hashes = { vouchersSha256: await sha256Hex(vouchers), aliquotsSha256: format === "LID_TXT" ? await sha256Hex(aliquots) : "" };
                const prev = readPending(periodId);
                const same = prev && prev.category === category && prev.format === format && prev.vouchersSha256 === hashes.vouchersSha256 && prev.aliquotsSha256 === hashes.aliquotsSha256;
                const attempt: Attempt = { attemptId: crypto.randomUUID(), startedAt: Date.now() };
                op = same
                    ? { ...prev, attempts: [...prev.attempts, attempt] }
                    : { operationId: crypto.randomUUID(), attempts: [attempt], category, format, ...hashes };
                writePending(periodId, op);
                Object.assign(body, { token: preview.token, acceptPartial, operationId: op.operationId, attemptId: attempt.attemptId });
            }
            const res = await fetch(`/api/periods/${periodId}/libro-iva-import/${kind}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
            const json: unknown = await res.json().catch(() => null);
            const appError = readApiError(json);
            if (!res.ok) {
                // Sin respuesta de la app (corte de Netlify: 502/504, cuerpo ajeno): el resultado se consulta por operationId.
                if (kind === "confirm" && op && !appError?.code) {
                    setTracking(op);
                    return;
                }
                if (kind === "confirm" && op) {
                    // La app respondió con error: ESTE envío no escribió. Si un envío anterior
                    // de la misma operación quedó sin resultado, todavía puede aplicarse.
                    const attempts = op.attempts.map((x, i) => (i === op!.attempts.length - 1 ? { ...x, rejected: true } : x));
                    const rest = { ...op, attempts };
                    if (attempts.some((x) => !x.rejected)) {
                        writePending(periodId, rest);
                        setError(`${appError?.message ?? "No se pudo procesar la importación."} Un envío anterior de la misma operación todavía no tiene resultado: se verifica.`);
                        setTracking(rest);
                        return;
                    }
                    writePending(periodId, null);
                }
                setError(appError?.message ?? "No se pudo procesar la importación.");
                if (kind === "confirm" && res.status === 409) setPreview(null);
                if (kind === "confirm") void loadRecent();
                return;
            }
            if (kind === "preview") {
                setPreview(json as Preview);
                setAcceptPartial(false);
            } else {
                writePending(periodId, null);
                const r = json as OperationResult & { replayed?: boolean };
                const text = resultText(r) + (r.replayed ? " Esta operación ya se había aplicado: no se escribió de nuevo." : "");
                const pending = pendingOf(preview);
                keepDone(periodId, text, pending);
                setDone(text);
                setDonePending(pending);
                setPreview(null);
                router.refresh();
                void loadRecent();
            }
        } catch {
            // Corte de red durante la confirmación: puede haberse aplicado igual.
            if (kind === "confirm" && op) setTracking(op);
            else setError("Ocurrió un error inesperado. Intentá de nuevo.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const counts = preview?.reconciliation.statusCounts;
    const partial = counts ? counts.ERROR + counts.REVIEW > 0 : false;
    const canConfirm = !tracking && !!preview && preview.periodOpen && preview.fileErrors.length === 0 && ((counts?.OK ?? 0) > 0 || partial) && (!partial || acceptPartial);

    return (
        <div>
            <div className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
                <div className="section-head" style={{ marginBottom: 0 }}>
                    <div>
                        <h2>Importación manual de archivos</h2>
                        <p>Para subir un archivo descargado a mano o del Libro IVA Digital.</p>
                    </div>
                </div>
                <p className="muted text-sm">
                    {format === "LID_TXT"
                        ? <>Archivos TXT del Libro IVA Digital (R.G. 4597): el de comprobantes y el de alícuotas del <strong>mismo período y libro</strong>, en ANSI, hasta 2 MB cada uno.</>
                        : format === "PORTAL_CSV"
                            ? <>Descarga de comprobantes del período de Portal IVA: el ZIP <code>comprobantes_periodo_AAAAMM_…</code> tal como se descarga, o el CSV que contiene (montos expresados en pesos), hasta 2 MB.</>
                            : <>Consulta de Mis Comprobantes exportada como CSV: el ZIP <code>comprobantes_consulta_csv_emitidos_…</code> (ventas) o <code>…_recibidos_…</code> (compras), o el CSV que contiene, hasta 2 MB. No informa percepciones de IVA (van agrupadas en «Otros Tributos»): registralas como retención/percepción.</>}
                    {" "}Régimen TurIVA del período: <strong>{turivaIncluded ? "incluido" : "no incluido"}</strong>. Prorrateo del crédito: <strong>{prorationMode}</strong>.
                </p>
                <div className="manual-form">
                    <label className="field">Formato
                        <select value={format} onChange={(e) => { setFormat(e.target.value as Format); setPreview(null); setReimportDeleted(false); setCorrections({}); setVouchers(null); setAliquots(null); }} disabled={busy}>
                            <option value="LID_TXT">Libro IVA Digital (par de TXT)</option>
                            <option value="PORTAL_CSV">Descarga de Portal IVA (ZIP o CSV)</option>
                            <option value="MIS_COMPROBANTES">Mis Comprobantes (ZIP o CSV)</option>
                        </select>
                    </label>
                    <label className="field">Libro
                        <select value={category} onChange={(e) => { setCategory(e.target.value as Category); setPreview(null); setReimportDeleted(false); setCorrections({}); }} disabled={busy}>
                            <option value="SALES">Ventas</option>
                            <option value="PURCHASES">Compras</option>
                        </select>
                    </label>
                    {format === "LID_TXT" ? (
                        <>
                            <label className="field">Comprobantes (CBTE)
                                <input key="cbte" type="file" accept=".txt,text/plain" disabled={busy} onChange={(e) => { setVouchers(e.target.files?.[0] ?? null); setPreview(null); setReimportDeleted(false); setCorrections({}); }} />
                            </label>
                            <label className="field">Alícuotas
                                <input key="ali" type="file" accept=".txt,text/plain" disabled={busy} onChange={(e) => { setAliquots(e.target.files?.[0] ?? null); setPreview(null); setReimportDeleted(false); setCorrections({}); }} />
                            </label>
                        </>
                    ) : (
                        <label className="field">{format === "PORTAL_CSV" ? "Descarga de Portal IVA" : "Consulta de Mis Comprobantes"}
                            <input key="portal" type="file" accept=".zip,.csv,application/zip,text/csv" disabled={busy} onChange={(e) => { setVouchers(e.target.files?.[0] ?? null); setPreview(null); setReimportDeleted(false); setCorrections({}); }} />
                        </label>
                    )}
                    <button type="button" className="btn btn-primary" disabled={busy || !vouchers || (format === "LID_TXT" && !aliquots)} onClick={() => send("preview")}>
                        {busy ? "Procesando…" : "Vista previa"}
                    </button>
                </div>
            </div>

            {error && <div role="alert" className="callout callout-error" style={{ marginBottom: "var(--spacing-md)" }}>{error}</div>}
            {done && <div role="status" className="callout callout-success" style={{ marginBottom: "var(--spacing-md)" }}>{done}</div>}
            {done && donePending.length > 0 && (
                <div className="card" style={{ marginBottom: "var(--spacing-md)" }}>
                    <h3 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "var(--spacing-xs)" }}>No importados en esta confirmación ({donePending.length})</h3>
                    <p style={{ fontSize: "0.85rem", color: "var(--secondary)" }}>Quedan fuera de los totales importados. Corregí el archivo o cargalos a mano.</p>
                    <ColumnFilters rows={donePending} columns={[
                        { key: "linea", label: "Línea", text: (r) => String(r.line) }, { key: "estado", label: "Estado", kind: "options", text: (r) => (r.status === "REVIEW" ? "Revisar" : r.status === "ERROR" ? "Error" : "Ya cargado") },
                        { key: "comprobante", label: "Comprobante", text: (r) => r.voucher }, { key: "fecha", label: "Fecha", kind: "date", text: (r) => r.date ?? "—" }, { key: "motivo", label: "Motivo", text: (r) => r.reason },
                    ]}>{(f) => <>{f.bar()}<table aria-label="No importados en esta confirmación" className="data-table">
                        <thead><tr><th>{f.head("linea")}</th><th>{f.head("estado")}</th><th>{f.head("comprobante")}</th><th>{f.head("fecha")}</th><th>{f.head("motivo")}</th></tr></thead>
                        <tbody>
                            {f.rows.map((r) => (
                                <tr key={r.line}><td>{r.line}</td><td>{r.status === "REVIEW" ? "Revisar" : r.status === "ERROR" ? "Error" : "Ya cargado"}</td><td>{r.voucher}</td><td>{r.date ?? "—"}</td><td>{r.reason}</td></tr>
                            ))}
                        </tbody>
                    </table></>}</ColumnFilters>
                </div>
            )}
            {tracking && <div role="status" data-tracking className="callout callout-info" style={{ marginBottom: "var(--spacing-md)" }}>{trackingNote || "Verificando el resultado de la confirmación…"}</div>}
            {unconfirmed && (
                <div role="alert" data-unconfirmed className="card" style={{ borderLeft: "3px solid var(--warning)", marginBottom: "var(--spacing-md)" }}>
                    <strong>Resultado sin confirmar</strong>
                    <p style={{ margin: "var(--spacing-sm) 0" }}>
                        Operación <code data-operation-id>{unconfirmed.op.operationId}</code>. Pasaron más de {Math.round(RESULT_WAIT_MS / 1000)} s desde el último envío y {unconfirmed.reached
                            ? "el período no tiene registro de que se haya aplicado ni de que hayan fallado todos sus envíos"
                            : "no se pudo consultar el registro del período (sin conexión o sin respuesta)"}. No la des por aplicada ni por no aplicada.
                    </p>
                    <p style={{ margin: "0 0 var(--spacing-sm)", color: "var(--secondary)" }}>
                        Última verificación: {new Date(unconfirmed.checkedAt).toLocaleTimeString("es-AR", { hourCycle: "h23" })}. Si confirmás de nuevo los mismos archivos se usa esta misma operación: si ya estaba aplicada, no se duplica.
                    </p>
                    <button type="button" className="btn btn-primary" onClick={verifyAgain} disabled={busy}>Volver a verificar</button>
                </div>
            )}

            {preview && counts && (
                <div>
                    {preview.fileErrors.length > 0 && (
                        <div role="alert" className="callout callout-error" style={{ marginBottom: "var(--spacing-md)" }}>
                            <strong>No se puede confirmar:</strong>
                            <ul>{preview.fileErrors.map((e) => <li key={e}>{e}</li>)}</ul>
                        </div>
                    )}
                    <div className="card" style={{ marginBottom: "var(--spacing-md)" }}>
                        <h2 style={{ marginBottom: "var(--spacing-sm)" }}>Conciliación {preview.turivaFile ? "(archivo TurIVA)" : ""}</h2>
                        <p>
                            Registros: {preview.reconciliation.files.voucherRecords} comprobantes, {preview.reconciliation.files.aliquotRecords} alícuotas.
                            Se importan {counts.OK} · ya cargados {counts.DUPLICATE} · revisar {counts.REVIEW} · error {counts.ERROR}.
                        </p>
                        <p className="muted">
                            Sumas del archivo, de todas las filas leídas y <strong>sin signo</strong> (las notas de crédito suman): total {preview.reconciliation.informed.voucherTotal} · neto de alícuotas {preview.reconciliation.informed.aliquotNet} · IVA de alícuotas {preview.reconciliation.informed.aliquotVat}.
                        </p>
                        <table className="table" style={{ marginBottom: "var(--spacing-sm)" }}>
                            <thead><tr><th>Tipo de comprobante</th><th>Signo</th><th>Filas</th><th>Se importan</th><th>Total del archivo (sin signo)</th><th>Total que se importa (con signo)</th></tr></thead>
                            <tbody>
                                {preview.reconciliation.byVoucherType.map((t) => (
                                    <tr key={t.voucherCode}>
                                        <td>{String(t.voucherCode).padStart(3, "0")} {t.label}</td><td>{t.sign === 1 ? "suma" : "resta"}</td><td>{t.rows}</td><td>{t.importableRows}</td><td>{t.informedTotal}</td><td>{t.signedTotal}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <p data-sign-bridge>
                            Total que se importa sin signo {preview.reconciliation.signBridge.unsignedTotal} − 2 × notas de crédito {preview.reconciliation.signBridge.creditNotesTotal} ({preview.reconciliation.signBridge.creditNotesCount}) = total con signo {preview.reconciliation.signBridge.signedTotal}.
                        </p>
                        <table className="table">
                            <thead><tr><th>Lo que se importa (con signo)</th><th>General</th><th>TurIVA</th><th>Consolidado</th></tr></thead>
                            <tbody>
                                {TOTAL_LABELS.map(([k, label]) => (
                                    <tr key={k}><td>{label}</td><td>{preview.reconciliation.importable.GENERAL[k]}</td><td>{preview.reconciliation.importable.TURIVA[k]}</td><td>{preview.reconciliation.importable.CONSOLIDATED[k]}</td></tr>
                                ))}
                            </tbody>
                        </table>
                        <h3 style={{ fontSize: "1.1rem", margin: "var(--spacing-md) 0 var(--spacing-sm)" }}>Lo que queda afuera (no se importa)</h3>
                        <table className="table" data-not-imported>
                            <thead><tr><th>Con signo</th><th>Para revisar</th><th>Ya cargados</th></tr></thead>
                            <tbody>
                                {OUT_LABELS.map(([k, label]) => (
                                    <tr key={k}><td>{label}</td><td>{preview.reconciliation.notImported.REVIEW[k]}</td><td>{preview.reconciliation.notImported.DUPLICATE[k]}</td></tr>
                                ))}
                            </tbody>
                        </table>
                        {preview.reconciliation.notImported.ERROR.count > 0 && (
                            <p>Con error: {preview.reconciliation.notImported.ERROR.count} filas, total del archivo {preview.reconciliation.notImported.ERROR.informedTotal} (sin importes calculables).</p>
                        )}
                        {preview.reconciliation.notImported.reviewWithoutModel > 0 && (
                            <p>{preview.reconciliation.notImported.reviewWithoutModel} filas para revisar no tienen importes calculables (por ejemplo, tipo de comprobante no admitido).</p>
                        )}
                    </div>
                    <div className="card" style={{ marginBottom: "var(--spacing-md)", overflowX: "auto" }}>
                        <ColumnFilters rows={preview.rows} columns={PREVIEW_COLUMNS}>{(f) => <>{f.bar("El filtro no cambia lo que se importa.")}<table className="table">
                            <thead><tr>{PREVIEW_COLUMNS.map((c) => <th key={c.key}>{f.head(c.key)}</th>)}</tr></thead>
                            <tbody>
                                {f.rows.map((r) => (
                                    <tr key={r.line} data-status={r.status}>
                                        <td>{r.line}{r.aliquotLines.length > 0 ? ` (alíc. ${r.aliquotLines.join(", ")})` : ""}</td>
                                        <td>{STATUS_LABEL[r.status]}</td>
                                        <td>{r.voucherCode ?? "—"} {r.pointOfSale ?? ""}-{r.number ?? ""}</td>
                                        <td>{r.date ?? "—"}</td>
                                        <td>{r.docNumber ?? "—"}</td>
                                        <td>{r.name ?? "—"}</td>
                                        <td>{r.informedTotal ?? "—"}</td>
                                        <td>{r.taxedNet ?? "—"}</td>
                                        <td>{r.vat ?? "—"}</td>
                                        <td>{[...r.messages, ...r.warnings].join(" · ")}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table></>}</ColumnFilters>
                    </div>
                    {!preview.periodOpen && <p role="alert">El período está cerrado: no se puede confirmar.</p>}
                    <p data-confirm-summary style={{ marginBottom: "var(--spacing-sm)" }}>
                        Se importan <strong>{preview.reconciliation.importable.CONSOLIDATED.count}</strong> comprobantes con IVA <strong>{preview.reconciliation.importable.CONSOLIDATED.vat}</strong>
                        {counts.REVIEW > 0 && <>; quedan para revisar <strong>{counts.REVIEW}</strong> con IVA <strong>{preview.reconciliation.notImported.REVIEW.vat}</strong></>}
                        {counts.ERROR > 0 && <>; con error <strong>{counts.ERROR}</strong></>}.
                        {partial && <> Las filas para revisar y con error quedan guardadas en <a href="#pendientes">Pendientes de importación</a> para corregirlas después.</>}
                    </p>
                    {(preview.deletedCount > 0 || reimportDeleted) && (
                        <label className="check" style={{ marginBottom: "var(--spacing-sm)" }}>
                            <input
                                type="checkbox"
                                checked={reimportDeleted}
                                disabled={busy}
                                onChange={(e) => {
                                    const next = e.target.checked;
                                    setReimportDeleted(next);
                                    // La elección cambia qué se importa: se vuelve a generar la vista previa.
                                    void send("preview", { reimportDeleted: next });
                                }}
                            />{" "}
                            Volver a importar los comprobantes eliminados de la app ({preview.deletedCount}). Sin esta marca quedan para revisar y no se importan.
                        </label>
                    )}
                    {(corrections.acceptRounding || preview.rows.some((r) => hasRoundingDifference(r.messages))) && (
                        <label className="check" style={{ marginBottom: "var(--spacing-sm)" }}>
                            <input type="checkbox" checked={corrections.acceptRounding === true} disabled={busy}
                                onChange={(e) => applyCorrections({ ...corrections, acceptRounding: e.target.checked || undefined })} />{" "}
                            Aceptar diferencias de redondeo de hasta $0,02 entre el total informado y la suma de sus componentes (se guarda el total calculado y queda la nota en el comprobante).
                        </label>
                    )}
                    {(corrections.acceptReportedVat || preview.rows.some((r) => hasSmallReportedVatDifference(r.messages))) && (
                        <label className="check" style={{ marginBottom: "var(--spacing-sm)" }}>
                            <input type="checkbox" checked={corrections.acceptReportedVat === true} disabled={busy}
                                onChange={(e) => applyCorrections({ ...corrections, acceptReportedVat: e.target.checked || undefined })} />{" "}
                            Registrar el IVA informado en el comprobante cuando difiere del calculado (neto × alícuota) en hasta $1 por alícuota (queda la nota en el comprobante).
                        </label>
                    )}
                    {(corrections.exemptSaleOperationCode || preview.rows.some((r) => hasExemptSaleWithoutCode(r.messages))) && (
                        <label className="field" style={{ display: "block", marginBottom: "var(--spacing-sm)" }}>
                            Código de operación para las ventas B exentas o no gravadas sin código:{" "}
                            <select value={corrections.exemptSaleOperationCode ?? ""} disabled={busy}
                                onChange={(e) => applyCorrections({ ...corrections, exemptSaleOperationCode: e.target.value || undefined })}>
                                <option value="">Sin asignar (siguen para revisar)</option>
                                {OPERATION_CODES.filter((c) => c.code !== "0").map((c) => (
                                    <option key={c.code} value={c.code}>{`${c.code} — ${c.salesLabel}`}</option>
                                ))}
                            </select>
                        </label>
                    )}
                    {(corrections.zeroRateOperationCode || preview.rows.some((r) => hasZeroRateWithoutCode(r.messages))) && (
                        <label className="field" style={{ display: "block", marginBottom: "var(--spacing-sm)" }}>
                            Código de operación para el neto gravado al 0 % sin código:{" "}
                            <select value={corrections.zeroRateOperationCode ?? ""} disabled={busy}
                                onChange={(e) => applyCorrections({ ...corrections, zeroRateOperationCode: e.target.value || undefined })}>
                                <option value="">Sin asignar (siguen para revisar)</option>
                                {OPERATION_CODES.filter((c) => c.code !== "0").map((c) => (
                                    <option key={c.code} value={c.code}>{`${c.code} — ${category === "SALES" ? c.salesLabel : c.purchasesLabel}`}</option>
                                ))}
                            </select>
                        </label>
                    )}
                    {partial && (
                        <label className="check" style={{ marginBottom: "var(--spacing-sm)" }}>
                            <input type="checkbox" checked={acceptPartial} onChange={(e) => setAcceptPartial(e.target.checked)} /> Importar sólo las {counts.OK} filas «Se importa»; las de «Revisar» y «Error» quedan fuera.
                        </label>
                    )}
                    <button type="button" className="btn btn-primary" disabled={busy || !canConfirm} onClick={() => send("confirm")}>
                        Confirmar importación
                    </button>
                </div>
            )}

            {recent.length > 0 && (
                <div className="card" style={{ marginTop: "var(--spacing-lg)", overflowX: "auto" }} data-recent-imports>
                    <h2 style={{ marginBottom: "var(--spacing-sm)" }}>Confirmaciones registradas en este período</h2>
                    <table className="table">
                        <thead><tr><th>Fecha</th><th>Libro</th><th>Formato</th><th>Resultado</th><th>Importados</th><th>Ya cargados</th><th>No importados</th><th>Operación</th></tr></thead>
                        <tbody>
                            {recent.map((o, i) => (
                                <tr key={`${o.operationId}-${o.status}-${i}`} data-op-status={o.status}>
                                    <td>{o.at ? new Date(o.at).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" }) : "—"}</td>
                                    <td>{CATEGORY_LABEL[o.category ?? ""] ?? "—"}</td>
                                    <td>{FORMAT_LABEL[o.format ?? ""] ?? "—"}</td>
                                    <td>{o.status === "APPLIED" ? "Aplicada" : `Fallida: ${failureText(o.failure?.code ?? "INTERNAL")}`}</td>
                                    <td>{o.result?.imported ?? "—"}</td>
                                    <td>{o.result?.duplicates ?? "—"}</td>
                                    <td>{o.result?.notImported ?? "—"}</td>
                                    <td><code>{o.operationId ? o.operationId.slice(0, 8) : "—"}</code></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
