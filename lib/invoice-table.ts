import "server-only";
import type { Prisma } from "@prisma/client";
import { formatIsoDate, formatMoney } from "./format";
import { formatPeriodLabel } from "./period";
import { otherConceptsOf } from "./invoice-list-view";
import { normalizeInvoiceRow } from "./invoice-model";
import type { FilterColumn } from "./table-filter";

/** Lo mínimo de cada comprobante para filtrar y ordenar la lista entera. */
export const INVOICE_TABLE_SELECT = {
    id: true, category: true, type: true, entityName: true, entityCuit: true, date: true, netAmount: true, vatAmount: true, totalAmount: true, source: true,
    voucherCode: true, voucherDate: true, pointOfSale: true, number: true, counterpartyName: true, counterpartyDocNumber: true, workNote: true,
    taxedNetAmount: true, totalVatAmount: true, netWithoutVatBreakdownAmount: true, directComputableVatCreditAmount: true, grossIncomeTaxBaseAmount: true, voucherTotalAmount: true,
    exemptAmount: true, nonTaxedAmount: true, vatPerceptionAmount: true, nationalPerceptionAmount: true, iibbPerceptionAmount: true, municipalPerceptionAmount: true, internalTaxesAmount: true, otherTaxesAmount: true,
    period: { select: { month: true, year: true } },
} satisfies Prisma.InvoiceSelect;

type Light = Prisma.InvoiceGetPayload<{ select: typeof INVOICE_TABLE_SELECT }>;
export const invoiceTableRow = (inv: Light) => ({ inv, view: normalizeInvoiceRow(inv) });
export type InvoiceTableRow = ReturnType<typeof invoiceTableRow>;

const pad = (n: number, size: number) => String(n).padStart(size, "0");
const money = (d: Prisma.Decimal) => formatMoney(d.toFixed(2));

/** Columnas de las listas de ventas y compras, con el mismo texto y signo que se ven. */
export function invoiceColumns(category: "SALES" | "PURCHASES"): FilterColumn<InvoiceTableRow>[] {
    return [
        { key: "fecha", label: "Fecha", kind: "date", text: (r) => formatIsoDate(r.view.voucherDate), sort: (r) => r.view.voucherDate ?? "" },
        { key: "comprobante", label: "Tipo", kind: "options", text: (r) => r.view.voucherLabel },
        // También sin ceros, para poder escribir «7-24».
        { key: "numero", label: "Número", text: ({ inv: i }) => `${pad(i.pointOfSale, 4)}-${pad(i.number, 8)} ${i.pointOfSale}-${i.number}`, sort: ({ inv: i }) => i.pointOfSale * 1e8 + i.number },
        { key: "contraparte", label: category === "PURCHASES" ? "Proveedor" : "Cliente", text: ({ inv: i, view }) => `${view.counterpartyName} ${i.counterpartyDocNumber ?? i.entityCuit ?? ""} ${i.workNote ?? ""}` },
        { key: "neto", label: "Neto", kind: "amount", text: (r) => money(r.view.signedNet) },
        { key: "iva", label: "IVA", kind: "amount", text: (r) => money(r.view.signedVat) },
        { key: "otros", label: "Exento, no gravado y otros", text: (r) => otherConceptsOf(r.inv).map((c) => `${c.label} ${money(c.signed)}`).join(" "),
            sort: (r) => otherConceptsOf(r.inv).reduce((n, c) => n + c.signed.toNumber(), 0) },
        { key: "total", label: "Total", kind: "amount", text: (r) => money(r.view.signedTotal) },
    ];
}

/** La lista de todos los períodos agrega el período; tipo y origen usan sus propios parámetros. */
export function clientInvoiceColumns(category: "SALES" | "PURCHASES"): FilterColumn<InvoiceTableRow>[] {
    return [
        { key: "periodo", label: "Período IVA", kind: "options", text: (r) => formatPeriodLabel(r.inv.period), sort: (r) => r.inv.period.year * 100 + r.inv.period.month },
        ...invoiceColumns(category),
        { key: "origen", label: "Origen", kind: "options", text: (r) => (r.inv.source === "IMPORT" ? "Importado" : r.inv.source === "MANUAL" ? "Manual" : "—") },
    ];
}
