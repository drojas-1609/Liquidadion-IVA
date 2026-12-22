"use client";

import { useEffect, useState } from "react";
import { progressLabel } from "@/lib/arca-sync/progress";
import type { FilingLine } from "@/lib/arca-sync/filing-plan";
import { formatMoney } from "@/lib/format";

type Run = { id: string; contentHash: string; status: string; progress: unknown; errorCode: string | null; lines: FilingLine[]; createdAt: string };

const ERRORS: Record<string, string> = {
    ARCA_FILING_NOT_ORIGINAL: "ARCA no muestra el borrador original del período: puede estar presentado o ser una rectificativa. No se cargó nada.",
    ARCA_FILING_REJECTED: "ARCA rechazó uno de los archivos. Abrí el historial de importaciones en Portal IVA para ver el motivo.",
    ARCA_DRAFT_OTHER_PERIOD: "ARCA tiene abierto el borrador de otro período. No se descartó: presentalo o descartalo en Portal IVA y volvé a cargar.",
    ARCA_INITIAL_DATA_REQUIRED: "ARCA pide los datos iniciales del período. Guardalos en Importar y volvé a cargar.",
    ARCA_SESSION: "ARCA cerró la sesión. Volvé a intentar.",
    VERIFICATION_REQUIRED: "ARCA pide una verificación para ingresar: hacela desde el navegador y volvé a cargar.",
    REPRESENTATION_REQUIRED: "ARCA no confirmó el CUIT del cliente. Revisá los permisos del administrador.",
    CREDENTIALS_MISSING: "Falta configurar el acceso a ARCA de este cliente.",
    DISPATCH_FAILED: "No se pudo iniciar la carga. Volvé a intentar.",
};
const INTERRUPTED = "La carga se interrumpió. Revisá el borrador en Portal IVA antes de volver a cargar: puede haber quedado a medias.";

export function ArcaFilingPanel({ periodId, contentHash, canLoad }: { periodId: string; contentHash: string; canLoad: boolean }) {
    const url = `/api/periods/${encodeURIComponent(periodId)}/arca-filing`;
    const [run, setRun] = useState<Run | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const running = run?.status === "RUNNING";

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

    async function start() {
        setBusy(true);
        setError("");
        const response = await fetch(url, { method: "POST" }).catch(() => null);
        const body = await response?.json().catch(() => null);
        if (response?.ok) setRun(body.run);
        else setError(body?.error?.message ?? "No se pudo iniciar la carga. Volvé a intentar.");
        setBusy(false);
    }

    const amount = (line: FilingLine, value: string) => line.money ? `$${formatMoney(value)}` : value;
    return (
        <div className="stack">
            <p>
                Carga el período en el borrador de Portal IVA: libros, contribuciones a la Seguridad Social y apertura de conceptos.
                Llega hasta la vista previa y compara los totales. <strong>No presenta la declaración.</strong>
            </p>
            {canLoad
                ? <div><button type="button" className="btn btn-primary" onClick={start} disabled={busy || running}>{running ? "Cargando en ARCA…" : "Cargar en ARCA sin presentar"}</button></div>
                : <p className="muted">Sólo un titular o administrador puede iniciar la carga.</p>}
            {error && <p role="alert" className="callout callout-error">{error}</p>}
            <div aria-live="polite" className="stack">
                {running && <p>{progressLabel(run.progress) || "Iniciando la carga"}</p>}
                {run && !running && <p className="muted">Última carga: {new Date(run.createdAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}.</p>}
                {run && !running && run.contentHash !== contentHash && <p role="note" className="callout callout-warning">El período cambió después de esa carga. Volvé a cargarlo antes de presentar.</p>}
                {run?.status === "LOADED" && <p className="callout callout-success">ARCA coincide con la app. Falta presentar el Libro IVA y la declaración desde Portal IVA. Después cerrá el período con el PDF presentado.</p>}
                {run?.status === "DIFFERENCES" && <p role="alert" className="callout callout-error">ARCA no coincide con la app. No presentes hasta resolver los renglones marcados.</p>}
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
