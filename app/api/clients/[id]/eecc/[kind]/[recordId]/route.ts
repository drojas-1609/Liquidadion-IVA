import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { deleteRecord, isRecordKind, updateRecord } from "@/lib/eecc/service";

type Ctx = { params: Promise<{ id: string; kind: string; recordId: string }> };

// PUT /api/clients/[id]/eecc/[kind]/[recordId] — reemplaza el registro.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, kind, recordId } = await ctx.params;
    if (!isRecordKind(kind)) throw new NotFoundError();
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const body = await parseJsonBody(request);
    await prisma.$transaction((tx) => updateRecord(tx, { organizationId, clientId: id, profileId }, kind, recordId, body));
    return NextResponse.json({ ok: true });
});

// DELETE /api/clients/[id]/eecc/[kind]/[recordId]
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, kind, recordId } = await ctx.params;
    if (!isRecordKind(kind)) throw new NotFoundError();
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    await prisma.$transaction((tx) => deleteRecord(tx, { organizationId, clientId: id, profileId }, kind, recordId));
    return NextResponse.json({ ok: true });
});
