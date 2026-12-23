"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatMoney } from "@/lib/format";
import type { DueRow } from "@/lib/tax-due";

type Draft = { kind: "VEP" | "REMINDER"; subject: string; message: string; fileName: string; digest: string };
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const TAX = { IVA: "IVA", IIBB: "Ingresos Brutos" };

/** Declaraciones con saldo a pagar: qué falta en cada una y los botones para resolverlo. Sin pendientes no muestra nada. */
export function DuePayments({ rows, showClient, ...rest }: { rows: DueRow[]; today: string; sends: boolean; canSend: boolean; canEdit: boolean; showClient?: boolean }) {
    if (!rows.length) return null;
    return (
        <section className="card stack" aria-labelledby="due-title" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 id="due-title">Pagos pendientes ({rows.length})</h2>
            <p className="muted">Declaraciones de períodos cerrados con saldo a pagar. Cada una desaparece cuando registrás el pago.</p>
            {rows.map((row) => <Due key={row.periodId + row.tax} row={row} showClient={showClient} {...rest} />)}
        </section>
    );
}

function Due({ row, today, sends, canSend, canEdit, showClient }: { row: DueRow; today: string; sends: boolean; canSend: boolean; canEdit: boolean; showClient?: boolean }) {
    const router = useRouter();
    const [mode, setMode] = useState<"" | "vep" | "settle">("");
    const [draft, setDraft] = useState<Draft | null>(null);
    const [file, setFile] = useState<File | null>(null);
    const [dueDate, setDueDate] = useState(row.dueDate ?? "");
    const [text, setText] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const title = `${TAX[row.tax]} ${row.period}`, overdue = row.dueDate !== null && row.dueDate < today;
    const inFlight = row.last?.status === "PENDING" || row.last?.status === "TAKEN";

    async function call(init: RequestInit) {
        const response = await fetch(`/api/periods/${encodeURIComponent(row.periodId)}/tax-due?tax=${row.tax}`, init).catch(() => null);
        const body = await response?.json().catch(() => null);
        if (!response?.ok) throw new Error(body?.error?.message ?? "No se pudo completar. Volvé a intentar.");
        return body;
    }
    const post = (body: object) => call({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    async function run(task: () => Promise<void>) {
        setBusy(true);
        setError("");
        setText("");
        try { await task(); } catch (e) { setError((e as Error).message); }
        setBusy(false);
    }
    const prepare = async (kind: Draft["kind"]) => { setMode(""); setDraft({ kind, ...await post({ action: "notice", kind }) }); };
    const save = () => run(async () => {
        const form = new FormData();
        form.append("pdf", file!);
        form.append("dueDate", dueDate);
        const { warning } = await call({ method: "PUT", body: form });
        setMode("");
        if (canSend && sends) await prepare("VEP");
        setText(warning ?? "VEP guardado.");
        router.refresh();
    });
    const send = () => run(async () => {
        await post({ action: "notice", kind: draft!.kind, digest: draft!.digest });
        setDraft(null);
        setText("Listo: Dero Gestión lo envía por mail y WhatsApp. La Mac del estudio tiene que estar encendida.");
        router.refresh();
    });

    return (
        <article className="stack" aria-label={title} style={{ borderTop: "1px solid var(--border)", paddingTop: "var(--spacing-md)" }}>
            <p>{showClient && <><Link href={`/client/${row.clientId}/dashboard`}><strong>{row.clientName}</strong></Link> · </>}<strong>{title}</strong> · Saldo $ {formatMoney(row.pending)} · {row.dueDate ? `${overdue ? "Venció" : "Vence"} el ${dmy(row.dueDate)}` : "Sin vencimiento cargado"}</p>
            <div className="toolbar">
                {overdue && <span className="badge badge-error">Vencido</span>}
                {!row.hasVep && <span className="badge badge-warning">Falta el VEP</span>}
                {row.uploads.length > 0 ? <span className="badge badge-info">Comprobante del cliente para revisar</span> : <span className="badge badge-warning">Falta el comprobante de pago</span>}
            </div>
            {row.last && <p className={row.last.ok ? "muted" : "callout callout-error"}>{row.last.kind === "VEP" ? "VEP" : "Recordatorio"} {inFlight ? "en camino" : row.last.ok ? "enviado" : "sin entregar: revisá la ficha en Dero Gestión"} · {new Date(row.last.date).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}{row.reminded ? " · Recordatorio automático ya usado" : ""}</p>}
            {!draft && !mode && <div className="toolbar">
                {(row.uploads.length > 0 || canEdit) && <Link className={`btn ${row.uploads.length ? "btn-primary" : "btn-secondary"}`} href={`/client/${row.clientId}/pago-impuestos`}>{row.uploads.length ? "Revisar comprobante" : "Registrar pago"}</Link>}
                {canEdit && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setMode("vep")}>{row.hasVep ? "Reemplazar VEP" : "Cargar VEP"}</button>}
                {canSend && sends && row.hasVep && <button type="button" className="btn btn-secondary" disabled={busy || inFlight} onClick={() => void run(() => prepare("VEP"))}>Enviar VEP al cliente</button>}
                {canSend && sends && <button type="button" className="btn btn-secondary" disabled={busy || inFlight} onClick={() => void run(() => prepare("REMINDER"))}>Recordar al cliente</button>}
                {canSend && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setMode("settle")}>Ya está pagada</button>}
            </div>}
            {mode === "vep" && <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                <label className="stack">{row.tax === "IVA" ? "VEP en PDF (hasta 3 MB)" : "VEP o boleta en PDF (hasta 3 MB)"}<input className="input" type="file" accept=".pdf" required disabled={busy} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
                <label className="stack">Vencimiento<input className="input" type="date" required value={dueDate} disabled={busy} onChange={(e) => setDueDate(e.target.value)} /></label>
                {sends && <p className="muted">Si el cliente no manda el comprobante, recibe un recordatorio automático desde 3 días antes del vencimiento, una sola vez.</p>}
                <div className="toolbar"><button className="btn btn-primary" disabled={busy || !file || !dueDate}>Guardar VEP</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setMode("")}>Cancelar</button></div>
            </form>}
            {mode === "settle" && <div role="group" aria-label="Confirmar pago sin comprobante" className="stack">
                <p>Deja de aparecer acá y no se le reclama más al cliente. No registra el asiento del pago: usalo si ya lo cargaste por otro lado.</p>
                <div className="toolbar"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(async () => { await post({ action: "settle" }); router.refresh(); })}>Sí, está pagada</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setMode("")}>Cancelar</button></div>
            </div>}
            {text && <p role="status" className="callout callout-info">{text}</p>}
            {draft && <div role="group" aria-label="Confirmar el envío" className="stack">
                <p><strong>{draft.subject}</strong></p>
                <p className="callout" style={{ whiteSpace: "pre-wrap" }}>{draft.message}</p>
                <p className="muted">{draft.fileName ? `Se adjunta ${draft.fileName}.` : "Va sin adjuntos."} Copia al estudio en el mail.</p>
                <div className="toolbar"><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>Sí, enviar</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setDraft(null)}>Cancelar</button></div>
            </div>}
            {error && <p role="alert" className="callout callout-error">{error}</p>}
        </article>
    );
}
