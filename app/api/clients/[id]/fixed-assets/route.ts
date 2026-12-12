import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { createFixedAsset, listFixedAssets } from "@/lib/eecc/fixed-assets-service";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/clients/[id]/fixed-assets — registro de bienes de uso e intangibles y cuentas imputables del plan.
export const GET = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => listFixedAssets(tx, { organizationId, clientId: id }), { timeout: 30_000, maxWait: 5_000 }));
});

// POST — alta de un bien.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    return NextResponse.json(await prisma.$transaction((tx) => createFixedAsset(tx, { organizationId, clientId: id, profileId }, body), { timeout: 30_000, maxWait: 5_000 }), { status: 201 });
});
