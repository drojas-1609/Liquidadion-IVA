import "server-only";
import type { PrismaClient } from "@prisma/client";
import { importedVoucherKeys, type ImportScope } from "./service";
import { isStoredRecord, pendingFieldValues, type StoredRecord } from "./pending";
import { EDITABLE_VOUCHER_FIELDS } from "./pending-fields";
import type { LidCategory } from "./format";

export interface PendingRowView {
    id: string;
    updatedAt: string;
    category: LidCategory;
    source: string;
    line: number;
    status: string;
    messages: string[];
    voucherCode: number | null;
    pointOfSale: number | null;
    number: number | null;
    date: string | null;
    docNumber: string | null;
    name: string | null;
    informedTotal: string | null;
    /** Valores editables del comprobante (sólo los campos que trae el registro). */
    voucher: Record<string, string>;
    aliquots: { rateCode: string; net: string; vat: string }[];
}

/**
 * Filas pendientes ABIERTAS del período, para la pantalla de importación. Las
 * que ya están cargadas por otra vía (alta manual, otra importación) no se
 * muestran: se cuentan aparte y se cierran como MANUAL en la próxima
 * importación del período.
 */
export async function listOpenPending(db: Pick<PrismaClient, "importPendingRow" | "invoice">, scope: ImportScope) {
    const rows = await db.importPendingRow.findMany({
        where: { organizationId: scope.organizationId, periodId: scope.periodId, resolution: null },
        orderBy: [{ category: "asc" }, { line: "asc" }],
    });
    const loaded: Record<LidCategory, Set<string> | null> = { SALES: null, PURCHASES: null };
    const views: PendingRowView[] = [];
    let alreadyLoaded = 0;
    for (const r of rows) {
        const cat = r.category as LidCategory;
        loaded[cat] ??= await importedVoucherKeys(db, scope, cat);
        if (r.key !== null && loaded[cat]!.has(r.key)) { alreadyLoaded++; continue; }
        if (!isStoredRecord(r.voucherRecord)) continue;
        const values = pendingFieldValues(r.voucherRecord);
        const aliquots = (Array.isArray(r.aliquotRecords) ? r.aliquotRecords : []).filter(isStoredRecord).map((a: StoredRecord) => {
            const v = pendingFieldValues(a);
            return { rateCode: v.rateCode ?? "", net: v.net ?? "0", vat: v.vat ?? "0" };
        });
        views.push({
            id: r.id, updatedAt: r.updatedAt.toISOString(), category: cat, source: r.source, line: r.line, status: r.status,
            messages: Array.isArray(r.messages) ? r.messages.filter((m): m is string => typeof m === "string") : [],
            voucherCode: r.voucherCode, pointOfSale: r.pointOfSale, number: r.number, date: r.date, docNumber: r.docNumber, name: r.name,
            informedTotal: r.informedTotal?.toFixed(2) ?? null,
            voucher: Object.fromEntries(Object.keys(EDITABLE_VOUCHER_FIELDS).filter((k) => k in values).map((k) => [k, values[k]])),
            aliquots,
        });
    }
    return { rows: views, alreadyLoaded };
}

/** Cantidad de filas abiertas por período del cliente (para el módulo Comprobantes). */
export async function openPendingByPeriod(db: Pick<PrismaClient, "importPendingRow">, organizationId: string, clientId: string): Promise<Map<string, number>> {
    const groups = await db.importPendingRow.groupBy({
        by: ["periodId"],
        where: { organizationId, clientId, resolution: null },
        _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.periodId, g._count._all]));
}
