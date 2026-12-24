/**
 * Asientos mensuales del Libro de compras y del Libro de ventas POR CONTRAPARTE
 * (funciones puras). Dejan en Proveedores / Deudores por ventas el saldo de cada
 * ficha, que los pagos y cobros del módulo de conciliación cancelan.
 *
 * Compras (por comprobante, con el signo del tipo: las notas de crédito restan):
 *  Debe  gasto (neto + no gravado + exento + otros tributos + IVA no computable)
 *  Debe  IVA crédito fiscal (computable directo + IVA sujeto a prorrateo global)
 *  Debe  percepciones de IVA, IIBB y nacionales · impuestos internos
 *  Haber contrapartida de la ficha (Proveedores) por el total
 *  Ajuste de período: el IVA crédito del asiento se lleva EXACTAMENTE al crédito
 *  de compras de la liquidación (prorrateo global redondeado una vez sobre el
 *  período); la diferencia va a las cuentas de gasto en proporción a su IVA
 *  sujeto a prorrateo. Sin IVA sujeto a prorrateo, una diferencia es un error.
 * Ventas:
 *  Debe  contrapartida de la ficha (Deudores por ventas) por el total
 *  Haber ventas gravadas · ventas exentas / no gravadas · IVA débito fiscal
 *  Haber percepciones e impuestos cobrados → «Retenciones y percepciones a
 *  depositar» (decisión del estudio, 29/11/2026; si el plan no la tiene, a
 *  partidas pendientes con aviso)
 *  Debe  IVA crédito fiscal TurIVA / Haber la ficha, en los comprobantes T con
 *  el período incluido en el régimen (el turista no paga el IVA).
 *  El IVA débito y el crédito TurIVA deben coincidir con los de la liquidación;
 *  el asiento de IVA (VAT_POSITION) cancela ese crédito.
 */
import type { Prisma } from "@prisma/client";
import { roundMoney, sum, ZERO } from "../decimal";
import { assertBalanced, lastDayOfMonth, type DraftEntry, type DraftLine } from "./journal";

type Dec = Prisma.Decimal;

export interface BookAccounts {
    vatCredit: string;
    vatDebit: string;
    vatPerceptions: string;
    iibbPerceptions: string;
    nationalPerceptions: string;
    internalTaxes: string;
    salesTaxed: string;
    salesExempt: string;
    suspense: string;
    /** «Retenciones y percepciones a depositar» (percepciones cobradas en ventas). */
    collectedTaxes?: string;
}

export interface BookCounterparty {
    /** Ficha (null = sin ficha / consumidor final: línea genérica). */
    id: string | null;
    label: string;
    /** Cuenta contrapartida (id del plan). */
    contraAccountId: string;
}

export interface PurchaseRow {
    sign: 1 | -1;
    counterparty: BookCounterparty;
    expenseAccountId: string;
    taxedNet: Dec; netWithoutVat: Dec; nonTaxed: Dec; exempt: Dec;
    totalVat: Dec; directComputable: Dec; globalVat: Dec;
    vatPerception: Dec; nationalPerception: Dec; iibbPerception: Dec; municipalPerception: Dec;
    internalTaxes: Dec; otherTaxes: Dec;
    total: Dec;
}

/** Gasto de una compra, sin signo ni impuestos internos: importes, tributos y el IVA que no se computa. */
export function purchaseExpense(r: Pick<PurchaseRow, "taxedNet" | "netWithoutVat" | "nonTaxed" | "exempt" | "municipalPerception" | "otherTaxes" | "totalVat" | "directComputable" | "globalVat">): Dec {
    return sum([r.taxedNet, r.netWithoutVat, r.nonTaxed, r.exempt, r.municipalPerception, r.otherTaxes, r.totalVat.minus(r.directComputable).minus(r.globalVat)]);
}

export interface SaleRow {
    sign: 1 | -1;
    counterparty: BookCounterparty;
    taxedNet: Dec; netWithoutVat: Dec; nonTaxed: Dec; exempt: Dec;
    totalVat: Dec;
    /** Percepciones, impuestos internos y otros tributos cobrados. */
    collectedTaxes: Dec;
    /**
     * Crédito fiscal TurIVA (comprobantes T con el período incluido en el
     * régimen): el IVA del comprobante, que el turista extranjero no paga.
     */
    turivaCredit: Dec;
    total: Dec;
}

export class BookConsistencyError extends Error {}

const mm = (m: number) => String(m).padStart(2, "0");

class Lines {
    private map = new Map<string, { accountId: string; counterpartyId: string | null; net: Dec; n: number; memo: string }>();
    /** net > 0 = Debe. */
    add(accountId: string, net: Dec, memo: string, counterpartyId: string | null = null) {
        if (net.isZero()) return;
        const key = `${accountId}|${counterpartyId ?? ""}`;
        const g = this.map.get(key) ?? { accountId, counterpartyId, net: ZERO, n: 0, memo };
        g.net = g.net.plus(net);
        g.n += 1;
        this.map.set(key, g);
    }
    sumFor(accountId: string): Dec {
        return sum([...this.map.values()].filter((g) => g.accountId === accountId).map((g) => g.net));
    }
    toLines(order: (a: { accountId: string; counterpartyId: string | null }) => string): DraftLine[] {
        return [...this.map.values()]
            .map((g) => ({ ...g, net: roundMoney(g.net) }))
            .filter((g) => !g.net.isZero())
            .sort((a, b) => order(a).localeCompare(order(b)))
            .map((g) => (g.net.isPositive()
                ? { accountId: g.accountId, debit: g.net, credit: ZERO, memo: `${g.memo} (${g.n} comp.)`, counterpartyId: g.counterpartyId }
                : { accountId: g.accountId, debit: ZERO, credit: g.net.abs(), memo: `${g.memo} (${g.n} comp.)`, counterpartyId: g.counterpartyId }));
    }
}

/** Reparte `amount` entre claves según pesos (resto mayor, a centavos). */
export function allocate(amount: Dec, weights: Map<string, Dec>): Map<string, Dec> {
    const total = sum([...weights.values()]);
    const out = new Map<string, Dec>();
    if (total.isZero()) return out;
    const cents = roundMoney(amount).times(100);
    const parts = [...weights].map(([k, w]) => {
        const exact = cents.times(w).div(total);
        const base = exact.isNegative() ? exact.ceil() : exact.floor();
        return { k, base, frac: exact.minus(base).abs() };
    });
    let rest = cents.minus(sum(parts.map((f) => f.base)));
    const step = rest.isNegative() ? -1 : 1;
    for (const f of [...parts].sort((x, y) => y.frac.comparedTo(x.frac))) {
        if (rest.isZero()) break;
        f.base = f.base.plus(step);
        rest = rest.minus(step);
    }
    for (const f of parts) out.set(f.k, f.base.div(100));
    return out;
}

export function buildPurchasesBookEntry(input: { year: number; month: number; rows: readonly PurchaseRow[]; accounts: BookAccounts; targetVatCredit: Dec; describe: (accountId: string) => string }): DraftEntry | null {
    const { accounts: a } = input;
    if (input.rows.length === 0) return null;
    const p = `${mm(input.month)}/${input.year}`;
    const L = new Lines();
    const globalByExpense = new Map<string, Dec>();
    for (const r of input.rows) {
        const s = r.sign;
        const expense = purchaseExpense(r);
        L.add(r.expenseAccountId, expense.times(s), input.describe(r.expenseAccountId));
        L.add(a.vatCredit, r.directComputable.plus(r.globalVat).times(s), "IVA crédito fiscal");
        L.add(a.vatPerceptions, r.vatPerception.times(s), "Percepciones de IVA");
        L.add(a.iibbPerceptions, r.iibbPerception.times(s), "Percepciones de IIBB");
        L.add(a.nationalPerceptions, r.nationalPerception.times(s), "Percepciones nacionales");
        L.add(a.internalTaxes, r.internalTaxes.times(s), "Impuestos internos");
        L.add(r.counterparty.contraAccountId, r.total.times(s).neg(), r.counterparty.label, r.counterparty.id);
        if (!r.globalVat.isZero()) globalByExpense.set(r.expenseAccountId, (globalByExpense.get(r.expenseAccountId) ?? ZERO).plus(r.globalVat));
    }
    // Ajuste al crédito de la liquidación (prorrateo global del período).
    const diff = roundMoney(input.targetVatCredit.minus(L.sumFor(a.vatCredit)));
    if (!diff.isZero()) {
        if (globalByExpense.size === 0) throw new BookConsistencyError(`El IVA crédito de los comprobantes difiere en ${diff.toFixed(2)} del crédito de la liquidación y no hay IVA sujeto a prorrateo global.`);
        L.add(a.vatCredit, diff, "Ajuste por prorrateo global del crédito");
        for (const [acc, share] of allocate(diff.neg(), globalByExpense)) L.add(acc, share, `${input.describe(acc)} · IVA no computable por prorrateo`);
    }
    const group = (g: { accountId: string; counterpartyId: string | null }) =>
        g.counterpartyId !== null || [...new Set(input.rows.map((r) => r.counterparty.contraAccountId))].includes(g.accountId) ? "9"
            : g.accountId === a.vatCredit ? "2"
                : [a.vatPerceptions, a.iibbPerceptions, a.nationalPerceptions, a.internalTaxes].includes(g.accountId) ? "3" : "1";
    const lines = L.toLines((g) => group(g) + input.describe(g.accountId) + (g.counterpartyId ?? ""));
    const entry: DraftEntry = { kind: "PURCHASES_BOOK", date: lastDayOfMonth(input.year, input.month), description: `Libro de compras ${p}`, lines };
    assertBalanced(entry);
    return entry;
}

export function buildSalesBookEntry(input: { year: number; month: number; rows: readonly SaleRow[]; accounts: BookAccounts; targetVatDebit: Dec; targetTurivaCredit: Dec }): DraftEntry | null {
    const { accounts: a } = input;
    if (input.rows.length === 0) return null;
    const p = `${mm(input.month)}/${input.year}`;
    const L = new Lines();
    for (const r of input.rows) {
        const s = r.sign;
        L.add(r.counterparty.contraAccountId, r.total.times(s), r.counterparty.label, r.counterparty.id);
        L.add(a.salesTaxed, r.taxedNet.plus(r.netWithoutVat).times(s).neg(), "Ventas gravadas");
        L.add(a.salesExempt, r.exempt.plus(r.nonTaxed).times(s).neg(), "Ventas exentas / no gravadas");
        L.add(a.vatDebit, r.totalVat.times(s).neg(), "IVA débito fiscal");
        L.add(a.collectedTaxes ?? a.suspense, r.collectedTaxes.times(s).neg(), a.collectedTaxes ? "Percepciones e impuestos cobrados a depositar" : "Percepciones e impuestos cobrados (a revisar)");
        // TurIVA: el IVA del comprobante es crédito fiscal (lo cancela el asiento de IVA) y no lo cobra el cliente.
        L.add(a.vatCredit, r.turivaCredit.times(s), "Crédito fiscal TurIVA");
        L.add(r.counterparty.contraAccountId, r.turivaCredit.times(s).neg(), r.counterparty.label, r.counterparty.id);
    }
    const debit = roundMoney(L.sumFor(a.vatDebit).neg());
    if (!debit.equals(roundMoney(input.targetVatDebit))) throw new BookConsistencyError(`El IVA débito de los comprobantes (${debit.toFixed(2)}) no coincide con el de la liquidación (${roundMoney(input.targetVatDebit).toFixed(2)}).`);
    const turiva = roundMoney(L.sumFor(a.vatCredit));
    if (!turiva.equals(roundMoney(input.targetTurivaCredit))) throw new BookConsistencyError(`El crédito TurIVA de los comprobantes (${turiva.toFixed(2)}) no coincide con el de la liquidación (${roundMoney(input.targetTurivaCredit).toFixed(2)}).`);
    const lines = L.toLines((g) => (g.counterpartyId !== null ? "0" : "1") + g.accountId + (g.counterpartyId ?? ""));
    const entry: DraftEntry = { kind: "SALES_BOOK", date: lastDayOfMonth(input.year, input.month), description: `Libro de ventas ${p}`, lines };
    assertBalanced(entry);
    return entry;
}

export const bookSourceKey = (kind: "PURCHASES_BOOK" | "SALES_BOOK", periodId: string) => `BOOK:${kind === "PURCHASES_BOOK" ? "PURCHASES" : "SALES"}:${periodId}`;
