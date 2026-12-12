import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { attributesFromRow, missingAttributes, suggestAttributes } from "@/lib/eecc/attributes";
import { applySuggestedAttributes, saveChartAttributes } from "@/lib/eecc/service";

type Ctx = { params: Promise<{ id: string }> };

// GET — cuentas imputables con sus atributos EECC, lo que falta y la sugerencia.
export const GET = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const rows = await prisma.chartAccount.findMany({ where: { clientId: id, organizationId }, orderBy: { code: "asc" } });
    const names = new Map(rows.map((r) => [r.code, r.name]));
    const accounts = rows.filter((r) => r.imputable).map((r) => {
        const attributes = attributesFromRow(r);
        return { id: r.id, code: r.code, name: r.name, active: r.active, attributes, missing: missingAttributes(attributes), suggestion: suggestAttributes(r, names) };
    });
    return NextResponse.json({ accounts });
});

// PUT { items: [{ accountId, attributes }] } — guarda atributos (lo editado por el estudio).
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    const r = await prisma.$transaction((tx) => saveChartAttributes(tx, { organizationId, clientId: id, profileId }, body));
    return NextResponse.json(r);
});

// POST — completa con la sugerencia las cuentas que todavía no tienen rubro (no pisa lo cargado).
export const POST = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const r = await prisma.$transaction((tx) => applySuggestedAttributes(tx, { organizationId, clientId: id, profileId }));
    return NextResponse.json(r);
});
