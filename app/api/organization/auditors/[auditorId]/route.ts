import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_CONFIG } from "@/lib/auth/roles";
import { updateAuditor } from "@/lib/eecc/auditors";

type Ctx = { params: Promise<{ auditorId: string }> };

// PUT /api/organization/auditors/[auditorId] — modificación o baja lógica (active: false).
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { auditorId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CONFIG, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    await prisma.$transaction((tx) => updateAuditor(tx, organizationId, profileId, auditorId, body));
    return NextResponse.json({ ok: true });
});
