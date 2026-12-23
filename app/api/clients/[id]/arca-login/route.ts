import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { recordAudit } from "@/lib/auth/audit";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ForbiddenError, isAuthError } from "@/lib/auth/errors";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_ARCA_LOGIN } from "@/lib/auth/roles";
import { credentialKey, openCredential, type FiscalCredential } from "@/lib/arca-sync/credential-crypto";
import { ARCA_LOGIN, portalPass, type PassError } from "@/lib/arca-sync/portal-pass";
import { escapeXml } from "@/lib/arca-padron/xml";

export const maxDuration = 26;

const MESSAGES: Record<PassError | "MISSING", string> = {
    REJECTED: "ARCA rechazó la clave guardada. No se vuelve a probar con la misma clave, para que ARCA no la bloquee: actualizala en la ficha del cliente.",
    CHANGE: "ARCA pide cambiar la clave de este cliente. Entrá a mano, cambiala y después actualizala en la ficha.",
    VERIFICATION: "ARCA pide una verificación adicional. Entrá a mano.",
    UNAVAILABLE: "No se pudo entrar a ARCA. Volvé a probar en unos minutos o entrá a mano.",
    MISSING: "Este cliente no tiene una clave de ARCA que se pueda usar. Cargala en su ficha.",
};

const page = (title: string, body: string, status = 200) => new NextResponse(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body style="font:16px system-ui;margin:3rem auto;max-width:34rem;padding:0 1rem">${body}</body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
);
const failed = (message: string, status: number) => page("Ingreso a ARCA", `<h1>Ingreso a ARCA</h1><p>${escapeXml(message)}</p><p><a href="${ARCA_LOGIN}" rel="noreferrer">Entrar a mano en ARCA</a></p>`, status);

// POST /api/clients/[id]/arca-login — abre ARCA con la clave guardada del cliente. Lo envía un formulario a una pestaña
// nueva y responde una página: con el pase del portal, que se manda solo a ARCA, o con el motivo. La clave no sale del servidor.
export const POST = withApiAuthz(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
    try {
        const { id } = await ctx.params;
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_ARCA_LOGIN, { module: MODULES_CLIENT_DIRECTORY });
        // Otro sitio no puede disparar el ingreso desde el navegador de una persona del estudio.
        const site = request.headers.get("sec-fetch-site");
        if (site && site !== "same-origin") throw new ForbiddenError();
        const stored = await prisma.arcaClientCredential.findUnique({ where: { clientId_organizationId: { clientId: id, organizationId } }, select: { targetCuit: true, envelope: true } });
        const key = credentialKey(), targetCuit = client.cuit.replace(/\D/g, "");
        let credential: FiscalCredential | null = null;
        if (stored && key && stored.targetCuit === targetCuit) try { credential = openCredential(stored.envelope, { clientId: id, organizationId, targetCuit }, key); } catch { /* clave ilegible: se informa como faltante */ }
        if (!stored || !credential) return failed(MESSAGES.MISSING, 409);

        const target = { organizationId, action: "client.arca_login" as const, targetType: "Client", targetId: id };
        // Huella del sobre cifrado: distingue si la clave cambió desde el rechazo, sin decir nada de ella.
        const envelope = createHash("sha256").update(stored.envelope).digest("hex").slice(0, 16);
        const last = await prisma.auditLog.findFirst({ where: { ...target, NOT: { metadata: { path: ["status"], equals: "UNAVAILABLE" } } }, orderBy: { createdAt: "desc" }, select: { metadata: true } });
        const previous = last?.metadata as { status?: string; envelope?: string } | undefined;
        if (previous?.status === "REJECTED" && previous.envelope === envelope) return failed(MESSAGES.REJECTED, 409);

        const pass = await portalPass(credential).catch((error) => {
            console.warn(`[arca-login] error=${error instanceof Error ? error.name : "unknown"}`);
            return { ok: false as const, error: "UNAVAILABLE" as const };
        });
        await recordAudit(prisma, { ...target, actorProfileId: profileId, metadata: { status: pass.ok ? "OK" : pass.error, envelope } });
        if (!pass.ok) return failed(MESSAGES[pass.error], 502);
        return page("Entrando a ARCA…", `<form method="post" action="${escapeXml(pass.action)}">${pass.fields.map(([name, value]) => `<input type="hidden" name="${escapeXml(name)}" value="${escapeXml(value)}">`).join("")}<p>Entrando a ARCA…</p><noscript><button>Continuar</button></noscript></form><script>document.forms[0].submit()</script>`);
    } catch (error) {
        if (isAuthError(error)) return failed(error.message, error.status);
        throw error;
    }
});
