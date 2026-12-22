import {checkPendingMonth,lockDestination} from "@/lib/libro-iva-import/months";
import { autoClassifyPeriodPurchases, autoClassifyPeriodSales, autoCompletePerceptionRegimes } from "@/lib/vat-export/auto-classification";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    requirePeriodAccess,
    parseJsonBody,
    withApiAuthz,
} from "@/lib/auth/authz";
import { ROLES_CREATE } from "@/lib/auth/roles";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { assertTurivaIncludedUnderLock } from "@/lib/invoice-write";
import { reconcileInvoicePerceptions } from "@/lib/invoice-perceptions";
import { previewContext, assertNoSalesRangeConflictsUnderLock, STALE_PREVIEW_MESSAGE } from "@/lib/libro-iva-import/service";
import { isStoredRecord, rebuildPendingRow, type StoredRecord } from "@/lib/libro-iva-import/pending";
import { importedInvoiceWriteData } from "@/lib/libro-iva-import/pending-service";
import { parsePendingRequest, PENDING_MESSAGES } from "@/lib/libro-iva-import/pending-request";
import type { LidCategory } from "@/lib/libro-iva-import/format";
import type { ImportSource } from "@/lib/libro-iva-import/build";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/import-pending/[id] — una fila pendiente de importación (módulo
// Comprobantes, A2): «check» la re-valida con las ediciones (no escribe),
// «confirm» la carga si queda OK y «discard» la descarta con motivo.
// Orden: auth -> organización -> rol -> fila por id + organización (404) ->
// acceso al período (404) -> cuerpo (422) -> check: motor de la vista previa ->
// confirm/discard: transacción con lockPeriodForWrite (cerrado 409) -> fila
// abierta y updatedAt exacto (409) -> confirm: re-validación bajo el bloqueo,
// TurIVA y rangos de venta, comprobante + líneas (source IMPORT), percepciones;
// fila IMPORTED -> discard: fila DISCARDED con motivo -> AuditLog sin importes,
// CUIT ni nombres.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CREATE);

    const row = await prisma.importPendingRow.findFirst({ where: { id, organizationId } });
    if (!row) throw new NotFoundError();
    const access = await requirePeriodAccess(profileId, row.periodId, ROLES_CREATE, { expectClientId: row.clientId });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const scope = { organizationId, periodId: row.periodId, clientId: row.clientId };
    if (!isStoredRecord(row.voucherRecord) || !Array.isArray(row.aliquotRecords) || !row.aliquotRecords.every(isStoredRecord)) {
        throw new ConflictError("La fila guardada está incompleta: volvé a importar el archivo.");
    }
    const stored = {
        category: row.category as LidCategory, source: row.source as ImportSource, turiva: row.turiva,
        voucherRecord: row.voucherRecord as StoredRecord, aliquotRecords: row.aliquotRecords as StoredRecord[],
    };

    const parsed = parsePendingRequest(await parseJsonBody(request), stored.aliquotRecords.length);
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const input = parsed.data;
    if (row.resolution !== null) throw new ConflictError(PENDING_MESSAGES.resolved);

    const selected=new URL(request.url).searchParams.get("destino");
    const target={...scope,periodId:selected||scope.periodId};
    const original=row.date;
    if(input.action!=="discard"&&original&&input.edits.voucher?.date&&input.edits.voucher.date!==original.replaceAll("-",""))
        throw new ConflictError("Conservá la fecha original para la imputación.");
    if(selected)await requirePeriodAccess(profileId,selected,ROLES_CREATE,{expectClientId:row.clientId});
    if (input.action === "check") {
        const { ctx: pctx } = await previewContext(target, stored.category, { corrections: input.corrections });
        const out = rebuildPendingRow({...pctx,confirmedOriginalDate:original?await checkPendingMonth(prisma,target,original,!!selected):undefined}, stored, input.edits, input.corrections);
        return NextResponse.json({ check: rowView(out) }, { status: 200 });
    }

    const expected = new Date(input.expectedUpdatedAt as string);
    const result = await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, scope.periodId, organizationId);
        const fresh = await tx.importPendingRow.findFirst({ where: { id, organizationId }, select: { resolution: true, updatedAt: true } });
        if (!fresh) throw new NotFoundError();
        if (fresh.resolution !== null) throw new ConflictError(PENDING_MESSAGES.resolved);
        if (fresh.updatedAt.getTime() !== expected.getTime()) throw new ConflictError(PENDING_MESSAGES.stale);
        const now = new Date();

        if (input.action === "discard") {
            const updated = await tx.importPendingRow.update({
                where: { id },
                data: { resolution: "DISCARDED", resolvedAt: now, resolvedById: profileId, discardReason: input.reason },
                select: { id: true, resolution: true },
            });
            await recordAudit(tx, {
                organizationId, actorProfileId: profileId, action: "invoice.import_pending.discard", targetType: "ImportPendingRow", targetId: id,
                metadata: { periodId: scope.periodId, category: stored.category, voucherCode: row.voucherCode, pointOfSale: row.pointOfSale, number: row.number },
            });
            return { ...updated, invoiceId: null as string | null };
        }

        if(target.periodId!==scope.periodId)await lockDestination(tx,target.periodId,organizationId);
        // confirm: re-validación bajo el bloqueo (claves cargadas, eliminados y configuración actuales).
        const { ctx: pctx } = await previewContext(target, stored.category, { corrections: input.corrections }, tx);
        const out = rebuildPendingRow({...pctx,confirmedOriginalDate:original?await checkPendingMonth(tx,target,original,!!selected):undefined}, stored, input.edits, input.corrections);
        if (out.status !== "OK" || out.model === null || out.key === null) {
            throw new ValidationError(`${PENDING_MESSAGES.notOk} ${out.messages.join("; ")}`.trim(), "edits");
        }
        if (out.model.lidSection === "TURIVA") await assertTurivaIncludedUnderLock(tx, target.periodId, organizationId);
        await assertNoSalesRangeConflictsUnderLock(tx, target, { category: stored.category, rows: [{ key: out.key, model: out.model, reimportsDeleted: false }] });
        const { id: invoiceId, invoice, lines } = await importedInvoiceWriteData(tx, target, out.model, profileId, out.observation);
        await tx.invoice.createMany({ data: [invoice] });
        if (lines.length > 0) await tx.invoiceVatLine.createMany({ data: lines });
        if (stored.category === "PURCHASES") await reconcileInvoicePerceptions(tx, { organizationId, periodId: target.periodId, clientId: scope.clientId, profileId });
        if (stored.category === "SALES") await autoClassifyPeriodSales(tx, { organizationId, periodId: target.periodId, profileId });
        if (stored.category === "PURCHASES") {
            await autoClassifyPeriodPurchases(tx, { organizationId, periodId: target.periodId, profileId });
            await autoCompletePerceptionRegimes(tx, { organizationId, periodId: target.periodId, profileId });
        }
        const updated = await tx.importPendingRow.update({
            where: { id },
            data: { resolution: "IMPORTED", resolvedAt: now, resolvedById: profileId, invoiceId },
            select: { id: true, resolution: true },
        });
        await recordAudit(tx, {
            organizationId, actorProfileId: profileId, action: "invoice.import_pending.confirm", targetType: "ImportPendingRow", targetId: id,
            metadata: {
                periodId: target.periodId, category: stored.category, invoiceId, voucherCode: out.model.voucherCode, pointOfSale: out.model.pointOfSale,
                number: out.model.number, edited: Object.keys(input.edits.voucher ?? {}).length + Object.keys(input.edits.aliquots ?? {}).length > 0,
            },
        });
        return { ...updated, invoiceId };
    }, { maxWait: 5000, timeout: 10000 }).catch((err: unknown) => {
        // Carrera con otra carga del mismo comprobante sobre los índices únicos parciales.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new ConflictError(STALE_PREVIEW_MESSAGE);
        throw err;
    });

    return NextResponse.json(result, { status: 200 });
});

/** Vista de la fila re-validada: estado, motivos e importes del modelo (sin datos de la contraparte). */
function rowView(r: ReturnType<typeof rebuildPendingRow>) {
    return {
        status: r.status,
        messages: r.messages,
        warnings: [...r.warnings.map((w) => w.message), ...r.notes],
        taxedNet: r.model?.taxedNetAmount.toFixed(2) ?? null,
        vat: r.model?.totalVatAmount.toFixed(2) ?? null,
        total: r.model?.voucherTotalAmount.toFixed(2) ?? null,
        informedTotal: r.informedTotal?.toFixed(2) ?? null,
    };
}
