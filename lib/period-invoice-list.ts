import "server-only";
import type { PrismaClient } from "@prisma/client";
import { pageWindow, type PageWindow } from "./pagination";
import { invoiceSearchWhere } from "./invoice-search";
import { INVOICE_TABLE_SELECT, invoiceColumns, invoiceTableRow } from "./invoice-table";
import { filterRows, isFiltered, NO_FILTERS, type TableState } from "./table-filter";
import { voucherDisplayLabel } from "./invoice-model";

/**
 * Detalle paginado de comprobantes de un período (ventas o compras). Filtra por
 * período y organización, ya autorizados por requirePeriodAccess con el cliente
 * esperado. Orden estable: fecha descendente y, a igual fecha, id: una página
 * no repite ni saltea filas entre recargas si no hay altas o bajas.
 * Los totales del período NO salen de acá (lib/liquidation-totals).
 */
export async function listPeriodInvoices(
    db: Pick<PrismaClient, "invoice">,
    scope: { organizationId: string; periodId: string },
    category: "SALES" | "PURCHASES",
    requestedPage: number,
    search = "",
    state: TableState = NO_FILTERS,
) {
    // La búsqueda (lib/invoice-search) se aplica sobre TODO el período, antes de paginar.
    const filter = invoiceSearchWhere(search);
    const where = { periodId: scope.periodId, organizationId: scope.organizationId, category, ...(filter ?? {}) };
    const orderBy = [{ date: "desc" as const }, { id: "desc" as const }];
    // Con filtros u orden de columna se recorre todo el período: se ve lo mismo que en pantalla, con signo.
    const ids = isFiltered(state)
        ? filterRows((await db.invoice.findMany({ where, orderBy, select: INVOICE_TABLE_SELECT })).map(invoiceTableRow), invoiceColumns(category), state).map((r) => r.inv.id)
        : null;
    const total = ids ? ids.length : await db.invoice.count({ where });
    const window: PageWindow = pageWindow(requestedPage, total);
    const pageIds = ids?.slice(window.skip, window.skip + window.pageSize);
    const invoices = await db.invoice.findMany({
        where: pageIds ? { ...where, id: { in: pageIds } } : where,
        orderBy,
        ...(pageIds ? {} : { skip: window.skip, take: window.pageSize }),
        // Los códigos determinan las acciones. Compras muestra además el desglose.
        include: { issued: { select: { id: true } }, vatLines: { select: { vatRateCode: true, ...(category === "PURCHASES" ? { netAmount: true, vatAmount: true } : {}) } } },
    });
    if (pageIds) invoices.sort((a, b) => pageIds.indexOf(a.id) - pageIds.indexOf(b.id));
    // Tipos presentes en el período, para elegir en la columna.
    const kinds = await db.invoice.findMany({ where: { periodId: scope.periodId, organizationId: scope.organizationId, category }, distinct: ["voucherCode", "type"], select: { voucherCode: true, type: true } });
    const types = [...new Set(kinds.map((k) => (k.voucherCode === null ? k.type : voucherDisplayLabel(k.voucherCode))))].filter((t): t is string => !!t).sort((a, b) => a.localeCompare(b, "es-AR"));
    return { invoices, window, types };
}
