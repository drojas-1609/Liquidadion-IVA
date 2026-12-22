import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { parseExpectedUpdatedAt } from "@/lib/api-input";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { lockInvoiceForUpdate } from "@/lib/invoice-lock";
import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    requirePeriodAccess,
    parseJsonBody,
    withApiAuthz,
} from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { reconcileInvoicePerceptions, releaseInvoicePerceptions } from "@/lib/invoice-perceptions";
import { MOVE_PERIOD_MESSAGES, parseMovePeriodBody } from "@/lib/invoice-move-period";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/invoices/[id]/period — cambia el período IVA de una COMPRA a otro
// período abierto del mismo cliente (módulo Comprobantes; decisión del estudio
// 28/11/2026: «las compras se pueden mover después a otro período abierto»).
//
// Orden: auth -> organización -> rol -> cuerpo (422) -> compra por id +
// organización (404) -> acceso a los dos períodos (404) -> mismo cliente (422)
// -> transacción: lock de los DOS Period en orden de id (lockPeriodForWrite:
// cerrado 409) -> lock Invoice -> updatedAt exacto y período de origen (409) ->
// percepciones: las tomadas del comprobante se borran y las informadas por ARCA
// se desvinculan (siguen en el mes que informó ARCA) -> cambio de período ->
// conciliación de percepciones de ambos períodos -> AuditLog invoice.move_period.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_UPDATE);

    const parsed = parseMovePeriodBody(await parseJsonBody(request));
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const expected = parseExpectedUpdatedAt(parsed.data.expectedUpdatedAt);
    if (!expected.ok) throw new ValidationError(expected.error, expected.field);
    const { targetPeriodId } = parsed.data;

    const current = await prisma.invoice.findFirst({
        where: { id, organizationId },
        select: { id: true, periodId: true, clientId: true, category: true },
    });
    if (!current) throw new NotFoundError();
    if (current.category !== "PURCHASES") throw new ValidationError(MOVE_PERIOD_MESSAGES.onlyPurchases, "targetPeriodId");
    if (current.periodId === targetPeriodId) throw new ValidationError(MOVE_PERIOD_MESSAGES.samePeriod, "targetPeriodId");

    const source = await requirePeriodAccess(profileId, current.periodId, ROLES_UPDATE);
    const target = await requirePeriodAccess(profileId, targetPeriodId, ROLES_UPDATE);
    if (source.organizationId !== organizationId || target.organizationId !== organizationId) throw new NotFoundError();
    const clientId = source.period.clientId;
    if (target.period.clientId !== clientId) throw new ValidationError(MOVE_PERIOD_MESSAGES.otherClient, "targetPeriodId");

    const moved = await prisma.$transaction(async (tx) => {
        // Orden fijo (por id) para que dos movimientos cruzados no se bloqueen entre sí.
        for (const pid of [source.period.id, targetPeriodId].sort()) await lockPeriodForWrite(tx, pid, organizationId);
        const locked = await lockInvoiceForUpdate(tx, id, organizationId);
        if (!locked) throw new NotFoundError();
        if (locked.updatedAt.getTime() !== expected.data.getTime()) throw new ConflictError(MOVE_PERIOD_MESSAGES.stale);
        if (locked.periodId !== source.period.id || locked.clientId !== clientId || locked.category !== "PURCHASES") {
            throw new ConflictError(MOVE_PERIOD_MESSAGES.stale);
        }

        await releaseInvoicePerceptions(tx, { organizationId, invoiceId: id, profileId }, { unlinkReported: true });
        const updated = await tx.invoice.update({
            where: { id_organizationId: { id, organizationId } },
            data: { periodId: targetPeriodId, updatedById: profileId },
            select: { id: true, periodId: true, updatedAt: true },
        });
        await reconcileInvoicePerceptions(tx, { organizationId, periodId: source.period.id, clientId, profileId });
        await reconcileInvoicePerceptions(tx, { organizationId, periodId: targetPeriodId, clientId, profileId });
        await recordAudit(tx, {
            organizationId,
            actorProfileId: profileId,
            action: "invoice.move_period",
            targetType: "Invoice",
            targetId: id,
            // Sin importes, CUIT, documento ni nombre.
            metadata: {
                fromPeriodId: source.period.id,
                toPeriodId: targetPeriodId,
                voucherCode: locked.voucherCode,
                pointOfSale: locked.pointOfSale,
                number: locked.number,
                source: locked.source,
            },
        });
        return updated;
    }, { maxWait: 5000, timeout: 10000 });

    return NextResponse.json({ id: moved.id, periodId: moved.periodId, updatedAt: moved.updatedAt.toISOString() }, { status: 200 });
});
