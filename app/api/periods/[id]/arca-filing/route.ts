import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ } from "@/lib/auth/roles";
import { filingStatus, reviewLoadedBook, startFiling } from "@/lib/arca-sync/filing";

type Context = { params: Promise<{ id: string }> };

// GET: estado de la última carga del Libro IVA en ARCA. Con ?screenshot=<id>, la captura de esa corrida.
export const GET = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    if (new URL(request.url).searchParams.get("review") === "book") {
        const { organizationId } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
        return NextResponse.json(await reviewLoadedBook({ organizationId, periodId: id }), { headers: { "Cache-Control": "private, no-store" } });
    }
    const { organizationId } = await requirePeriodAccess(profileId, id, ROLES_READ);
    const screenshot = new URL(request.url).searchParams.get("screenshot");
    if (screenshot === null) return NextResponse.json(await filingStatus({ organizationId, periodId: id }));
    const run = await prisma.arcaFilingRun.findFirst({ where: { id: screenshot, organizationId, periodId: id }, select: { screenshot: true } });
    if (!run?.screenshot) throw new NotFoundError();
    return new NextResponse(new Uint8Array(run.screenshot), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});

// POST: carga el período en el borrador de ARCA. Sólo con una confirmación explícita presenta el Libro IVA. Sólo OWNER/ADMIN.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    // Sin cuerpo: cargar sin presentar. Con cuerpo: presentar el Libro, sólo con la confirmación completa.
    const text = await request.text();
    let confirmed: { runId: string; contentHash: string } | undefined;
    if (text) {
        const body = (() => { try { return JSON.parse(text); } catch { return null; } })();
        if (body?.submit !== "BOOK" || body.confirmed !== true || typeof body.runId !== "string" || typeof body.contentHash !== "string")
            throw new ValidationError("Falta confirmar la presentación del Libro IVA.", "confirmed");
        confirmed = { runId: body.runId, contentHash: body.contentHash };
    }
    await startFiling({ organizationId, periodId: id }, period.clientId, profileId, confirmed);
    return NextResponse.json(await filingStatus({ organizationId, periodId: id }), { status: 202 });
});

export const PATCH = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    const body = await request.json().catch(() => null);
    if (typeof body?.enabled !== "boolean") throw new ValidationError("Indicá si habilitás la presentación automática.", "enabled");
    const enabled: boolean = body.enabled;
    await prisma.$transaction(async tx => {
        const changed = await tx.client.updateMany({ where: { id: period.clientId, organizationId, arcaSubmissionEnabled: !enabled },
            data: { arcaSubmissionEnabled: enabled } });
        if (changed.count) await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "vat.filing.configure",
            targetType: "Client", targetId: period.clientId, metadata: { enabled } });
    });
    return NextResponse.json({ enabled }, { headers: { "Cache-Control": "no-store" } });
});
