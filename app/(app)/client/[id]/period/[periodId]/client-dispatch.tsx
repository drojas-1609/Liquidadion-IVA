"use client";

import { useEffect, useState } from "react";

type Last = { status: string; results: Array<{ channel: string; ok: boolean; detail: string }>; createdAt: string } | null;
type Draft = { subject: string; message: string; attached: string[]; missing: string[]; digest: string };

/** Aviso al cliente de una declaración presentada: muestra el mensaje y, al confirmarlo, lo deja listo para Dero Gestión. */
export function ClientDispatch({ periodId, tax }: { periodId: string; tax: "IVA" | "IIBB" }) {
    const url = `/api/periods/${encodeURIComponent(periodId)}/client-dispatch?tax=${tax}`;
    const [state, setState] = useState<{ enabled: boolean; last: Last } | null>(null);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [files, setFiles] = useState<File[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const last = state?.last ?? null, open = last?.status === "PENDING" || last?.status === "TAKEN";

    useEffect(() => {
        let live = true;
        const read = async () => {
            const response = await fetch(url, { cache: "no-store" }).catch(() => null);
            if (live && response?.ok) setState(await response.json());
        };
        void read();
        const timer = open ? setInterval(read, 10_000) : undefined;
        return () => { live = false; clearInterval(timer); };
    }, [url, open]);

    async function call(method: string, suffix: string, done: (body: never) => void) {
        setBusy(true);
        setError("");
        const form = new FormData();
        files.forEach((file) => form.append("pdf", file));
        const response = await fetch(url + suffix, { method, ...(method === "POST" && files.length > 0 && { body: form }) }).catch(() => null);
        const body = await response?.json().catch(() => null);
        if (response?.ok) done(body as never);
        else setError(body?.error?.message ?? "No se pudo completar. Volvé a intentar.");
        setBusy(false);
    }
    const sent = (body: { enabled: boolean; last: Last }) => { setState(body); setDraft(null); };

    if (!state) return null;
    if (!state.enabled) return <p className="muted">El envío con Dero Gestión no está configurado para este estudio.</p>;
    return (
        <div className="stack">
            <p>Dero Gestión le manda al cliente un mail y un WhatsApp con el resultado y los comprobantes. La Mac del estudio tiene que estar encendida.</p>
            {!open && <label className="stack">{tax === "IIBB" ? "PDF de la declaración presentada" : "Si la presentaste a mano, elegí el formulario y los acuses en PDF (hasta 5)"}
                <input type="file" accept=".pdf" multiple={tax === "IVA"} disabled={busy} onChange={(e) => { setFiles([...e.target.files ?? []]); setDraft(null); setError(""); }} /></label>}
            {!open && !draft && <div><button type="button" className="btn btn-primary" disabled={busy || (tax === "IIBB" && !files.length)} onClick={() => void call("POST", "", setDraft)}>{last ? "Enviar otra vez" : "Enviar al cliente"}</button></div>}
            {draft && <div role="group" aria-label="Confirmar el envío" className="stack">
                <p><strong>{draft.subject}</strong></p>
                <p className="callout" style={{ whiteSpace: "pre-wrap" }}>{draft.message}</p>
                <p className="muted">Se adjunta: {draft.attached.join(", ")}.{draft.missing.length > 0 && ` No está descargado y no se adjunta: ${draft.missing.join(", ")}.`}</p>
                {last?.results.some((r) => r.ok) && <p role="note" className="callout callout-warning">Ya hubo un envío de este período: el cliente puede recibirlo dos veces.</p>}
                <div className="toolbar">
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void call("POST", `&digest=${draft.digest}${last ? "&again=1" : ""}`, sent)}>Sí, enviar</button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setDraft(null)}>Cancelar</button>
                </div>
            </div>}
            {error && <p role="alert" className="callout callout-error">{error}</p>}
            <div aria-live="polite" className="stack">
                {last?.status === "PENDING" && <>
                    <p>Esperando a que Dero Gestión lo retire…</p>
                    <div><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void call("DELETE", "", sent)}>Cancelar el envío</button></div>
                </>}
                {last?.status === "TAKEN" && <p>Dero Gestión lo está enviando. El WhatsApp sale en el horario configurado.</p>}
                {last?.status === "DONE" && <p className="muted">Último envío: {new Date(last.createdAt).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}.</p>}
                {last && last.results.map((r) => <p key={r.channel} role={r.ok ? undefined : "alert"} className={`callout ${r.ok ? "callout-success" : "callout-error"}`}>{r.channel === "mail" ? "Mail" : "WhatsApp"}: {r.ok ? "enviado a" : "no se envió."} {r.detail}</p>)}
            </div>
        </div>
    );
}
