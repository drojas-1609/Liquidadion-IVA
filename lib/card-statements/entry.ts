/**
 * Asiento mensual de una TARJETA DE CRÉDITO (función pura). Pagos y
 * conciliación, fase 3; decisiones del estudio del 30/11/2026:
 *
 *  · Consumo en un pago, impuesto, interés o devolución:
 *      Debe imputación (gasto, ficha, percepción…) / Haber Tarjeta a pagar.
 *  · Compra en cuotas — se registra POR EL TOTAL AL INICIO. En la primera
 *    aparición del plan (cuota k de N):
 *      Debe imputación por (N − k + 1) cuotas
 *      Haber Tarjeta a pagar por la cuota del mes
 *      Haber Cuotas a vencer por las (N − k) restantes.
 *    En los resúmenes siguientes: Debe Cuotas a vencer / Haber Tarjeta a pagar.
 *    En la última cuota, la diferencia de redondeo del plan se ajusta contra la
 *    imputación.
 *  · Dólares: al tipo de cambio cargado al confirmar el resumen.
 *  · Sin imputar: Partidas pendientes de imputación (se regenera al imputar).
 * El pago de la tarjeta NO va acá: sale del extracto bancario (Debe Tarjeta a
 * pagar / Haber Banco).
 */
import type { Prisma } from "@prisma/client";
import { roundMoney, ZERO } from "../decimal";
import { assertBalanced, lastDayOfMonth, type DraftEntry, type DraftLine } from "../accounting/journal";
import type { CardItemKind } from "./parse";

type Dec = Prisma.Decimal;

export interface CardEntryMovement {
    /** Aumento de la deuda (positivo) o devolución (negativo). */
    ars: Dec;
    usd: Dec;
    /** Tipo de cambio del resumen del movimiento (obligatorio si hay dólares). */
    exchangeRate: Dec | null;
    kind: CardItemKind;
    installment: { n: number; of: number } | null;
    /**
     * Plan de cuotas: `first` = es la primera aparición cargada del plan;
     * `residual` (sólo en la última cuota) = total reconocido al inicio − suma de
     * las cuotas del plan, en pesos.
     */
    plan?: { first: boolean; residual: Dec | null; residualImputation?: { accountId: string; counterpartyId: string | null } | null };
    /** null = pendiente de imputar. */
    imputation: { accountId: string; counterpartyId: string | null } | null;
}

export interface CardEntryAccounts {
    /** «Tarjeta de crédito a pagar» de esta tarjeta. */
    card: string;
    /** «Tarjeta de crédito - cuotas a vencer». */
    installments: string;
    suspense: string;
}

export class CardEntryError extends Error {}

export function pesosOf(m: Pick<CardEntryMovement, "ars" | "usd" | "exchangeRate">): Dec {
    if (!m.usd.isZero() && !m.exchangeRate) throw new CardEntryError("Falta el tipo de cambio del resumen para pasar los consumos en dólares a pesos.");
    return roundMoney(m.usd.isZero() ? m.ars : m.ars.plus(m.usd.times(m.exchangeRate!)));
}

export function buildCardEntry(input: { year: number; month: number; label: string; movements: readonly CardEntryMovement[]; accounts: CardEntryAccounts; describe: (accountId: string, counterpartyId: string | null) => string }): DraftEntry | null {
    if (input.movements.length === 0) return null;
    const a = input.accounts;
    const net = new Map<string, { accountId: string; counterpartyId: string | null; net: Dec; n: number }>();
    const add = (accountId: string, counterpartyId: string | null, v: Dec) => {
        const value = roundMoney(v);
        if (value.isZero()) return;
        const key = `${accountId}|${counterpartyId ?? ""}`;
        const g = net.get(key) ?? { accountId, counterpartyId, net: ZERO, n: 0 };
        g.net = g.net.plus(value);
        g.n += 1;
        net.set(key, g);
    };
    let pending = 0;
    for (const m of input.movements) {
        const pesos = pesosOf(m);
        const imp = m.imputation ?? { accountId: a.suspense, counterpartyId: null };
        if (!m.imputation) pending++;
        if (m.kind === "INSTALLMENT" && m.installment) {
            if (m.plan?.first) {
                const remaining = m.installment.of - m.installment.n;
                add(imp.accountId, imp.counterpartyId, pesos.times(remaining + 1));
                add(a.installments, null, pesos.times(remaining).neg());
            } else {
                add(a.installments, null, pesos);
            }
            if (m.plan?.residual && !m.plan.residual.isZero()) {
                // Lo reconocido al inicio difiere de lo cobrado en cuotas: se ajusta la imputación de la PRIMERA cuota
                // (donde se reconoció el total); sin dato, la de esta cuota.
                const target = m.plan.residualImputation === undefined ? imp : (m.plan.residualImputation ?? { accountId: a.suspense, counterpartyId: null });
                add(a.installments, null, m.plan.residual);
                add(target.accountId, target.counterpartyId, m.plan.residual.neg());
            }
        } else {
            add(imp.accountId, imp.counterpartyId, pesos);
        }
        add(a.card, null, pesos.neg());
    }
    const order = (accountId: string) => (accountId === a.card ? "3" : accountId === a.installments ? "2" : "1");
    const lines: DraftLine[] = [...net.values()]
        .filter((g) => !g.net.isZero())
        .sort((x, y) => (order(x.accountId) + input.describe(x.accountId, x.counterpartyId)).localeCompare(order(y.accountId) + input.describe(y.accountId, y.counterpartyId)))
        .map((g) => {
            const memo = `${input.describe(g.accountId, g.counterpartyId)} (${g.n} mov.)`;
            return g.net.isPositive()
                ? { accountId: g.accountId, debit: g.net, credit: ZERO, memo, counterpartyId: g.counterpartyId }
                : { accountId: g.accountId, debit: ZERO, credit: g.net.abs(), memo, counterpartyId: g.counterpartyId };
        });
    if (lines.length === 0) return null;
    const entry: DraftEntry = {
        kind: "CARD_STATEMENT",
        date: lastDayOfMonth(input.year, input.month),
        description: `${input.label} · resumen ${String(input.month).padStart(2, "0")}/${input.year}${pending > 0 ? ` (${pending} pendientes en la cuenta transitoria)` : ""}`,
        lines,
    };
    assertBalanced(entry);
    return entry;
}

export const cardEntrySourceKey = (financialAccountId: string, year: number, month: number) => `CARD:${financialAccountId}:${year}-${String(month).padStart(2, "0")}`;
