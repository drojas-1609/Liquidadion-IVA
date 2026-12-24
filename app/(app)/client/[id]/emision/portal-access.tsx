"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { PortalView } from "@/lib/billing-portal";

const NOT_SENT = { FAILED: "No se pudo enviar el correo. Esperá un minuto y reenvialo.", NOT_CONFIGURED: "El envío de invitaciones no está configurado acá: el correo no salió.", BLOCKED_RECIPIENT: "Ese correo no está habilitado para recibir invitaciones: no salió." } as const;

/** El cliente entra con su correo y emite él mismo. Sólo ve sus comprobantes. */
export function PortalAccess({ clientId, initial, canManage, enabled, hasProducts }: { clientId: string; initial: PortalView; canManage: boolean; enabled: boolean; hasProducts: boolean }) {
    const router = useRouter();
    const [portal, setPortal] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);

    async function send(method: "POST" | "DELETE", email?: string) {
        setBusy(true); setMessage(null);
        const response = await fetch(`/api/clients/${clientId}/portal`, { method, ...(email ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) } : {}) }).catch(() => null), data = await response?.json().catch(() => null);
        if (response?.ok) {
            setPortal(data.portal); router.refresh();
            if (method === "POST") setMessage(data.delivery === "SENT" ? { tone: "status", text: `Invitación enviada a ${data.portal.email}. Pedile que mire también en spam.` } : { tone: "alert", text: NOT_SENT[data.delivery as keyof typeof NOT_SENT] ?? NOT_SENT.FAILED });
        } else setMessage({ tone: "alert", text: data?.error?.message ?? "No se pudo completar. Probá de nuevo." });
        setBusy(false);
    }
    const until = portal.expiresAt && new Date(portal.expiresAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });

    return (
        <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
            <h2 style={{ fontSize: "1.25rem" }}>Acceso del cliente</h2>
            <p className="muted">El cliente entra con su correo y emite él mismo, con los productos y servicios que cargues acá. Sólo ve sus comprobantes: nada de impuestos ni contabilidad.</p>
            <p role="status"><strong>{portal.state === "ACTIVE" ? `Con acceso${portal.email ? `: ${portal.email}` : ""}` : portal.state === "INVITED" ? `Invitación pendiente: ${portal.email}` : portal.state === "EXPIRED" ? `Invitación vencida: ${portal.email}` : "Sin acceso"}</strong>
                {portal.state === "INVITED" && <small className="muted"> · {portal.sent ? `vence el ${until}` : "el correo todavía no salió"}</small>}</p>
            {(!enabled || !hasProducts) && <p>Para que pueda emitir falta {[!enabled && "activar la emisión", !hasProducts && "cargar sus productos o servicios"].filter(Boolean).join(" y ")}.</p>}
            {canManage && portal.state !== "ACTIVE" && <form style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "end" }} onSubmit={(e: FormEvent<HTMLFormElement>) => { e.preventDefault(); void send("POST", String(new FormData(e.currentTarget).get("email"))); }}>
                <label className="field"><span>Correo del cliente</span><input className="input" type="email" name="email" required maxLength={254} defaultValue={portal.email ?? ""} /></label>
                <button className="btn btn-primary" disabled={busy}>{busy ? "Enviando…" : portal.state === "NONE" ? "Invitar" : "Reenviar invitación"}</button>
            </form>}
            {canManage && portal.state !== "NONE" && <div><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (window.confirm(portal.state === "ACTIVE" ? "¿Quitarle el acceso? Deja de poder entrar en el momento. Lo que emitió queda." : "¿Anular la invitación?")) void send("DELETE"); }}>{portal.state === "ACTIVE" ? "Quitar acceso" : "Anular invitación"}</button></div>}
            {message && <p role={message.tone} className={message.tone === "alert" ? "text-error" : undefined}>{message.text}</p>}
        </section>
    );
}
