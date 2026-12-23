"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { MailboxView } from "@/lib/client-mail";

/** Gmail del cliente: el estudio le pasa un enlace y lo vincula él mismo. */
export function Mailbox({ clientId, initial, canManage }: { clientId: string; initial: MailboxView; canManage: boolean }) {
    const router = useRouter();
    const [box, setBox] = useState(initial);
    const [link, setLink] = useState("");
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const [busy, setBusy] = useState(false);

    async function send(method: "POST" | "DELETE") {
        setBusy(true); setMessage(null);
        const response = await fetch(`/api/clients/${clientId}/mailbox`, { method }).catch(() => null), data = await response?.json().catch(() => null);
        if (response?.ok) { setBox(data.mailbox); setLink(data.link ?? ""); router.refresh(); }
        else setMessage({ tone: "alert", text: data?.error?.message ?? "No se pudo completar. Probá de nuevo." });
        setBusy(false);
    }
    const copy = () => navigator.clipboard.writeText(link).then(() => setMessage({ tone: "status", text: "Enlace copiado." }), () => setMessage({ tone: "alert", text: "No se pudo copiar: seleccionalo y copialo a mano." }));

    return (
        <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 style={{ fontSize: "1.25rem" }}>Gmail del cliente</h2>
            <p className="muted">Los comprobantes se envían desde la dirección del cliente. La vincula él mismo con un enlace; la app sólo puede enviar, no leer sus mails.</p>
            <p role="status"><strong>{box.email ? `Vinculado: ${box.email}` : "Sin vincular"}</strong>
                {box.inviteExpiresAt && <small className="muted"> · enlace pendiente, vence el {new Date(box.inviteExpiresAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })}</small>}</p>
            {!box.configured && <p>Falta conectar la app con Google. Hasta entonces no se pueden crear enlaces.</p>}
            {link && <div className="stack">
                <label className="field"><span>Enlace para el cliente (sirve una vez, durante 7 días)</span><input className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></label>
                <p className="muted">Mandáselo sólo al cliente: quien lo abra puede vincular su propia cuenta. Se ve una sola vez.</p>
                <div><button type="button" className="btn btn-secondary" onClick={() => void copy()}>Copiar enlace</button></div>
            </div>}
            {canManage && <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
                {box.configured && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send("POST")}>{box.email ? "Crear enlace para cambiar la cuenta" : box.inviteExpiresAt ? "Crear otro enlace" : "Crear enlace"}</button>}
                {(box.email || box.inviteExpiresAt) && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (window.confirm(box.email ? `¿Desvincular ${box.email}?` : "¿Anular el enlace?")) void send("DELETE"); }}>{box.email ? "Desvincular" : "Anular enlace"}</button>}
            </div>}
            {message && <p role={message.tone} className={message.tone === "alert" ? "text-error" : undefined}>{message.text}</p>}
        </section>
    );
}
