import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { parseAccountRuleInput } from "@/lib/account-rule-input";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/account-rules — crea o reemplaza una regla del cliente
// (actividad de ARCA → cuenta del plan) para la sugerencia de cuentas en la
// ficha. La cuenta debe existir, ser imputable y estar activa. No toca fichas
// ni comprobantes.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, clientId, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const parsed = parseAccountRuleInput(await parseJsonBody(request));
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const r = parsed.data;
    const acc = await prisma.chartAccount.findFirst({ where: { organizationId, clientId, code: r.accountCode, imputable: true, active: true }, select: { id: true } });
    if (!acc) throw new ValidationError("la cuenta no existe en el plan del cliente o no es imputable", "accountCode");
    const row = await prisma.$transaction(async (tx) => {
        const saved = await tx.clientAccountRule.upsert({
            where: { clientId_category_activityPrefix_field: { clientId, category: r.category, activityPrefix: r.activityPrefix, field: r.field } },
            create: { organizationId, clientId, ...r, createdById: profileId },
            update: { accountCode: r.accountCode },
        });
        if (saved.organizationId !== organizationId) throw new NotFoundError();
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "account_rule.save", targetType: "Client", targetId: clientId, metadata: { ...r } });
        return saved;
    });
    return NextResponse.json({ id: row.id }, { status: 200 });
});

// DELETE /api/clients/[id]/account-rules?ruleId=… — borra una regla del cliente
// (vuelve a valer la tabla predeterminada para ese prefijo).
export const DELETE = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, clientId, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const ruleId = new URL(request.url).searchParams.get("ruleId") ?? "";
    if (!/^[a-z0-9]{10,40}$/.test(ruleId)) throw new ValidationError("regla inválida", "ruleId");
    await prisma.$transaction(async (tx) => {
        const rule = await tx.clientAccountRule.findFirst({ where: { id: ruleId, organizationId, clientId }, select: { id: true, category: true, activityPrefix: true, field: true } });
        if (!rule) throw new NotFoundError();
        await tx.clientAccountRule.delete({ where: { id: rule.id } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "account_rule.delete", targetType: "Client", targetId: clientId, metadata: { category: rule.category, activityPrefix: rule.activityPrefix, field: rule.field } });
    });
    return new NextResponse(null, { status: 204 });
});
