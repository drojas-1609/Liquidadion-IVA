import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { isPeriodClosed } from "@/lib/period-status";
import { clientConditionCode } from "@/lib/client-condition";
import { checkVoucherCombination } from "@/lib/arca/voucher-matrix";
import type { VoucherVariant } from "@/lib/arca/catalogs";
import { COUNTERPARTY_MESSAGES, parseCounterpartyInput } from "@/lib/counterparty-input";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/clients/[id]/counterparties?docType=80&docNumber=… — la ficha guardada
// de ese documento (para ofrecerla en el alta manual). 404 si no hay ficha.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const access = await requireClientAccess(profileId, clientId, ROLES_READ, { module: "IVA" });
    const url = new URL(request.url);
    const docType = Number(url.searchParams.get("docType"));
    const docNumber = url.searchParams.get("docNumber") ?? "";
    if (!Number.isInteger(docType) || docType < 0 || docType > 99 || !/^[A-Za-z0-9]{1,20}$/.test(docNumber)) throw new ValidationError("documento inválido", "docNumber");
    const rec = await prisma.clientCounterparty.findFirst({
        where: { organizationId: access.organizationId, clientId, docType, docNumber },
        select: { name: true, vatConditionCode: true },
    });
    if (!rec) throw new NotFoundError();
    return NextResponse.json(rec, { status: 200 });
});

// PUT /api/clients/[id]/counterparties — guarda la ficha de un proveedor o
// cliente (nombre y condición frente al IVA) y, si se pide, corrige sus
// comprobantes de los períodos ABIERTOS (módulo Comprobantes, decisión del
// estudio 28/11/2026). Los períodos cerrados no se tocan.
// Orden: auth -> acceso al cliente con módulo IVA y rol de edición (404/403) ->
// cuerpo (422) -> comprobantes con ese documento (sin ninguno: 404) ->
// transacción: lockPeriodForWrite de cada período abierto afectado, en orden de
// id (cerrado entre medio: 409) -> ficha (token updatedAt exacto: 409) ->
// comprobantes: nombre siempre; condición sólo donde la combinación sigue siendo
// válida (lib/arca/voucher-matrix) -> AuditLog counterparty.update con conteos,
// sin nombres ni documento.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const access = await requireClientAccess(profileId, clientId, ROLES_UPDATE, { module: "IVA" });
    const organizationId = access.organizationId;

    const parsed = parseCounterpartyInput(await parseJsonBody(request));
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const input = parsed.data;
    const docWhere = { organizationId, clientId, category: input.category, counterpartyDocType: input.docType, counterpartyDocNumber: input.docNumber };

    const touched = await prisma.invoice.findMany({ where: docWhere, select: { periodId: true, period: { select: { status: true } } } });
    if (touched.length === 0) throw new NotFoundError(COUNTERPARTY_MESSAGES.notFound);
    const openPeriods = input.applyToInvoices
        ? [...new Set(touched.filter((t) => !isPeriodClosed(t.period.status)).map((t) => t.periodId))].sort()
        : [];
    const clientCondition = clientConditionCode(access.client.condition);

    const result = await prisma.$transaction(async (tx) => {
        for (const pid of openPeriods) await lockPeriodForWrite(tx, pid, organizationId);

        const existing = await tx.clientCounterparty.findUnique({
            where: { clientId_docType_docNumber: { clientId, docType: input.docType, docNumber: input.docNumber } },
            select: { id: true, organizationId: true, updatedAt: true },
        });
        if (existing && existing.organizationId !== organizationId) throw new NotFoundError();
        if ((existing?.updatedAt.toISOString() ?? null) !== (input.expectedUpdatedAt === null ? null : new Date(input.expectedUpdatedAt).toISOString())) {
            throw new ConflictError(COUNTERPARTY_MESSAGES.stale);
        }
        const record = existing
            ? await tx.clientCounterparty.update({ where: { id: existing.id }, data: { name: input.name, vatConditionCode: input.vatConditionCode, updatedById: profileId } })
            : await tx.clientCounterparty.create({
                data: { organizationId, clientId, docType: input.docType, docNumber: input.docNumber, name: input.name, vatConditionCode: input.vatConditionCode, updatedById: profileId },
            });

        let renamed = 0, conditionSet = 0, conditionSkipped = 0;
        if (openPeriods.length > 0) {
            const invoices = await tx.invoice.findMany({
                where: { ...docWhere, periodId: { in: openPeriods } },
                select: { id: true, counterpartyName: true, counterpartyVatConditionCode: true, voucherCode: true, voucherDate: true, voucherVariant: true, turivaRelationCode: true },
            });
            for (const inv of invoices) {
                const data: { counterpartyName?: string; entityName?: string; counterpartyVatConditionCode?: number; updatedById?: string } = {};
                if (inv.counterpartyName !== input.name) {
                    data.counterpartyName = input.name;
                    data.entityName = input.name;
                    renamed++;
                }
                if (input.vatConditionCode !== null && inv.counterpartyVatConditionCode !== input.vatConditionCode) {
                    const ok = inv.voucherCode !== null && inv.voucherDate !== null && checkVoucherCombination({
                        direction: input.category, clientCondition, counterpartyCondition: input.vatConditionCode, voucherCode: inv.voucherCode,
                        dateIso: inv.voucherDate.toISOString().slice(0, 10), voucherVariant: inv.voucherVariant as VoucherVariant | null, turivaRelationCode: inv.turivaRelationCode,
                        counterpartyDocType: input.docType,
                    }).ok;
                    if (ok) { data.counterpartyVatConditionCode = input.vatConditionCode; conditionSet++; } else conditionSkipped++;
                }
                if (Object.keys(data).length > 0) {
                    data.updatedById = profileId;
                    await tx.invoice.update({ where: { id_organizationId: { id: inv.id, organizationId } }, data });
                }
            }
        }
        await recordAudit(tx, {
            organizationId, actorProfileId: profileId, action: "counterparty.update", targetType: "Client", targetId: clientId,
            metadata: { category: input.category, docType: input.docType, created: !existing, periods: openPeriods.length, renamed, conditionSet, conditionSkipped },
        });
        return { updatedAt: record.updatedAt.toISOString(), renamed, conditionSet, conditionSkipped, closedPeriodsSkipped: new Set(touched.filter((t) => isPeriodClosed(t.period.status)).map((t) => t.periodId)).size };
    }, { maxWait: 5000, timeout: 10000 });

    return NextResponse.json(result, { status: 200 });
});
