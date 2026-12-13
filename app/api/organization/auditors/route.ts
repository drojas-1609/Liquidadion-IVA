import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_CONFIG, ROLES_READ } from "@/lib/auth/roles";
import { createAuditor, listAuditors } from "@/lib/eecc/auditors";

// GET /api/organization/auditors — contadores del estudio que firman informes de auditoría.
export const GET = withApiAuthz(async () => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json({ auditors: await listAuditors(prisma, organizationId) });
});

// POST — alta (propietario o administrador).
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CONFIG, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    const row = await prisma.$transaction((tx) => createAuditor(tx, organizationId, profileId, body));
    return NextResponse.json(row, { status: 201 });
});
