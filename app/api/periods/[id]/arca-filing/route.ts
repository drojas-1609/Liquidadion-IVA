import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ } from "@/lib/auth/roles";
import { filedDeclaration, filingStatus, releaseSubmission, startFiling, startReceipts } from "@/lib/arca-sync/filing";

type Context = { params: Promise<{ id: string }> };

// GET: estado de la última carga del Libro IVA en ARCA. Con ?screenshot=<id>, la captura de esa corrida; con
// ?receipt=<tipo>, el PDF que entregó ARCA; con ?declared=1, los saldos presentados para el control del cierre.
export const GET = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requirePeriodAccess(profileId, id, ROLES_READ);
    const query = new URL(request.url).searchParams;
    if (query.has("declared")) return NextResponse.json({ declared: await filedDeclaration({ organizationId, periodId: id }) }, { headers: { "Cache-Control": "private, no-store" } });
    const kind = query.get("receipt");
    if (kind !== null) {
        const receipt = await prisma.arcaFilingReceipt.findUnique({
            where: { periodId_organizationId_kind: { periodId: id, organizationId, kind } }, select: { content: true, period: { select: { year: true, month: true } } },
        });
        if (!receipt) throw new NotFoundError();
        const name = { BOOK: "acuse-libro-iva", BOOKFORM: "formulario-2083", BOOKVIEW: "vista-previa-libro-iva", F2051: "acuse-declaracion-iva", FORM: "formulario-2051" }[kind];
        return new NextResponse(new Uint8Array(receipt.content), { headers: {
            "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}-${receipt.period.year}${String(receipt.period.month).padStart(2, "0")}.pdf"`,
            "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        } });
    }
    const screenshot = query.get("screenshot");
    if (screenshot === null) return NextResponse.json(await filingStatus({ organizationId, periodId: id }));
    const run = await prisma.arcaFilingRun.findFirst({ where: { id: screenshot, organizationId, periodId: id }, select: { screenshot: true } });
    if (!run?.screenshot) throw new NotFoundError();
    return new NextResponse(new Uint8Array(run.screenshot), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});

// POST: carga el período en el borrador de ARCA. Sólo con una confirmación explícita presenta el Libro IVA y la declaración. Sólo OWNER/ADMIN.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    // Sin cuerpo: cargar y comparar. Con `receipts`: bajar los comprobantes de lo ya presentado. Con `notSubmitted`: liberar una presentación que ARCA no recibió. Con otro cuerpo: presentar, sólo con la confirmación completa.
    const text = await request.text();
    let confirmed: Parameters<typeof startFiling>[3];
    if (text) {
        const body = (() => { try { return JSON.parse(text); } catch { return null; } })();
        if (body?.receipts === true) {
            await startReceipts({ organizationId, periodId: id }, period.clientId, profileId);
            return NextResponse.json(await filingStatus({ organizationId, periodId: id }), { status: 202 });
        }
        if (body?.notSubmitted === true) {
            await releaseSubmission({ organizationId, periodId: id }, profileId);
            return NextResponse.json(await filingStatus({ organizationId, periodId: id }));
        }
        const target = body?.submit === "IVA" ? "BOOK" : body?.submit === "F2051" ? "F2051" : null;
        if (!target || body.confirmed !== true || typeof body.contentHash !== "string" || !body.contentHash)
            throw new ValidationError("Falta confirmar la presentación del IVA.", "confirmed");
        confirmed = { target, contentHash: body.contentHash };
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
