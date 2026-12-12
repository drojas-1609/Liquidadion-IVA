import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { saveFiscalYearEecc } from "@/lib/eecc/service";

type Ctx = { params: Promise<{ id: string; fyId: string }> };

// PUT /api/clients/[id]/fiscal-years/[fyId]/eecc { number, entitySize, entitySizeBasis }
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    const r = await prisma.$transaction((tx) => saveFiscalYearEecc(tx, { organizationId, clientId: id, profileId }, fyId, body));
    return NextResponse.json(r);
});
