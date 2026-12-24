import "server-only";
import { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { computeVoucherTotal, iibbSalesBase, legacyColumnsFor, type InvoiceModelData, type VoucherAmounts } from "../invoice-model";
import { manualInvoiceColumns } from "../invoice-write";
import type { InvoiceV2Data } from "../api-input";
import type { ManualInvoiceData } from "../manual-invoice";
import { buyerTypeForLetter, buyerTypeFromVatCondition } from "../vat-export/classification";
import type { Authorization } from "./emit";
import type { Voucher } from "./voucher";

/** Lo que clasifica a cada renglón: sale del catálogo de productos y servicios del cliente. */
export interface LineClass { kind: "PRODUCT" | "SERVICE"; activityCode: string | null; iibbActivityCode: string | null }
type Dec = Prisma.Decimal;

/** Reparte un total según pesos; el centavo de diferencia va al renglón más grande, para que la suma dé exacta. */
export function allocate(total: Dec, weights: readonly Dec[]): Dec[] {
    const all = sum(weights);
    if (!weights.length || all.isZero()) return weights.map(() => ZERO);
    const parts = weights.map((w) => roundMoney(total.times(w).div(all)));
    const top = weights.reduce((m, w, i) => (w.greaterThan(weights[m]) ? i : m), 0);
    parts[top] = parts[top].plus(total.minus(sum(parts)));
    return parts;
}

/**
 * La venta como la registra el período: en pesos (igual que lo que trae el importador) y con cada renglón en su
 * actividad. La suma de los renglones es, al centavo, el neto, el IVA y lo exento del comprobante.
 */
export function salesRecord(v: Voucher, auth: Pick<Authorization, "number" | "rate">, classes: readonly LineClass[], scope: { organizationId: string; clientId: string; periodId: string }) {
    if (classes.length !== v.lines.length) throw new Error("registro de venta: falta clasificar renglones");
    const pesos = (d: Dec) => roundMoney(d.times(auth.rate));
    const items = v.lines.map((l, position) => ({
        ...classes[position], position, organizationId: scope.organizationId, description: l.description,
        vatRateCode: null as number | null, netAmount: ZERO, vatAmount: ZERO, exemptAmount: ZERO, nonTaxedAmount: ZERO,
    }));
    const spread = (match: (i: number) => boolean, total: Dec, field: "netAmount" | "vatAmount" | "exemptAmount" | "nonTaxedAmount") => {
        const at = v.lines.flatMap((_, i) => (match(i) ? [i] : []));
        allocate(total, at.map((i) => v.lines[i].amount)).forEach((part, k) => { items[at[k]][field] = part; });
    };
    const vatLines = v.vat.map((t) => {
        const net = pesos(t.base), vat = pesos(t.amount), match = (i: number) => v.lines[i].vat === t.rate;
        spread(match, net, "netAmount");
        spread(match, vat, "vatAmount");
        items.forEach((item, i) => { if (match(i)) item.vatRateCode = t.id; });
        return { vatRateCode: t.id, netAmount: net, vatAmount: vat, creditAllocation: "NOT_APPLICABLE" as const, computableVatAmount: null, computableOverridden: false };
    });
    // Exportación: el Libro IVA la registra al 0 %, con su código de operación.
    if (v.letter === "E") {
        const net = pesos(v.totals.net);
        spread(() => true, net, "netAmount");
        items.forEach((item) => { item.vatRateCode = 3; });
        vatLines.push({ vatRateCode: 3, netAmount: net, vatAmount: ZERO, creditAllocation: "NOT_APPLICABLE", computableVatAmount: null, computableOverridden: false });
    }
    const without = vatLines.length ? ZERO : pesos(v.totals.net), exempt = pesos(v.totals.exempt), untaxed = pesos(v.totals.untaxed);
    if (!vatLines.length) spread((i) => v.lines[i].vat === null, without, "netAmount");
    spread((i) => v.lines[i].vat === "EXENTO", exempt, "exemptAmount");
    spread((i) => v.lines[i].vat === "NO_GRAVADO", untaxed, "nonTaxedAmount");

    const amounts: VoucherAmounts = {
        taxedNetAmount: sum(vatLines.map((l) => l.netAmount)), totalVatAmount: sum(vatLines.map((l) => l.vatAmount)), netWithoutVatBreakdownAmount: without,
        nonTaxedAmount: untaxed, exemptAmount: exempt, vatPerceptionAmount: ZERO, nationalPerceptionAmount: ZERO, iibbPerceptionAmount: ZERO,
        municipalPerceptionAmount: ZERO, internalTaxesAmount: ZERO, otherTaxesAmount: ZERO,
    };
    const model: InvoiceModelData = {
        ...amounts, category: "SALES", voucherCode: v.code, pointOfSale: v.point, number: auth.number, voucherDate: new Date(`${v.date}T00:00:00.000Z`),
        counterpartyDocType: v.receiver.docType, counterpartyDocNumber: v.receiver.doc, counterpartyName: v.receiver.name, currencyCode: "PES", exchangeRate: D(1),
        directComputableVatCreditAmount: ZERO, reportedComputableVatCreditAmount: null, grossIncomeTaxBaseAmount: iibbSalesBase(amounts, v.code), voucherTotalAmount: computeVoucherTotal(amounts),
        turivaRefundAmount: ZERO, lidSection: "GENERAL",
        // Sin ninguna alícuota y discriminando IVA (A o B), el Libro IVA pide el motivo: exenta o no gravada.
        operationCode: v.letter === "E" ? "X" : v.letter === "C" || vatLines.length ? null : exempt.isZero() ? "N" : "E", vatLines,
    };
    const largest = items.reduce((m, i) => (sum([i.netAmount, i.exemptAmount, i.nonTaxedAmount]).greaterThan(sum([m.netAmount, m.exemptAmount, m.nonTaxedAmount])) ? i : m));
    const buyer = buyerTypeFromVatCondition(v.receiver.condition), forced = buyerTypeForLetter(v.code, buyer, v.receiver.condition);
    const resolved = { model, legacy: legacyColumnsFor(model), voucherVariant: v.letter === "A" && !v.fce ? "NONE" : null, turivaRelationCode: null, counterpartyVatConditionCode: v.receiver.condition, numberTo: auth.number };
    const invoice = {
        ...manualInvoiceColumns({ input: { category: "SALES", pointOfSale: v.point, number: auth.number } as InvoiceV2Data, resolved: resolved as unknown as ManualInvoiceData, ...scope }),
        // Los controles por comprobante miran esta actividad; los cálculos, la de cada renglón.
        activityCode: largest.activityCode, saleOperationType: "GOODS_SERVICES" as const, buyerType: (forced === undefined ? buyer : forced) as Prisma.InvoiceUncheckedCreateInput["buyerType"],
    };
    return { invoice, vatLines, items };
}
