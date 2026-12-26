import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import type { SaleLine } from "./asset-sales";
import { settleCap, type CapRow } from "./monotributo-cap";
import { CATEGORIES, kindInfo, NONE, SUBTRACTS, WAGES, type Category, type YearData } from "./types";

type Dec = Prisma.Decimal;
/** simplified: del monotributo, en un año con cambio de régimen. */
export interface IncomeRow { month: number; activity: string; amount: Dec; simplified?: boolean }
export interface ExpenseRow extends CapRow { month: number; proratedVat: Dec; simplified?: boolean; priorYear?: boolean;
    /** Ya es parte del costo de un bien de uso. */
    registered?: boolean;
    /** Compra de los 12 meses anteriores al pase al régimen general, sin IVA. null: el IVA no está discriminado. */
    transition?: Dec | null }

/**
 * Ingresos y gastos del año por categoría, antes de deducciones personales. La fecha es la de emisión, como en el
 * Módulo 1 de la declaración de ARCA; lo que corresponde a otro año entra como ajuste. Con monotributo, lo facturado
 * es renta exenta (RG 4309/18, art. 74) salvo la actividad a la que el estudio le asigne categoría.
 */
export function summarize(income: readonly IncomeRow[], expenses: readonly ExpenseRow[], data: YearData, monthsElapsed: number, monotributo = false, sales: readonly SaleLine[] = [], inflation: { fixed: string; dynamic: string } = { fixed: "0.00", dynamic: "0.00" }) {
    const totals = new Map(CATEGORIES.map((c) => [c, { income: ZERO, incomeAdjustments: ZERO, expense: ZERO, expenseAdjustments: ZERO, other: ZERO }]));
    const byActivity = new Map<string, Dec>();
    const bySupplier = new Map<string, { name: string; amount: Dec }>();
    const months = new Map(Array.from({ length: 12 }, (_, i) => [i + 1, { sales: 0, purchases: 0 }]));
    let incomePending = ZERO, expensePending = ZERO, notDeductible = ZERO, capitalGoods = ZERO, proratedVat = ZERO, exempt = ZERO, monotributoExpenses = ZERO, regimeIncome = ZERO, transition = ZERO, transitionWithVat = ZERO;
    const fromPriorYear = new Map<string, Dec>();
    // Los gastos personales y los del monotributo no son compras de la actividad gravada.
    const computable = (supplier: string) => { const c = data.suppliers[supplier] ?? defaultExpense; return c !== 0 && !(monotributo && c === null); };
    const purchases: CapRow[] = [];

    for (const r of income) {
        months.get(r.month)!.sales++;
        if (r.simplified) { regimeIncome = regimeIncome.plus(r.amount); continue; }
        byActivity.set(r.activity, (byActivity.get(r.activity) ?? ZERO).plus(r.amount));
    }
    for (const [activity, amount] of byActivity) {
        const c = data.activities[activity];
        if (c) totals.get(c)!.income = totals.get(c)!.income.plus(amount);
        else if (monotributo) exempt = exempt.plus(amount);
        else incomePending = incomePending.plus(amount);
    }
    exempt = exempt.plus(regimeIncome);
    // Con una sola categoría de ingresos, los gastos van a ésa sin preguntar.
    const used = new Set([...byActivity.keys()].map((a) => data.activities[a]));
    const only: Category | null = !monotributo && used.size === 1 ? [...used][0] ?? null : null;
    const defaultExpense = data.defaultExpense ?? only;

    for (const r of expenses) {
        if (!r.priorYear) { months.get(r.month)!.purchases++; if (!r.simplified) proratedVat = proratedVat.plus(r.proratedVat); }
        // Se amortiza (arts. 87 y 88): no es gasto del año por su total.
        if (r.capitalGoods) { if (!r.priorYear) { capitalGoods = capitalGoods.plus(r.amount); if (!r.simplified) purchases.push(r); } continue; }
        let amount = r.amount;
        if (r.simplified) {
            if (r.transition === null) transitionWithVat = transitionWithVat.plus(r.amount);
            const deducted = data.regime.priorPurchases && r.transition ? r.transition : null;
            if (r.transition && data.suppliers[r.supplier] !== 0) transition = transition.plus(r.transition);
            // Lo que no se deduce del año sigue siendo gasto del monotributo.
            if (!r.priorYear) monotributoExpenses = monotributoExpenses.plus(r.amount).minus(deducted ?? 0);
            if (!deducted) continue;
            amount = deducted;
            if (r.priorYear) fromPriorYear.set(r.supplier, (fromPriorYear.get(r.supplier) ?? ZERO).plus(deducted));
        }
        purchases.push({ ...r, amount });
        const s = bySupplier.get(r.supplier);
        bySupplier.set(r.supplier, { name: s?.name || r.name, amount: (s?.amount ?? ZERO).plus(amount) });
    }
    for (const [supplier, { amount }] of bySupplier) {
        const c = data.suppliers[supplier] ?? defaultExpense;
        if (c === 0) notDeductible = notDeductible.plus(amount);
        else if (c) totals.get(c)!.expense = totals.get(c)!.expense.plus(amount);
        else if (monotributo) monotributoExpenses = monotributoExpenses.plus(amount);
        else expensePending = expensePending.plus(amount);
    }
    const cap = settleCap(purchases.filter((p) => computable(p.supplier)), data.monotributistas);
    let capApplied = ZERO;
    for (const s of cap.suppliers) {
        const c = data.suppliers[s.key] ?? defaultExpense;
        if (!c) continue; // Falta la categoría: tampoco está sumado el gasto.
        capApplied = capApplied.plus(s.excess);
        totals.get(c)!.expenseAdjustments = totals.get(c)!.expenseAdjustments.minus(s.excess);
    }
    for (const a of data.adjustments) {
        const t = totals.get(a.category)!, key = a.side === "INCOME" ? "incomeAdjustments" : "expenseAdjustments";
        t[key] = t[key].plus(D(a.amount).times(SUBTRACTS.includes(a.reason) ? -1 : 1));
    }
    totals.get(3)!.incomeAdjustments = sum([totals.get(3)!.incomeAdjustments, inflation.fixed, inflation.dynamic]);
    const monotributoIncome = exempt;
    let derivatives = ZERO;
    for (const r of data.incomes) {
        const { scale, flat, foreign } = kindInfo(r.kind);
        if (r.kind === "DERIVATIVES") derivatives = derivatives.plus(r.amount).minus(r.expenses);
        else if (scale) totals.get(scale)!.other = totals.get(scale)!.other.plus(r.amount).minus(WAGES.includes(r.kind) ? 0 : r.expenses);
        else if (!flat && !foreign) exempt = exempt.plus(r.amount);
    }
    // Su pérdida no baja otras rentas (art. 25): la informa y arrastra computeTax.
    if (derivatives.isPositive()) totals.get(2)!.other = totals.get(2)!.other.plus(derivatives);
    for (const l of sales) totals.get(l.category)!.other = totals.get(l.category)!.other.plus(l.amount);
    const money = (d: Dec) => d.toFixed(2);
    return {
        categories: CATEGORIES.flatMap((category) => {
            const t = totals.get(category)!;
            if (Object.values(t).every((v) => v.isZero())) return [];
            return [{ category, income: money(t.income), incomeAdjustments: money(t.incomeAdjustments), expense: money(t.expense), expenseAdjustments: money(t.expenseAdjustments), other: money(t.other),
                net: money(t.income.plus(t.incomeAdjustments).minus(t.expense).minus(t.expenseAdjustments).plus(t.other)) }];
        }),
        activities: [...byActivity].map(([code, amount]) => ({ code, amount: money(amount) })).sort((a, b) => Number(b.amount) - Number(a.amount)),
        suppliers: [...bySupplier].map(([key, s]) => ({ key, name: s.name, amount: money(s.amount) })).sort((a, b) => Number(b.amount) - Number(a.amount)),
        inflation: { fixed: inflation.fixed, dynamic: inflation.dynamic },
        defaultExpense, exempt: money(exempt), monotributoIncome: money(monotributoIncome), monotributoExpenses: money(monotributoExpenses),
        incomePending: money(incomePending), expensePending: money(expensePending), notDeductible: money(notDeductible), capitalGoods: money(capitalGoods), proratedVat: money(proratedVat),
        /** Facturado como monotributista en un año con cambio: no está en activities. */
        regimeIncome: money(regimeIncome),
        /** Compras de los 12 meses anteriores al cambio; withVat no se suma. priorYear: lo deducido que se compró el año anterior. */
        transition: { amount: money(transition), withVat: money(transitionWithVat), priorYear: money(sum([...fromPriorYear].filter(([k]) => data.suppliers[k] || (data.suppliers[k] === undefined && defaultExpense)).map(([, a]) => a))) },
        /** Tope de compras a monotributistas. applied: lo que ya se sacó del gasto, como ajuste. */
        cap: { ...cap, applied: money(capApplied) },
        monthsWithoutSales: [...months].filter(([m, n]) => m <= monthsElapsed && n.sales === 0).map(([m]) => m),
        monthsWithoutPurchases: [...months].filter(([m, n]) => m <= monthsElapsed && n.purchases === 0).map(([m]) => m),
    };
}
export type IncomeTaxSummary = ReturnType<typeof summarize>;
export const activityKey = (code: string | null) => code ?? NONE;
