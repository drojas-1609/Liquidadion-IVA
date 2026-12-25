import type { Prisma } from "@prisma/client";
import { purchaseExpense } from "../accounting/journal-books";
import { VOUCHER_TYPES } from "../arca/catalogs";
import { D, sum, ZERO } from "../decimal";
import { isModeled, voucherSign } from "../invoice-model";
import type { CapRow } from "./monotributo-cap";
import { NONE } from "./types";

export const VOUCHER = new Map(VOUCHER_TYPES.map((v) => [v.code, v]));
export const z = (v: Prisma.Decimal | null | undefined) => (v ? D(v) : ZERO);

export const PURCHASE_SELECT = {
    id: true, category: true, voucherCode: true, vatAmount: true, totalAmount: true, purchaseCreditConcept: true, counterpartyDocType: true, counterpartyDocNumber: true, counterpartyName: true,
    taxedNetAmount: true, totalVatAmount: true, directComputableVatCreditAmount: true, netWithoutVatBreakdownAmount: true, nonTaxedAmount: true, exemptAmount: true,
    municipalPerceptionAmount: true, internalTaxesAmount: true, otherTaxesAmount: true, voucherTotalAmount: true, netAmount: true,
} satisfies Prisma.InvoiceSelect;
type Purchase = Prisma.InvoiceGetPayload<{ select: typeof PURCHASE_SELECT }>;

/** Gasto de una compra, sin el IVA que se computa. conditions: tipo y número de documento → condición frente al IVA de la ficha. */
export function purchaseRow(i: Purchase, globalVat: Prisma.Decimal, conditions: ReadonlyMap<string, number | null>): CapRow {
    const amount = isModeled(i)
        ? purchaseExpense({ taxedNet: z(i.taxedNetAmount), netWithoutVat: z(i.netWithoutVatBreakdownAmount), nonTaxed: z(i.nonTaxedAmount), exempt: z(i.exemptAmount), municipalPerception: z(i.municipalPerceptionAmount), otherTaxes: z(i.otherTaxesAmount), totalVat: z(i.totalVatAmount), directComputable: z(i.directComputableVatCreditAmount), globalVat }).plus(z(i.internalTaxesAmount)).times(voucherSign(i.voucherCode!))
        : i.totalAmount.minus(i.vatAmount);
    const supplier = i.counterpartyDocType !== null && i.counterpartyDocNumber && /^\w{1,20}$/.test(i.counterpartyDocNumber) ? `${i.counterpartyDocType}|${i.counterpartyDocNumber}` : NONE;
    const type = i.voucherCode === null ? undefined : VOUCHER.get(i.voucherCode);
    return { supplier, name: supplier === NONE ? "Proveedores sin documento" : i.counterpartyName ?? "", amount, capitalGoods: i.purchaseCreditConcept === "CAPITAL_GOODS",
        ...(type?.letter === "C" && { monotributista: { operation: type.kind === "INVOICE", condition: conditions.get(supplier) ?? null } }) };
}

export async function loadConditions(db: Pick<Prisma.TransactionClient, "clientCounterparty">, scope: { organizationId: string; clientId: string }) {
    const rows = await db.clientCounterparty.findMany({ where: { ...scope, vatConditionCode: { not: null } }, select: { docType: true, docNumber: true, vatConditionCode: true } });
    return new Map(rows.map((r) => [`${r.docType}|${r.docNumber}`, r.vatConditionCode]));
}

/** Compras de un ejercicio, para el tope de monotributistas en sociedades. */
export async function loadPurchases(db: Prisma.TransactionClient, scope: { organizationId: string; clientId: string }, from: Date, to: Date): Promise<CapRow[]> {
    const where = { organizationId: scope.organizationId, category: "PURCHASES", period: { clientId: scope.clientId }, voucherDate: { gte: from, lte: to } } satisfies Prisma.InvoiceWhereInput;
    const [invoices, vat, conditions] = await Promise.all([db.invoice.findMany({ where, select: PURCHASE_SELECT }), db.invoiceVatLine.findMany({ where: { creditAllocation: "GLOBAL_PRORATION", invoice: where }, select: { invoiceId: true, vatAmount: true } }), loadConditions(db, scope)]);
    const vatOf = Map.groupBy(vat, (l) => l.invoiceId);
    return invoices.map((i) => purchaseRow(i, sum((vatOf.get(i.id) ?? []).map((l) => l.vatAmount)), conditions));
}
