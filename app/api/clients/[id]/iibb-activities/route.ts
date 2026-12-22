import { profileActivities, fiscalFields, fiscalProfile } from "@/lib/iibb/fiscal-activities";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { buildActivityConfigInput } from "@/lib/iibb/activity-input";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/clients/[id]/iibb-activities { principalCode, pos: [{ pointOfSale, activityCode }], providers?: [{ cuit, name, activityCode }], baseModes?: [{ activityCode, mode, basis }] }
// Actividad principal de IIBB, puntos de venta asignados a una actividad y, si
// viene, la lista de prestadores para la base por diferencia (cada lista se
// reemplaza completa). Los códigos deben ser actividades de la ficha.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body = await parseJsonBody(request);

    await prisma.$transaction(async (tx) => {
        const client = await tx.client.findFirst({ where: { id, organizationId }, select: { id: true, ...fiscalProfile, activities: { select: fiscalFields } } });
        if (!client) throw new NotFoundError();
        const parsed = buildActivityConfigInput(body, profileActivities(client).map((a) => a.code));
        if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
        const { principalCode, pos, providers, baseModes } = parsed.value;
        await tx.client.update({ where: { id }, data: { iibbPrincipalActivityCode: principalCode, updatedById: profileId } });
        await tx.clientPosActivity.deleteMany({ where: { clientId: id, organizationId } });
        if (pos.length > 0) await tx.clientPosActivity.createMany({ data: pos.map((p) => ({ organizationId, clientId: id, pointOfSale: p.pointOfSale, activityCode: p.activityCode })) });
        if (providers) {
            await tx.clientIibbProvider.deleteMany({ where: { clientId: id, organizationId } });
            if (providers.length > 0) await tx.clientIibbProvider.createMany({ data: providers.map((p) => ({ organizationId, clientId: id, cuit: p.cuit, name: p.name, activityCode: p.activityCode, mode: p.mode, rateMap: p.rateMap ?? Prisma.DbNull })) });
        }
        if (baseModes) {
            await tx.clientIibbBaseMode.deleteMany({ where: { clientId: id, organizationId } });
            if (baseModes.length > 0) await tx.clientIibbBaseMode.createMany({ data: baseModes.map((m) => ({ organizationId, clientId: id, activityCode: m.activityCode, mode: m.mode, basis: m.basis })) });
        }
        await recordAudit(tx, {
            organizationId, actorProfileId: profileId, action: "client.iibb_activity_config", targetType: "Client", targetId: id,
            metadata: { principalCode, posCount: pos.length, ...(providers ? { providersCount: providers.length } : {}), ...(baseModes ? { baseModes: baseModes.map((m) => `${m.activityCode}:${m.mode}`) } : {}) },
        });
    });
    return NextResponse.json({ ok: true });
});
