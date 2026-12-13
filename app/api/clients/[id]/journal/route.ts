import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { createManualEntry } from "@/lib/accounting/journal-service";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/journal { date, description, lines: [{ accountId, debit, credit, memo, counterpartyId }] }
// — asiento manual del libro histórico. No en fechas de un ejercicio cerrado.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = await parseJsonBody(request);
    const r = await prisma.$transaction((tx) => createManualEntry(tx, { organizationId, clientId: id, profileId }, b), { timeout: 30_000, maxWait: 5_000 });
    return NextResponse.json(r, { status: 201 });
});
