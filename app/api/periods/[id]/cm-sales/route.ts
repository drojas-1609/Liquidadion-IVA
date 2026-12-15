import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole, requirePeriodAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { parseRule } from "@/lib/iibb/cm-rule";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_UPDATE);
    const access = await requirePeriodAccess(profileId, id, ROLES_UPDATE);
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body = await parseJsonBody(request);

    const rule = parseRule(body);
    if (!rule) throw new ValidationError("Revisá la jurisdicción y el artículo.");
    const { target, jurisdiction, article } = rule;
    await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, id, organizationId);
        const clientId = access.period.clientId;
        const client = await tx.client.findFirst({ where: { id: clientId, organizationId, iibbRegistration: "CONVENIO_MULTILATERAL" }, select: { id: true } });
        if (!client) throw new NotFoundError();
        const match = target.startsWith("pv:") ? { pointOfSale: Number(target.slice(3)) } : { id: target.slice(4) };
        const sale = await tx.invoice.findFirst({ where: { ...match, periodId: id, organizationId, category: "SALES" }, select: { id: true } });
        if (!sale) throw new NotFoundError();
        const key = { organizationId, periodId: id, target };
        if (jurisdiction === null && article === null) {
            await tx.cmSalesRule.deleteMany({ where: key });
        } else {
            await tx.cmSalesRule.upsert({
                where: { periodId_organizationId_target: key },
                create: { ...key, jurisdiction, article },
                update: { jurisdiction, article },
            });
        }
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "invoice.cm_rule",
            targetType: "Period", targetId: id, metadata: { periodId: id, target, jurisdiction, article } });
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json({ updated: true });
});
