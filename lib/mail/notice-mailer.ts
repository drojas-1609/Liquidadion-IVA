import "server-only";

/**
 * Envío de avisos del sistema por correo (p. ej. la reapertura de un ejercicio
 * al contador firmante), por la API HTTP de Resend.
 *
 * Configuración (sólo en el servidor; nunca va al bundle ni a una respuesta):
 * - NOTICE_EMAIL_API_KEY: clave de la API del proveedor.
 * - NOTICE_EMAIL_FROM: remitente verificado («Estudio <avisos@dominio>»).
 * - NOTICE_EMAIL_ALLOWLIST: GUARDA DE DESTINATARIOS en todos los entornos,
 *   como en las invitaciones (lib/users/invitation-mailer.ts): lista separada
 *   por comas, admite `*` (p. ej. `*@estudio.com.ar`). Sin lista no se envía.
 *
 * Nunca se registra el destinatario, el cuerpo ni la respuesta del proveedor.
 */

export type NoticeStatus = "SENT" | "NOT_CONFIGURED" | "BLOCKED_RECIPIENT" | "FAILED";

export interface Notice { to: string; subject: string; text: string }

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean }>;

const globToRegExp = (glob: string) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^@\\s]*")}$`, "i");

/** `true` si se puede avisar a `email` (está en NOTICE_EMAIL_ALLOWLIST). */
export function noticeRecipientAllowed(email: string, env: Env = process.env): boolean {
    const list = (env.NOTICE_EMAIL_ALLOWLIST ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return list.length > 0 && list.some((g) => globToRegExp(g).test(email));
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendNotice(n: Notice, env: Env = process.env, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<NoticeStatus> {
    const key = env.NOTICE_EMAIL_API_KEY?.trim(), from = env.NOTICE_EMAIL_FROM?.trim();
    if (!key || !from) return "NOT_CONFIGURED";
    if (!noticeRecipientAllowed(n.to, env)) return "BLOCKED_RECIPIENT";
    try {
        const res = await fetchImpl("https://api.resend.com/emails", {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ from, to: [n.to], subject: n.subject, text: n.text, html: `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(n.text)}</pre>` }),
            signal: AbortSignal.timeout(10_000),
        });
        return res.ok ? "SENT" : "FAILED";
    } catch {
        return "FAILED";
    }
}
