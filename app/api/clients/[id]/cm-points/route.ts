import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { parsePoint } from "@/lib/iibb/cm-point";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body = await parseJsonBody(request);
    const point = parsePoint(body);
    if (!point) throw new ValidationError("Revisá el punto de venta, la jurisdicción y la vigencia.");
    await prisma.$transaction(async tx => {
        const client = await tx.client.findFirst({ where: { organizationId, id, iibbRegistration: "CONVENIO_MULTILATERAL" }, select: { id: true } });
        if (!client) throw new NotFoundError();
        await tx.clientCmPoint.create({ data: { ...point, organizationId, clientId: id } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.cm_point",
            targetType: "Client", targetId: id, metadata: { ...point } });
    });
    return NextResponse.json({ saved: true });
});
