import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ValidationError } from "@/lib/auth/errors";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_CONFIG, ROLES_READ } from "@/lib/auth/roles";
import { acceptIndexRevision, loadIndexOverview, runIndexImport } from "@/lib/eecc/facpce-index-service";

export const maxDuration = 60;

// GET /api/facpce-index — serie de índices FACPCE cargada y estado de la última lectura.
export const GET = withApiAuthz(async () => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await loadIndexOverview(prisma), { headers: { "Cache-Control": "no-store" } });
});

// POST { action: "refresh" } — busca ahora la planilla de FACPCE (propietario o administrador).
// POST { action: "accept", month } — acepta el valor revisado que FACPCE publica para un mes ya cargado.
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CONFIG, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request) as { action?: unknown };
    const actor = { profileId, organizationId };
    if (body?.action === "refresh") {
        const r = await runIndexImport(prisma, { trigger: "MANUAL", actor });
        return NextResponse.json(r, { status: r.status === "OK" ? 200 : 502 });
    }
    if (body?.action === "accept") return NextResponse.json(await prisma.$transaction((tx) => acceptIndexRevision(tx, actor, body)));
    throw new ValidationError("acción inválida", "action");
});
