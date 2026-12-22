"use client";

import { useEffect, useState } from "react";
import { progressLabel } from "@/lib/arca-sync/progress";
import type { FilingLine } from "@/lib/arca-sync/filing-plan";
import { formatMoney } from "@/lib/format";

type Review = Awaited<ReturnType<typeof import("@/lib/arca-sync/filing").reviewLoadedBook>>;
type Run = { id: string; action: string; active: boolean; contentHash: string; status: string; progress: unknown; errorCode: string | null; lines: FilingLine[]; createdAt: string };

const ERRORS: Record<string, string> = {
    ARCA_FILING_NOT_ORIGINAL: "ARCA no muestra el borrador original del período: puede estar presentado o ser una rectificativa. No se cargó nada.",
    ARCA_FILING_REJECTED: "ARCA rechazó uno de los archivos. Abrí el historial de importaciones en Portal IVA para ver el motivo.",
    ARCA_DRAFT_OTHER_PERIOD: "ARCA tiene abierto el borrador de otro período. No se descartó: presentalo o descartalo en Portal IVA y volvé a cargar.",
    ARCA_INITIAL_DATA_REQUIRED: "ARCA pide los datos iniciales del período. Guardalos en Importar y volvé a cargar.",
    ARCA_SESSION: "ARCA cerró la sesión. Volvé a intentar.",
    VERIFICATION_REQUIRED: "ARCA pide una verificación para ingresar: hacela desde el navegador y volvé a cargar.",
    REPRESENTATION_REQUIRED: "ARCA no confirmó el CUIT del cliente. Revisá los permisos del administrador.",
    CREDENTIALS_MISSING: "Falta configurar el acceso a ARCA de este cliente.",
    ARCA_FILING_CHANGED: "El período o la habilitación del cliente cambiaron durante la carga. No se presentó nada: volvé a cargar y a revisar.",
    DISPATCH_FAILED: "No se pudo iniciar la carga. Volvé a intentar.",
};
const INTERRUPTED = "La carga se interrumpió. Revisá el borrador en Portal IVA antes de volver a cargar: puede haber quedado a medias.";

export function ArcaFilingPanel({ periodId, contentHash, canLoad, submissionEnabled }: { submissionEnabled: boolean; periodId: string; contentHash: string; canLoad: boolean }) {
    const url = `/api/periods/${encodeURIComponent(periodId)}/arca-filing`;
    const [run, setRun] = useState<Run | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [enabled, setEnabled] = useState(submissionEnabled);
    const [review, setReview] = useState<Review | null>(null);
    const [accepted, setAccepted] = useState(false);
    const running = !!run && (run.status === "RUNNING" || run.active);
    const book = run?.action === "BOOK";
    const submitted = run?.status === "SUBMITTED" || run?.status === "VERIFY_IN_ARCA";

    useEffect(() => {
        let live = true;
        const read = async () => {
            const response = await fetch(url, { cache: "no-store" }).catch(() => null);
            if (live && response?.ok) setRun((await response.json()).run);
        };
        void read();
        const timer = running ? setInterval(read, 5000) : undefined;
        return () => { live = false; clearInterval(timer); };
    }, [url, running]);

    async function start(confirmation?: object) {
        setBusy(true);
        setError("");
        const response = await fetch(url, { method: "POST", ...(confirmation && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(confirmation) }) }).catch(() => null);
        const body = await response?.json().catch(() => null);
        if (response?.ok) { setRun(body.run); setReview(null); setAccepted(false); }
        else setError(body?.error?.message ?? "No se pudo iniciar la carga. Volvé a intentar.");
        setBusy(false);
    }

    async function configure(next: boolean) {
        setBusy(true);
        setError("");
        try {
            const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ enabled: next }) });
            if (!response.ok) throw new Error();
            setEnabled((await response.json()).enabled);
        } catch { setError("No se pudo guardar la habilitación del cliente."); }
        finally { setBusy(false); }
    }

    async function reviewBook() {
        setReview(null);
        setAccepted(false);
        setBusy(true);
        setError("");
        try {
            const response = await fetch(url + "?review=book", { cache: "no-store" });
            const body = await response.json();
            if (!response.ok) setError(body.error?.message ?? "No se pudo verificar la última carga.");
            else setReview(body);
        } catch { setError("No se pudo verificar la última carga."); }
        finally { setBusy(false); }
    }

    const amount = (line: FilingLine, value: string) => line.money ? `$${formatMoney(value)}` : value;
    return (
        <div className="stack">
            <p>
                Carga el período en el borrador de Portal IVA: libros, contribuciones a la Seguridad Social y apertura de conceptos.
                Llega hasta la vista previa y compara los totales. <strong>No presenta la declaración.</strong>
            </p>
            {canLoad && <label className="check"><input type="checkbox" checked={enabled} disabled={busy || running}
                onChange={e => void configure(e.target.checked)} /> Habilitar la presentación automática para este cliente</label>}
            {canLoad
                ? <div><button type="button" className="btn btn-primary" onClick={() => void start()} disabled={busy || running || submitted}>{running ? "Cargando en ARCA…" : "Cargar en ARCA sin presentar"}</button></div>
                : <p className="muted">Sólo un titular o administrador puede iniciar la carga.</p>}
            {canLoad && enabled && run?.status === "LOADED" && run.contentHash === contentHash &&
                <div><button type="button" className="btn btn-secondary" disabled={busy} onClick={reviewBook}>Revisar importes para presentar</button></div>}
            {enabled && review && run?.status === "LOADED" && review.runId === run.id && review.contentHash === contentHash &&
                <div className="table-wrap"><table className="data-table">
                    <caption>Importes del período para cotejar con ARCA</caption>
                    <thead><tr><th>Concepto</th><th>Cantidad</th><th className="num">Importe</th></tr></thead>
                    <tbody>{([
                        ["Débito fiscal", null, review.expected.debit], ["Crédito fiscal", null, review.expected.credit],
                        ["Retenciones", review.f2051.retentions.count, review.f2051.retentions.total],
                        ["Percepciones", review.f2051.perceptions.count, review.f2051.perceptions.total],
                        ["Percepciones aduaneras", review.f2051.customs.count, review.f2051.customs.total],
                        ["Saldo de libre disponibilidad anterior", null, review.f2051.previousFreeBalance],
                        ["Saldo a pagar", null, review.f2051.balanceToPay],
                        ["Saldo de libre disponibilidad a favor", null, review.f2051.freeBalanceInFavor],
                    ] as const).map(([label, count, value]) => <tr key={label}><td>{label}</td><td>{count ?? "—"}</td><td className="num">${formatMoney(value)}</td></tr>)}</tbody>
                </table></div>}
            {enabled && review && run?.status === "LOADED" && review.runId === run.id && review.contentHash === contentHash &&
                <div className="stack">
                    <p role="note" className="callout callout-warning">
                        El robot vuelve a cargar y cotejar el Libro IVA. Si todo coincide, <strong>lo presenta en ARCA: no se puede deshacer</strong> y después sólo se corrige con una rectificativa.
                        Sigue con la declaración jurada: carga retenciones, percepciones y saldos, la compara con estos importes y <strong>la deja sin presentar</strong>.
                    </p>
                    <label className="check"><input type="checkbox" checked={accepted} disabled={busy} onChange={e => setAccepted(e.target.checked)} /> Revisé los importes y confirmo la presentación del Libro IVA</label>
                    <div><button type="button" className="btn btn-primary" disabled={busy || !accepted}
                        onClick={() => void start({ submit: "BOOK", confirmed: true, runId: review.runId, contentHash: review.contentHash })}>Presentar el Libro IVA en ARCA</button></div>
                </div>}
            {error && <p role="alert" className="callout callout-error">{error}</p>}
            <div aria-live="polite" className="stack">
                {running && <p>{progressLabel(run.progress) || "Iniciando la carga"}</p>}
                {run && !running && <p className="muted">{book ? "Última presentación" : "Última carga"}: {new Date(run.createdAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}.</p>}
                {run && !running && run.contentHash !== contentHash && <p role="note" className="callout callout-warning">{submitted ? "El período cambió después de presentar el Libro IVA. Si el cambio corresponde, hay que rectificarlo en Portal IVA." : "El período cambió después de esa carga. Volvé a cargarlo antes de presentar."}</p>}
                {run?.status === "LOADED" && run.contentHash === contentHash && <p className="callout callout-success">ARCA coincide con la app. Falta presentar el Libro IVA y la declaración desde Portal IVA. Después cerrá el período con el PDF presentado.</p>}
                {run?.status === "DIFFERENCES" && <p role="alert" className="callout callout-error">ARCA no coincide con la app. {book ? "No se presentó nada. Resolvé" : "No presentes hasta resolver"} los renglones marcados.</p>}
                {book && !submitted && !running && run?.status !== "DIFFERENCES" && <p role="alert" className="callout callout-error">No se presentó el Libro IVA.</p>}
                {run?.status === "VERIFY_IN_ARCA" && !running && <p role="alert" className="callout callout-error">No se pudo confirmar si ARCA recibió el Libro IVA. Verificalo en Portal IVA → Declaraciones juradas presentadas antes de hacer cualquier otra cosa. La app no va a volver a intentarlo.</p>}
                {run?.status === "SUBMITTED" && <p className="callout callout-success">ARCA recibió el Libro IVA.</p>}
                {run?.status === "SUBMITTED" && !running && (run.lines.length === 0
                    ? <p role="alert" className="callout callout-error">La declaración jurada quedó sin completar{run.errorCode ? ` (${run.errorCode})` : ""}. Terminala y presentala en Portal IVA.</p>
                    : run.lines.every((line) => line.ok)
                        ? <p role="note" className="callout callout-warning">La declaración jurada coincide con la app, pero <strong>todavía no está presentada</strong>. Presentala en Portal IVA y después cerrá el período con el PDF.</p>
                        : <p role="alert" className="callout callout-error">La declaración jurada no coincide con la app y no está presentada. Revisá en Portal IVA los renglones marcados.</p>)}
                {(run?.status === "FAILED" || run?.status === "AUTH_REQUIRED") && <p role="alert" className="callout callout-error">{ERRORS[run.errorCode ?? ""] ?? INTERRUPTED}</p>}
                {run && run.lines.length > 0 && (
                    <>
                        <div className="table-wrap">
                            <table className="data-table">
                                <thead><tr><th>Control</th><th className="num">App</th><th className="num">ARCA</th><th>Resultado</th></tr></thead>
                                <tbody>{run.lines.map((line) => (
                                    <tr key={line.label}>
                                        <td>{line.label}</td><td className="num">{amount(line, line.app)}</td><td className="num">{amount(line, line.arca)}</td>
                                        <td><span className={`badge ${line.ok ? "badge-success" : "badge-error"}`}>{line.ok ? "Coincide" : "No coincide"}</span></td>
                                    </tr>
                                ))}</tbody>
                            </table>
                        </div>
                        <p className="muted">ARCA suma cada nota de crédito al total contrario, por eso el débito y el crédito pueden diferir de la determinación de abajo. El saldo es el mismo.</p>
                        <div><a className="btn btn-secondary" href={`${url}?screenshot=${encodeURIComponent(run.id)}`} target="_blank" rel="noreferrer">Ver la captura de ARCA</a></div>
                    </>
                )}
            </div>
        </div>
    );
}
