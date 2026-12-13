import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { loadEeccData, readinessFor, saveCorporate } from "@/lib/eecc/service";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/clients/[id]/eecc?fiscalYearId= — datos para los EECC (sociedad,
// socios, administradores, actas, capital, aportes, préstamos, ejercicios) y
// la INFORMACIÓN FALTANTE del ejercicio pedido (o del último).
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const fiscalYearId = new URL(request.url).searchParams.get("fiscalYearId");
    const data = await loadEeccData(prisma, organizationId, id);
    const missing = await readinessFor(prisma, data, organizationId, id, fiscalYearId);
    return NextResponse.json({ ...data, missing });
});

// PUT /api/clients/[id]/eecc — datos societarios (carátula y «Datos de la entidad»).
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    const saved = await prisma.$transaction((tx) => saveCorporate(tx, { organizationId, clientId: id, profileId }, body));
    return NextResponse.json(saved);
});
