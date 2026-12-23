"use client";

import { useEffect, useState } from "react";
import { progressLabel } from "@/lib/arca-sync/progress";
import type { FilingLine } from "@/lib/arca-sync/filing-plan";
import { formatMoney } from "@/lib/format";

type Run = { id: string; action: string; active: boolean; declaration: string | null; screenshotId: string; contentHash: string; status: string; progress: unknown; errorCode: string | null; lines: FilingLine[]; createdAt: string; receipts: Array<{ kind: string; transaction: string | null }> };

const RECEIPTS: Record<string, string> = { BOOK: "Acuse del Libro IVA", BOOKFORM: "Formulario del Libro IVA (F.2083)", BOOKVIEW: "Vista previa del Libro IVA", F2051: "Acuse de la declaración", FORM: "Formulario presentado" };

const ERRORS: Record<string, string> = {
    ARCA_FILING_NOT_ORIGINAL: "ARCA no muestra el borrador original del período: puede estar presentado o ser una rectificativa. No se cargó nada.",
    ARCA_FILING_REJECTED: "ARCA rechazó uno de los archivos. Abrí el historial de importaciones en Portal IVA para ver el motivo.",
    ARCA_DRAFT_OTHER_PERIOD: "ARCA tiene abierto el borrador de otro período. No se descartó: presentalo o descartalo en Portal IVA y volvé a cargar.",
    ARCA_INITIAL_DATA_REQUIRED: "ARCA pide los datos iniciales del período. Guardalos en Importar y volvé a cargar.",
    ARCA_SESSION: "ARCA cerró la sesión. Volvé a intentar.",
    VERIFICATION_REQUIRED: "ARCA pide una verificación para ingresar: hacela desde el navegador y volvé a cargar.",
    REPRESENTATION_REQUIRED: "ARCA no confirmó el CUIT del cliente. Revisá los permisos del administrador.",
    CREDENTIALS_MISSING: "Falta configurar el acceso a ARCA de este cliente.",
    ARCA_FILING_CHANGED: "El período o la habilitación del cliente cambiaron durante la carga. No se presentó nada: revisá los importes y volvé a intentar.",
    ARCA_TIMEOUT_UPLOAD: "ARCA no terminó de cargar los libros a tiempo. No se presentó nada. Mirá el historial de importaciones del Libro IVA en Portal IVA: cuando figure «Procesada», volvé a intentar.",
    NOT_SUBMITTED: "Confirmaste en Portal IVA que ARCA no lo recibió. Ya podés volver a intentar.",
    DISPATCH_FAILED: "No se pudo iniciar la carga. Volvé a intentar.",
};
const INTERRUPTED = "La carga se interrumpió. Revisá el borrador en Portal IVA antes de volver a cargar: puede haber quedado a medias.";

export function ArcaFilingPanel({ periodId, contentHash, canLoad, submissionEnabled }: { submissionEnabled: boolean; periodId: string; contentHash: string; canLoad: boolean }) {
    const url = `/api/periods/${encodeURIComponent(periodId)}/arca-filing`;
    const [run, setRun] = useState<Run | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [enabled, setEnabled] = useState(submissionEnabled);
    const [confirming, setConfirming] = useState(false);
    const [verified, setVerified] = useState(false);
    const running = !!run && (run.status === "RUNNING" || run.active);
    const book = run?.action === "BOOK";
    const submitted = run?.status === "SUBMITTED" || run?.status === "VERIFY_IN_ARCA";

    // Libro presentado y declaración en borrador en ARCA: se puede retomar.
    const declared = run?.declaration === "SUBMITTED" || run?.declaration === "VERIFY_IN_ARCA";
    const pending = run?.status === "SUBMITTED" && !declared;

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
        if (response?.ok) { setRun(body.run); setConfirming(false); setVerified(false); }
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

    const toPay = run?.lines.find((line) => line.label === "Saldo de impuesto a favor de ARCA");
    const amount = (line: FilingLine, value: string) => line.money ? `$${formatMoney(value)}` : value;
    return (
        <div className="stack">
            <p>
                Carga el período en el borrador de Portal IVA: libros, contribuciones a la Seguridad Social y apertura de conceptos.
                Después compara todo con la app, al centavo.
            </p>
            {canLoad && <label className="check"><input type="checkbox" checked={enabled} disabled={busy || running}
                onChange={e => void configure(e.target.checked)} /> Habilitar la presentación automática para este cliente</label>}
            {canLoad
                ? <div className="toolbar">
                    <button type="button" className="btn btn-secondary" onClick={() => void start()} disabled={busy || running || submitted}>{running && !book ? "Cargando en ARCA…" : "Cargar y comparar, sin presentar"}</button>
                    {enabled && <button type="button" className="btn btn-primary" onClick={() => setConfirming(true)} disabled={busy || running || (submitted && !pending) || confirming}>
                        {running && book && !declared ? "Presentando en ARCA…" : pending ? "Continuar con la declaración jurada" : "Presentar IVA completo"}</button>}
                </div>
                : <p className="muted">Sólo un titular o administrador puede iniciar la carga.</p>}
            {enabled && confirming && !running && (!submitted || pending) &&
                <div role="group" aria-label="Confirmar la presentación" className="stack">
                    <p role="note" className="callout callout-warning">
                        {pending
                            ? "El Libro IVA ya está presentado. El robot retoma la declaración jurada (IVA Simple) que quedó en borrador, carga percepciones y saldos y, si coincide todo al centavo, la presenta, aunque dé saldo a pagar."
                            : "El robot carga el Libro IVA y, si coincide todo al centavo, lo presenta. Sigue con la declaración jurada (IVA Simple) y, si también coincide todo, la presenta, aunque dé saldo a pagar."}
                        <strong> No se puede deshacer</strong>: después sólo se corrige con una rectificativa. Si algo difiere, se detiene ahí y te lo muestra. El VEP lo generás vos.
                    </p>
                    <div className="toolbar">
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void start({ submit: pending ? "F2051" : "IVA", confirmed: true, contentHash })}>Sí, presentar en ARCA</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
                    </div>
                </div>}
            {error && <p role="alert" className="callout callout-error">{error}</p>}
            <div aria-live="polite" className="stack">
                {running && <p>{progressLabel(run.progress) || "Iniciando la carga"}</p>}
                {run && !running && <p className="muted">{book ? "Última presentación" : "Última carga"}: {new Date(run.createdAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}.</p>}
                {run && !running && run.contentHash !== contentHash && <p role="note" className="callout callout-warning">{submitted ? "El período cambió después de presentar el Libro IVA. Si el cambio corresponde, hay que rectificarlo en Portal IVA." : "El período cambió después de esa carga. Volvé a cargarlo antes de presentar."}</p>}
                {run?.status === "LOADED" && run.contentHash === contentHash && <p className="callout callout-success">ARCA coincide con la app. Todavía no se presentó nada.</p>}
                {run?.status === "DIFFERENCES" && <p role="alert" className="callout callout-error">ARCA no coincide con la app. {book ? "No se presentó nada. Resolvé" : "No presentes hasta resolver"} los renglones marcados.</p>}
                {book && !submitted && !running && run?.status !== "DIFFERENCES" && <p role="alert" className="callout callout-error">No se presentó el Libro IVA.</p>}
                {run?.status === "VERIFY_IN_ARCA" && !running && <p role="alert" className="callout callout-error">No se pudo confirmar si ARCA recibió el Libro IVA. Verificalo en Portal IVA → Declaraciones juradas presentadas antes de hacer cualquier otra cosa. La app no va a volver a intentarlo hasta que lo verifiques.</p>}
                {canLoad && !running && (run?.status === "VERIFY_IN_ARCA" || run?.declaration === "VERIFY_IN_ARCA") && <div className="stack">
                    <label className="check"><input type="checkbox" checked={verified} disabled={busy} onChange={(e) => setVerified(e.target.checked)} /> Lo verifiqué en Portal IVA: sigue en borrador y no figura en «Declaraciones juradas presentadas».</label>
                    <div><button type="button" className="btn btn-secondary" disabled={busy || !verified} onClick={() => void start({ notSubmitted: true })}>ARCA no lo recibió: habilitar otro intento</button></div>
                </div>}
                {run?.status === "SUBMITTED" && <p className="callout callout-success">ARCA recibió el Libro IVA{run.declaration === "SUBMITTED" ? (run.receipts.some((r) => r.kind === "FORM") ? " y la declaración jurada. Ya podés cerrar el período: el formulario presentado queda cargado en el cierre." : " y la declaración jurada. Para cerrar el período falta el formulario presentado: descargalo acá o cargá su PDF en el cierre.") : "."}</p>}
                {run && declared && !running && run.receipts.length > 0 &&
                    <div className="toolbar">{run.receipts.map((r) => <a key={r.kind} className="btn btn-secondary" href={`${url}?receipt=${r.kind}`}>{RECEIPTS[r.kind]}{r.transaction && ` · Nº ${r.transaction}`}</a>)}</div>}
                {run?.declaration === "SUBMITTED" && !running && run.receipts.length < Object.keys(RECEIPTS).length && <>
                    <p className="muted">Faltan comprobantes de ARCA: {Object.keys(RECEIPTS).filter((kind) => !run.receipts.some((r) => r.kind === kind)).map((kind) => RECEIPTS[kind]).join(", ")}. También están en Portal IVA → Declaraciones juradas presentadas.</p>
                    {canLoad && <div><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void start({ receipts: true })}>Descargar comprobantes de ARCA</button></div>}
                </>}
                {run?.declaration === "SUBMITTED" && toPay && Number(toPay.arca) > 0 && <p role="note" className="callout callout-warning">Saldo a pagar: <strong>${formatMoney(toPay.arca)}</strong>. Generá el VEP desde Portal IVA.</p>}
                {run?.declaration === "VERIFY_IN_ARCA" && !running && <p role="alert" className="callout callout-error">No se pudo confirmar si ARCA recibió la declaración jurada. Verificalo en Portal IVA → Declaraciones juradas presentadas antes de hacer cualquier otra cosa. La app no va a volver a intentarlo hasta que lo verifiques.</p>}
                {run && pending && !running && <p role="alert" className="callout callout-error">
                    <strong>La declaración jurada no se presentó.</strong> {run.errorCode === "NOT_SUBMITTED" ? ERRORS.NOT_SUBMITTED : run.errorCode ? `El robot no pudo completarla (${run.errorCode}).` : "No coincide con la app: revisá los renglones marcados."} {" "}Corregí la diferencia y tocá «Continuar con la declaración jurada», o terminala en Portal IVA.</p>}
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
                        <div><a className="btn btn-secondary" href={`${url}?screenshot=${encodeURIComponent(run.screenshotId)}`} target="_blank" rel="noreferrer">Ver la captura de ARCA</a></div>
                    </>
                )}
            </div>
        </div>
    );
}
