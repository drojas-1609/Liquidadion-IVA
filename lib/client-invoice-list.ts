import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { pageWindow, type PageWindow } from "./pagination";
import { invoiceSearchWhere } from "./invoice-search";
import { normalizeInvoiceRow } from "./invoice-model";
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
        ...(filters.voucherCode !== null ? { voucherCode: filters.voucherCode } : {}),
        ...(filters.source !== null ? { source: filters.source } : {}),
        ...(search ?? {}),
    };

    // Totales sobre todo lo filtrado (columnas mínimas para la vista única).
    const forTotals = await db.invoice.findMany({
        where,
        select: {
            category: true, voucherCode: true, netAmount: true, vatAmount: true, totalAmount: true,
            taxedNetAmount: true, totalVatAmount: true, netWithoutVatBreakdownAmount: true,
            directComputableVatCreditAmount: true, grossIncomeTaxBaseAmount: true, voucherTotalAmount: true,
        },
    });
    const views = forTotals.map((r) => normalizeInvoiceRow(r));
    const totals = {
        count: forTotals.length,
        net: sum(views.map((v) => v.signedNet)),
        vat: sum(views.map((v) => v.signedVat)),
        total: sum(views.map((v) => v.signedTotal)),
    };
    const codes = [...new Set(forTotals.map((r) => r.voucherCode).filter((c): c is number => c !== null))].sort((a, b) => a - b);

    const window: PageWindow = pageWindow(requestedPage, forTotals.length);
    const invoices = await db.invoice.findMany({
        where,
        orderBy: [{ period: { year: "desc" } }, { period: { month: "desc" } }, { date: "desc" }, { id: "desc" }],
        skip: window.skip,
        take: window.pageSize,
        include: { period: { select: { id: true, month: true, year: true, status: true } } },
    });
    return { invoices, window, totals, periods, codes };
}
