import "server-only";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { supplierAccountCuit } from "../supplier-purchase-account";
import type { InvoiceModelData } from "../invoice-model";
import type { ImportScope } from "./service";
import type { LidCategory } from "./format";
import { importedInvoiceColumns } from "./service";
import type { PendingRowData } from "./pending";

/**
 * Escrituras de los pendientes de importación (módulo Comprobantes, PR A2).
 * Se llaman SIEMPRE dentro de una transacción que ya tomó lockPeriodForWrite
 * del período (ruta de confirmación de la importación o ruta de la fila).
 */

const json = (v: unknown) => v as Prisma.InputJsonValue;

/**
 * Después de importar: las filas abiertas del período cuyos comprobantes ya
 * están cargados se cierran (IMPORTED si entraron en esta importación, MANUAL
 * si los cargó otra vía), y las ERROR/REVIEW de esta importación se guardan
 * (o actualizan la fila abierta del mismo comprobante).
 */
export async function savePendingAfterImport(
    tx: Prisma.TransactionClient,
    scope: ImportScope,
    category: LidCategory,
    imported: { key: string; invoiceId: string }[],
    pending: PendingRowData[],
    loadedKeys: ReadonlySet<string>,
    profileId: string,
): Promise<number> {
    const now = new Date();
    const open = await tx.importPendingRow.findMany({
        where: { organizationId: scope.organizationId, periodId: scope.periodId, category, resolution: null },
        select: { id: true, key: true },
    });
    const importedBy = new Map(imported.map((i) => [i.key, i.invoiceId]));
    const openByKey = new Map(open.filter((o) => o.key !== null).map((o) => [o.key as string, o.id]));
    for (const o of open) {
        if (o.key === null) continue;
        const invoiceId = importedBy.get(o.key);
        if (invoiceId) {
            await tx.importPendingRow.update({ where: { id: o.id }, data: { resolution: "IMPORTED", resolvedAt: now, resolvedById: profileId, invoiceId } });
            openByKey.delete(o.key);
        } else if (loadedKeys.has(o.key)) {
            await tx.importPendingRow.update({ where: { id: o.id }, data: { resolution: "MANUAL", resolvedAt: now, resolvedById: profileId } });
            openByKey.delete(o.key);
        }
    }
    for (const p of pending) {
        const data = {
            source: p.source, turiva: p.turiva, line: p.line, status: p.status, messages: json(p.messages),
            voucherRecord: json(p.voucherRecord), aliquotRecords: json(p.aliquotRecords), voucherCode: p.voucherCode,
            pointOfSale: p.pointOfSale, number: p.number, date: p.date, docNumber: p.docNumber, name: p.name, informedTotal: p.informedTotal,
        };
        const existing = p.key !== null ? openByKey.get(p.key) : undefined;
        if (existing) await tx.importPendingRow.update({ where: { id: existing }, data });
        else {
            await tx.importPendingRow.create({
                data: { ...data, organizationId: scope.organizationId, periodId: scope.periodId, clientId: scope.clientId, category, key: p.key, createdById: profileId },
            });
        }
    }
    return pending.length;
}

/**
 * Datos de escritura de UN comprobante importado desde una fila pendiente (mismo
 * mapeo que la importación, con la cuenta de compras del proveedor). La escritura
 * la hace la ruta inventariada (POST /api/import-pending/[id]).
 */
export async function importedInvoiceWriteData(tx: Prisma.TransactionClient, scope: ImportScope, model: InvoiceModelData, profileId: string, observation: string | null = null) {
    const id = "c" + randomBytes(12).toString("hex");
    const { vatLines, ...columns } = importedInvoiceColumns(model, scope);
    let purchaseAccount: string | null = null;
    if (model.category === "PURCHASES") {
        const cuit = supplierAccountCuit(model.counterpartyDocType ?? null, model.counterpartyDocNumber ?? null);
        if (cuit) {
            const rule = await tx.supplierPurchaseAccount.findFirst({
                where: { organizationId: scope.organizationId, clientId: scope.clientId, supplierCuit: cuit },
                select: { account: true },
            });
            purchaseAccount = rule?.account ?? null;
        }
    }
    const invoice: Prisma.InvoiceCreateManyInput = { ...columns, id, purchaseAccount, ...(observation ? { workNote: observation.slice(0, 500) } : {}), createdById: profileId, updatedById: profileId };
    const lines: Prisma.InvoiceVatLineCreateManyInput[] = vatLines.create.map((l) => ({ ...l, invoiceId: id, organizationId: scope.organizationId }));
    return { id, invoice, lines };
}
