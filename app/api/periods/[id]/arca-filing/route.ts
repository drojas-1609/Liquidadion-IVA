import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { NotFoundError } from "@/lib/auth/errors";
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

// POST: carga el período en el borrador de ARCA, hasta la vista previa. No presenta. Sólo OWNER/ADMIN.
export const POST = withApiAuthz(async (_request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    await startFiling({ organizationId, periodId: id }, period.clientId, profileId);
    return NextResponse.json(await filingStatus({ organizationId, periodId: id }), { status: 202 });
});
