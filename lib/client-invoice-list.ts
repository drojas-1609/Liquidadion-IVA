import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { pageWindow, type PageWindow } from "./pagination";
import { invoiceSearchWhere } from "./invoice-search";
import { clientInvoiceColumns, INVOICE_TABLE_SELECT, invoiceTableRow } from "./invoice-table";
import { filterRows, NO_FILTERS, type TableState } from "./table-filter";
import { sum } from "./decimal";
import { parseClientInvoiceFilters, periodKey, type ClientInvoiceFilters } from "./client-invoice-filters";

export { parseClientInvoiceFilters, type ClientInvoiceFilters };

/**
 * Módulo Comprobantes: ventas o compras de un cliente en TODOS sus períodos
 * (o en un rango de meses), con filtros, totales y paginación. Lectura pura:
 * no bloquea ni escribe. El alcance (organización y cliente) ya lo autorizó
 * requireClientAccess. Los totales salen de TODAS las filas filtradas, con el
 * signo contable de cada comprobante (lib/invoice-model), no sólo de la página.
 * Orden: período descendente, fecha descendente e id (estable entre recargas).
 */
export async function listClientInvoices(
    db: Pick<PrismaClient, "invoice" | "period">,
    scope: { organizationId: string; clientId: string },
    filters: ClientInvoiceFilters,
    requestedPage: number,
    state: TableState = NO_FILTERS,
) {
    const periods = await db.period.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId },
        select: { id: true, month: true, year: true, status: true },
        orderBy: [{ year: "desc" }, { month: "desc" }],
    });
    const inRange = periods.filter((p) => {
        const k = periodKey(p.year, p.month);
        return (filters.from === null || k >= filters.from) && (filters.to === null || k <= filters.to);
    });
    const search = invoiceSearchWhere(filters.query);
    const where: Prisma.InvoiceWhereInput = {
        organizationId: scope.organizationId,
        // Por período (del cliente) y no por Invoice.clientId: las filas heredadas lo tienen en NULL.
        category: filters.category,
        periodId: { in: inRange.map((p) => p.id) },
        ...(search ?? {}),
    };

    // Todas las filas con lo mínimo: filtros de columna y totales salen de acá.
    const all = (await db.invoice.findMany({
        where,
        select: INVOICE_TABLE_SELECT,
        orderBy: [{ period: { year: "desc" } }, { period: { month: "desc" } }, { date: "desc" }, { id: "desc" }],
    })).map(invoiceTableRow);
    const shown = filterRows(all.filter(({ inv }) => (filters.voucherCode === null || inv.voucherCode === filters.voucherCode) && (filters.source === null || inv.source === filters.source)),
        clientInvoiceColumns(filters.category), state);
    const totals = {
        count: shown.length,
        net: sum(shown.map((r) => r.view.signedNet)),
        vat: sum(shown.map((r) => r.view.signedVat)),
        total: sum(shown.map((r) => r.view.signedTotal)),
    };
    const codes = [...new Set(all.map((r) => r.inv.voucherCode).filter((c): c is number => c !== null))].sort((a, b) => a - b);

    const window: PageWindow = pageWindow(requestedPage, shown.length);
    const pageIds = shown.slice(window.skip, window.skip + window.pageSize).map((r) => r.inv.id);
    const invoices = await db.invoice.findMany({
        where: { ...where, id: { in: pageIds } },
        include: { issued: { select: { id: true } }, period: { select: { id: true, month: true, year: true, status: true } } },
    });
    invoices.sort((a, b) => pageIds.indexOf(a.id) - pageIds.indexOf(b.id));
    return { invoices, window, totals, periods, codes };
}
