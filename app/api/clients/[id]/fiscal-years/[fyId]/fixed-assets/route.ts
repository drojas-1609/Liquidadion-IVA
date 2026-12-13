import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { computeAndSaveDepreciation, loadDepreciation, postDepreciation, unpostDepreciation } from "@/lib/eecc/fixed-assets-service";
import { fixedAssetsWorkbook } from "@/lib/eecc/fixed-assets-export";

type Ctx = { params: Promise<{ id: string; fyId: string }> };

// GET /api/clients/[id]/fiscal-years/[fyId]/fixed-assets — Anexos I y II y amortizaciones; ?format=xlsx descarga el papel de trabajo.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const view = await prisma.$transaction((tx) => loadDepreciation(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
    if (new URL(request.url).searchParams.get("format") !== "xlsx") return NextResponse.json(view);
    // El papel guardado si está al día; si no, el cálculo actual.
    const paper = view.saved && !view.saved.stale ? view.saved.paper : view.current;
    const client = await prisma.client.findFirst({ where: { id, organizationId }, select: { name: true } });
    const buf = fixedAssetsWorkbook(paper, { client: client?.name ?? "", fiscalYear: view.fiscalYear.name, startDate: view.fiscalYear.startDate, endDate: view.fiscalYear.endDate }, view.accountLabels);
    return new NextResponse(new Uint8Array(buf), {
        headers: {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="bienes-de-uso-${view.fiscalYear.endDate}.xlsx"`,
            "Cache-Control": "no-store",
        },
    });
});

// POST { action: "compute" } | { action: "post" }
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("datos inválidos", "action");
    const s = { organizationId, clientId: id, profileId };
    switch (b.action) {
        case "compute": return NextResponse.json(await prisma.$transaction((tx) => computeAndSaveDepreciation(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        case "post": return NextResponse.json(await prisma.$transaction((tx) => postDepreciation(tx, s, fyId), { timeout: 30_000, maxWait: 5_000 }));
        default: throw new ValidationError("acción inválida", "action");
    }
});

// DELETE — quita el asiento de amortizaciones registrado (el papel queda como propuesto).
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => unpostDepreciation(tx, { organizationId, clientId: id, profileId }, fyId), { timeout: 30_000, maxWait: 5_000 }));
});
