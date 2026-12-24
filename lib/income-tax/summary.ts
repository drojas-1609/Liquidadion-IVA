import type { Prisma } from "@prisma/client";
import { D, ZERO } from "../decimal";
import { CATEGORIES, NONE, SUBTRACTS, type Category, type YearData } from "./types";

type Dec = Prisma.Decimal;
export interface IncomeRow { month: number; activity: string; amount: Dec }
export interface ExpenseRow { month: number; supplier: string; name: string; amount: Dec; capitalGoods: boolean; proratedVat: Dec }

/**
 * Ingresos y gastos del año por categoría, antes de deducciones personales. La fecha es la de emisión, como en el
 * Módulo 1 de la declaración de ARCA; lo que corresponde a otro año entra como ajuste.
 */
export function summarize(income: readonly IncomeRow[], expenses: readonly ExpenseRow[], data: YearData, monthsElapsed: number) {
    const totals = new Map(CATEGORIES.map((c) => [c, { income: ZERO, incomeAdjustments: ZERO, expense: ZERO, expenseAdjustments: ZERO }]));
    const byActivity = new Map<string, Dec>();
    const bySupplier = new Map<string, { name: string; amount: Dec }>();
    const months = new Map(Array.from({ length: 12 }, (_, i) => [i + 1, { sales: 0, purchases: 0 }]));
    let incomePending = ZERO, expensePending = ZERO, notDeductible = ZERO, capitalGoods = ZERO, proratedVat = ZERO;

    for (const r of income) {
        months.get(r.month)!.sales++;
        byActivity.set(r.activity, (byActivity.get(r.activity) ?? ZERO).plus(r.amount));
    }
    for (const [activity, amount] of byActivity) {
        const c = data.activities[activity];
        if (c) totals.get(c)!.income = totals.get(c)!.income.plus(amount);
        else incomePending = incomePending.plus(amount);
    }
    // Con una sola categoría de ingresos, los gastos van a ésa sin preguntar.
    const used = new Set([...byActivity.keys()].map((a) => data.activities[a]));
    const only: Category | null = used.size === 1 ? [...used][0] ?? null : null;
    const defaultExpense = data.defaultExpense ?? only;

    for (const r of expenses) {
        months.get(r.month)!.purchases++;
        proratedVat = proratedVat.plus(r.proratedVat);
        // Se amortiza (arts. 87 y 88): no es gasto del año por su total.
        if (r.capitalGoods) { capitalGoods = capitalGoods.plus(r.amount); continue; }
        const s = bySupplier.get(r.supplier);
        bySupplier.set(r.supplier, { name: s?.name || r.name, amount: (s?.amount ?? ZERO).plus(r.amount) });
    }
    for (const [supplier, { amount }] of bySupplier) {
        const c = data.suppliers[supplier] ?? defaultExpense;
        if (c === 0) notDeductible = notDeductible.plus(amount);
        else if (c) totals.get(c)!.expense = totals.get(c)!.expense.plus(amount);
        else expensePending = expensePending.plus(amount);
    }
    for (const a of data.adjustments) {
        const t = totals.get(a.category)!, key = a.side === "INCOME" ? "incomeAdjustments" : "expenseAdjustments";
        t[key] = t[key].plus(D(a.amount).times(SUBTRACTS.includes(a.reason) ? -1 : 1));
    }
    const money = (d: Dec) => d.toFixed(2);
    return {
        categories: CATEGORIES.flatMap((category) => {
            const t = totals.get(category)!;
            if (Object.values(t).every((v) => v.isZero())) return [];
            return [{ category, income: money(t.income), incomeAdjustments: money(t.incomeAdjustments), expense: money(t.expense), expenseAdjustments: money(t.expenseAdjustments),
                net: money(t.income.plus(t.incomeAdjustments).minus(t.expense).minus(t.expenseAdjustments)) }];
        }),
        activities: [...byActivity].map(([code, amount]) => ({ code, amount: money(amount) })).sort((a, b) => Number(b.amount) - Number(a.amount)),
        suppliers: [...bySupplier].map(([key, s]) => ({ key, name: s.name, amount: money(s.amount) })).sort((a, b) => Number(b.amount) - Number(a.amount)),
        defaultExpense,
        incomePending: money(incomePending), expensePending: money(expensePending), notDeductible: money(notDeductible), capitalGoods: money(capitalGoods), proratedVat: money(proratedVat),
        monthsWithoutSales: [...months].filter(([m, n]) => m <= monthsElapsed && n.sales === 0).map(([m]) => m),
        monthsWithoutPurchases: [...months].filter(([m, n]) => m <= monthsElapsed && n.purchases === 0).map(([m]) => m),
    };
}
export type IncomeTaxSummary = ReturnType<typeof summarize>;
export const activityKey = (code: string | null) => code ?? NONE;
