import {onPeriodCreated} from "@/lib/bank-statements/fiscal-service";
import { lockClientForUpdate } from "@/lib/client-lock";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { buildPeriodInput } from "@/lib/api-input";
import { serializePeriod } from "@/lib/serializers";
import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    requireClientAccess,
    parseJsonBody,
    withApiAuthz,
} from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_CREATE } from "@/lib/auth/roles";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

// POST /api/periods — alta de período para un cliente de la organización activa.
//
// Orden (brief §7.1): auth -> organización -> rol (crear no depende del recurso)
// -> parseo -> validación semántica -> acceso al Client (404 si es de otra org
// o no existe) -> escritura + AuditLog en una transacción.
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CREATE, { module: "IVA" });

    const body = await parseJsonBody(request);
    const parsed = buildPeriodInput(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);

    const access = await requireClientAccess(profileId, parsed.data.clientId, ROLES_CREATE, { module: "IVA" });
    // Defensa en profundidad: el Client debe ser de la organización ACTIVA. Si
    // no, mismo 404 que un cliente inexistente (la FK compuesta lo rechazaría
    // igual, pero como 500).
    if (access.organizationId !== organizationId) throw new NotFoundError();

    const created = await prisma.$transaction(async (tx) => {
        if (!await lockClientForUpdate(tx, parsed.data.clientId, organizationId)) throw new NotFoundError();
        const period = await tx.period.create({
            data: {
                clientId: parsed.data.clientId,
                organizationId,
                month: parsed.data.month,
                year: parsed.data.year,
                createdById: profileId,
                updatedById: profileId,
            },
        });
        await recordAudit(tx, {
            organizationId,
            actorProfileId: profileId,
            action: "period.create",
            targetType: "Period",
            targetId: period.id,
            metadata: {
                clientId: parsed.data.clientId,
                month: parsed.data.month,
                year: parsed.data.year,
            },
        });
        await onPeriodCreated(tx,{organizationId,clientId:parsed.data.clientId,profileId},period);
        return period;
    });

    // P2002 sobre @@unique([month, year, clientId]) -> withApiAuthz -> 409 CONFLICT.
    return NextResponse.json(serializePeriod(created), { status: 201 });
});
