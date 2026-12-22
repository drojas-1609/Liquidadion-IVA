import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { recordCardFx } from "@/lib/card-statements/payments";

type Ctx = { params: Promise<{ id: string; statementId: string }> };

// POST /api/clients/[id]/card-statements/[statementId]/fx — registra (o regenera, con el mismo número)
// la diferencia de cambio del pago en pesos de los dólares de un resumen de tarjeta.
export const POST = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, statementId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    if (!/^[a-z0-9]{10,40}$/.test(statementId)) throw new NotFoundError();
    const r = await prisma.$transaction((tx) => recordCardFx(tx, { organizationId, clientId: id, profileId }, statementId), { timeout: 20_000, maxWait: 5_000 });
    return NextResponse.json(r);
});
