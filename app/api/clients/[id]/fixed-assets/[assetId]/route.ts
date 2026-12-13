import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { deleteFixedAsset, updateFixedAsset } from "@/lib/eecc/fixed-assets-service";

type Ctx = { params: Promise<{ id: string; assetId: string }> };

// PATCH /api/clients/[id]/fixed-assets/[assetId] — modifica el bien (datos completos).
export const PATCH = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, assetId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    return NextResponse.json(await prisma.$transaction((tx) => updateFixedAsset(tx, { organizationId, clientId: id, profileId }, assetId, body), { timeout: 30_000, maxWait: 5_000 }));
});

// DELETE — elimina un bien cargado por error (los que figuran en ejercicios cerrados se dan de baja).
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, assetId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => deleteFixedAsset(tx, { organizationId, clientId: id, profileId }, assetId), { timeout: 30_000, maxWait: 5_000 }));
});
