import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { createRecord, isRecordKind } from "@/lib/eecc/service";

type Ctx = { params: Promise<{ id: string; kind: string }> };

// POST /api/clients/[id]/eecc/{partners|officers|minutes|capital|contributions|loans}
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, kind } = await ctx.params;
    if (!isRecordKind(kind)) throw new NotFoundError();
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    const row = await prisma.$transaction((tx) => createRecord(tx, { organizationId, clientId: id, profileId }, kind, body));
    return NextResponse.json(row, { status: 201 });
});
