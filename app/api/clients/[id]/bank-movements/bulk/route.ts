import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { bulkAssign } from "@/lib/bank-statements/bulk";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/bank-movements/bulk
//   { action: "CONFIRM", financialAccountId, ym, key }                       confirma las sugerencias del grupo;
//   { action: "ASSIGN", financialAccountId, ym, key, target, counterpartyId?, accountCode?, remember }
//                                                                            imputa todo el grupo (y con «remember», crea la regla).
// Grupo = movimientos sin confirmar de la cuenta y el mes con la misma dirección y texto (lib/bank-statements/bulk).
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("cuerpo inválido", "action");
    const extra = Object.keys(b).find((k) => !["action", "financialAccountId", "ym", "key", "target", "counterpartyId", "accountCode", "remember"].includes(k));
    if (extra) throw new ValidationError("campo no admitido", extra);
    if (typeof b.financialAccountId !== "string" || !/^[a-z0-9]{10,40}$/.test(b.financialAccountId)) throw new ValidationError("cuenta inválida", "financialAccountId");
    if (typeof b.ym !== "string" || typeof b.key !== "string" || b.key.length > 140 || !/^(IN|OUT)\|/.test(b.key)) throw new ValidationError("grupo inválido", "key");
    const scope = { organizationId, clientId: id, profileId };
    const base = { financialAccountId: b.financialAccountId, ym: b.ym, key: b.key };
    let r;
    if (b.action === "CONFIRM") {
        r = await prisma.$transaction((tx) => bulkAssign(tx, scope, { action: "CONFIRM", ...base }), { timeout: 20_000, maxWait: 5_000 });
    } else if (b.action === "ASSIGN") {
        if (b.target !== "COUNTERPARTY" && b.target !== "ACCOUNT" && b.target !== "OWN_TRANSFER") throw new ValidationError("imputación inválida", "target");
        if (b.remember !== undefined && typeof b.remember !== "boolean") throw new ValidationError("valor inválido", "remember");
        const target = b.target;
        r = await prisma.$transaction((tx) => bulkAssign(tx, scope, {
            action: "ASSIGN", ...base, target,
            counterpartyId: typeof b.counterpartyId === "string" ? b.counterpartyId : null,
            accountCode: typeof b.accountCode === "string" ? b.accountCode.trim() : null,
            remember: b.remember === true,
        }), { timeout: 20_000, maxWait: 5_000 });
    } else throw new ValidationError("acción inválida", "action");
    if(access.modules.includes("IVA")){
        const {reconcile}=await import("@/lib/bank-statements/collections");
        await reconcile(prisma,{organizationId,clientId:id,profileId},{account:base.financialAccountId,month:base.ym});
    }
    return NextResponse.json(r);
});
