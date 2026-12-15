import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { assignMovement } from "@/lib/bank-statements/service";

type Ctx = { params: Promise<{ id: string; movementId: string }> };

// PATCH /api/clients/[id]/bank-movements/[movementId] { target, counterpartyId?, accountCode?, remember }
// Imputa un movimiento a una ficha (con su cuenta contrapartida), a una cuenta
// del plan o como transferencia propia. «remember» crea una regla con el texto
// del movimiento y vuelve a imputar los movimientos no confirmados del cliente.
export const PATCH = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, movementId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    if (!/^[a-z0-9]{10,40}$/.test(movementId)) throw new NotFoundError();

    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("cuerpo inválido", "target");
    const extra = Object.keys(b).find((k) => !["target", "counterpartyId", "accountCode", "remember"].includes(k));
    if (extra) throw new ValidationError("campo no admitido", extra);
    if (b.target !== "COUNTERPARTY" && b.target !== "ACCOUNT" && b.target !== "OWN_TRANSFER") throw new ValidationError("imputación inválida", "target");
    if (b.remember !== undefined && typeof b.remember !== "boolean") throw new ValidationError("valor inválido", "remember");
    const input = {
        target: b.target,
        counterpartyId: typeof b.counterpartyId === "string" ? b.counterpartyId : null,
        accountCode: typeof b.accountCode === "string" ? b.accountCode.trim() : null,
        remember: b.remember === true,
    } as const;
    const r = await prisma.$transaction((tx) => assignMovement(tx, { organizationId, clientId: id, profileId }, movementId, input), { timeout: 20_000, maxWait: 5_000 });
    if(access.modules.includes("IVA")){
        const {reconcile}=await import("@/lib/bank-statements/collections");
        await reconcile(prisma,{organizationId,clientId:id,profileId},{movementId});
    }
    return NextResponse.json(r);
});
