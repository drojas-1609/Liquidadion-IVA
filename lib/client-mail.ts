import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { issuedForPdf } from "./arca-billing/issue";
import { renderVoucherPdf, voucherPdfName } from "./arca-billing/voucher-pdf";
import { recordAudit } from "./auth/audit";
import { ConflictError, NotFoundError, ValidationError } from "./auth/errors";
import { driveTokenKey, openToken, sealToken } from "./drive/backup-service";
import { accountEmail, authUrl, exchangeCode, refreshAccessToken } from "./drive/google";
import prisma from "./prisma";

/** Gmail de cada cliente: lo vincula él mismo con un enlace y sólo sirve para enviar sus comprobantes. */
export const SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const SCOPES = ["openid", "email", SEND_SCOPE];
const INVITE_MS = 7 * 86_400_000;
export const CALLBACK_PATH = "/api/vincular-gmail/callback";

type Scope = { organizationId: string; clientId: string };
const keyOf = ({ organizationId, clientId }: Scope) => ({ clientId_organizationId: { clientId, organizationId } });
/** El token queda atado al cliente: copiado a otra fila no se puede abrir. */
const aad = (s: Scope) => `gmail:${s.organizationId}:${s.clientId}`;
const sha = (token: string) => createHash("sha256").update(token).digest("hex");

export function mailConfig() {
    const clientId = process.env.GOOGLE_MAIL_CLIENT_ID?.trim(), clientSecret = process.env.GOOGLE_MAIL_CLIENT_SECRET?.trim(), key = driveTokenKey();
    return clientId && clientSecret && key ? { clientId, clientSecret, key } : null;
}
function requireConfig() {
    const config = mailConfig();
    if (!config) throw new ConflictError("El envío por Gmail todavía no está configurado en la app.");
    return config;
}

export interface MailboxView { configured: boolean; email: string | null; inviteExpiresAt: string | null }
export async function mailboxView(scope: Scope): Promise<MailboxView> {
    const box = await prisma.clientMailbox.findUnique({ where: keyOf(scope) });
    const pending = box?.inviteHash && box.inviteExpiresAt && box.inviteExpiresAt > new Date();
    return { configured: !!mailConfig(), email: box?.tokenSealed ? box.email : null, inviteExpiresAt: pending ? box.inviteExpiresAt!.toISOString() : null };
}

/** Enlace de un solo uso para que el cliente vincule su Gmail. Uno nuevo anula el anterior; lo ya vinculado sigue hasta que acepte. */
export async function createInvite(scope: Scope, profileId: string, origin: string) {
    requireConfig();
    const token = randomBytes(32).toString("base64url");
    const data = { inviteHash: sha(token), inviteExpiresAt: new Date(Date.now() + INVITE_MS), createdById: profileId };
    await prisma.$transaction(async (tx) => {
        await tx.clientMailbox.upsert({ where: keyOf(scope), create: { ...scope, ...data }, update: data });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "client.mailbox", targetType: "Client", targetId: scope.clientId, metadata: { change: "invite" } });
    });
    // Después de «#»: el navegador no lo manda al servidor y no queda en los registros.
    return `${origin}/vincular-gmail#${token}`;
}

async function openInvite(token: string | null | undefined) {
    const box = token && /^[\w-]{43}$/.test(token)
        ? await prisma.clientMailbox.findFirst({ where: { inviteHash: sha(token), inviteExpiresAt: { gt: new Date() } }, include: { client: { select: { name: true } } } }) : null;
    if (!box) throw new NotFoundError();
    return box;
}
export const inviteInfo = async (token: string | null) => ({ client: (await openInvite(token)).client.name });

/** Dirección de Google para que el cliente acepte. */
export async function startLink(token: string | null, origin: string, state: string) {
    await openInvite(token);
    return authUrl(requireConfig().clientId, origin + CALLBACK_PATH, state, SCOPES);
}

export type LinkResult = "ok" | "enlace" | "permiso" | "google";
export async function finishLink(token: string, code: string, origin: string): Promise<LinkResult> {
    const config = requireConfig();
    const box = await openInvite(token).catch(() => null);
    if (!box) return "enlace";
    const scope = { organizationId: box.organizationId, clientId: box.clientId };
    let refresh: string, email: string | null;
    try {
        const tokens = await exchangeCode(config, code, origin + CALLBACK_PATH);
        // Google deja destildar permisos: sin el de enviar, la vinculación no sirve.
        if (!tokens.scope?.split(" ").includes(SEND_SCOPE)) return "permiso";
        email = await accountEmail(tokens.access_token);
        if (!tokens.refresh_token || !email) return "google";
        refresh = tokens.refresh_token;
    } catch { return "google"; }
    return prisma.$transaction(async (tx) => {
        const { count } = await tx.clientMailbox.updateMany({
            where: { ...scope, inviteHash: box.inviteHash, inviteExpiresAt: { gt: new Date() } },
            data: { email, tokenSealed: sealToken(refresh, aad(scope), config.key), connectedAt: new Date(), inviteHash: null, inviteExpiresAt: null },
        });
        if (!count) return "enlace";
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: box.createdById, action: "client.mailbox", targetType: "Client", targetId: scope.clientId, metadata: { change: "connected" } });
        return "ok";
    });
}

/** Borra el permiso acá y le avisa a Google. También anula un enlace pendiente. */
export async function unlinkMailbox(scope: Scope, profileId: string) {
    const box = await prisma.clientMailbox.findUnique({ where: keyOf(scope) });
    if (!box) return;
    await prisma.$transaction(async (tx) => {
        await tx.clientMailbox.delete({ where: keyOf(scope) });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "client.mailbox", targetType: "Client", targetId: scope.clientId, metadata: { change: "disconnected" } });
    });
    const key = driveTokenKey();
    if (box.tokenSealed && key) await (async () => fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST", body: new URLSearchParams({ token: openToken(box.tokenSealed!, aad(scope), key) }), signal: AbortSignal.timeout(5000),
    }))().catch(() => {});
}

/** Texto de un encabezado en UTF-8, en tramos de hasta 75 caracteres (RFC 2047). */
export function headerText(text: string) {
    const parts: string[] = [""];
    for (const char of text.replace(/[\r\n]+/g, " ")) {
        if (Buffer.byteLength(parts[parts.length - 1] + char) > 45) parts.push("");
        parts[parts.length - 1] += char;
    }
    return parts.map((p) => `=?UTF-8?B?${Buffer.from(p).toString("base64")}?=`).join("\r\n ");
}

const base64Lines = (data: Uint8Array | string) => Buffer.from(data as string).toString("base64").replace(/.{76}(?=.)/g, "$&\r\n");

export function mimeMessage(m: { fromName: string; from: string; to: string; subject: string; text: string; fileName: string; pdf: Uint8Array }) {
    const boundary = `dero-${randomUUID()}`;
    return [
        `From: ${headerText(m.fromName)} <${m.from}>`, `To: ${m.to}`, `Subject: ${headerText(m.subject)}`, "MIME-Version: 1.0",
        `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
        `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", base64Lines(m.text),
        `--${boundary}`, `Content-Type: application/pdf; name="${m.fileName}"`, `Content-Disposition: attachment; filename="${m.fileName}"`, "Content-Transfer-Encoding: base64", "", base64Lines(m.pdf),
        `--${boundary}--`, "",
    ].join("\r\n");
}

const KIND = { FACTURA: "Factura", DEBITO: "Nota de débito", CREDITO: "Nota de crédito" } as const;
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const RELINK = "El Gmail del cliente ya no está vinculado. Mandale un enlace nuevo.";

/** Envía un comprobante autorizado desde el Gmail del cliente. Un corte queda «sin confirmar»: nunca se reintenta solo. */
export async function sendVoucherEmail(scope: Scope, profileId: string, voucherId: string, body: { id?: unknown; to?: unknown; message?: unknown }) {
    const config = requireConfig();
    const id = typeof body.id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(body.id) ? body.id : null;
    const to = typeof body.to === "string" ? body.to.trim() : "", text = typeof body.message === "string" ? body.message.trim() : "";
    if (!id) throw new ValidationError("Recargá la página y volvé a intentar.", "id");
    if (to.length > 254 || !ADDRESS.test(to)) throw new ValidationError("Revisá la dirección de mail.", "to");
    if (!text || text.length > 2000) throw new ValidationError("Escribí un mensaje de hasta 2.000 caracteres.", "message");
    const { voucher, auth, print, environment } = await issuedForPdf(scope, voucherId);
    if (environment !== "produccion") throw new ConflictError("Es un comprobante de prueba: no se envía.");
    const box = await prisma.clientMailbox.findUnique({ where: keyOf(scope) });
    if (!box?.tokenSealed || !box.email) throw new ConflictError(RELINK);
    const pdf = await renderVoucherPdf(voucher, auth, print, environment);
    try { await prisma.voucherEmail.create({ data: { id, voucherId, sender: box.email, recipient: to, createdById: profileId } }); }
    catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("Ese envío ya se pidió. Recargá la página para ver cómo terminó.");
        throw error;
    }
    const finish = (status: "SENT" | "FAILED") => prisma.$transaction(async (tx) => {
        await tx.voucherEmail.update({ where: { id }, data: { status } });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "billing.voucher_email", targetType: "Client", targetId: scope.clientId, metadata: { status } });
    });
    let access: string;
    try { access = await refreshAccessToken(config, openToken(box.tokenSealed, aad(scope), config.key)); }
    catch (error) {
        await finish("FAILED");
        if (!(error instanceof Error) || !error.message.includes("invalid_grant")) throw new ConflictError("No se pudo conectar con Google. No se envió nada: probá de nuevo en unos minutos.");
        // El cliente quitó el permiso o venció. Sólo si sigue siendo el mismo: pudo vincularse de nuevo recién.
        await prisma.clientMailbox.updateMany({ where: { ...scope, tokenSealed: box.tokenSealed }, data: { tokenSealed: null, email: null, connectedAt: null } });
        throw new ConflictError(RELINK);
    }
    const label = `${KIND[voucher.kind]} ${voucher.letter} ${String(voucher.point).padStart(5, "0")}-${String(auth.number).padStart(8, "0")}`;
    const raw = Buffer.from(mimeMessage({ fromName: print.name, from: box.email, to, subject: `${label} - ${print.name}`, text, fileName: voucherPdfName(voucher, auth), pdf })).toString("base64url");
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }), cache: "no-store", signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (response?.ok) return finish("SENT");
    // Sin respuesta o con un error de Google no se sabe si salió: queda «sin confirmar».
    if (!response || response.status >= 500) throw new ConflictError("Google no confirmó el envío. Antes de repetirlo, fijate en «Enviados» del Gmail del cliente.");
    await finish("FAILED");
    throw new ConflictError(response.status === 429 ? "Gmail llegó a su límite de envíos por ahora. No se envió: probá más tarde." : "Gmail rechazó el envío. No se envió nada.");
}
