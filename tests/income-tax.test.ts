import { describe, expect, it } from "vitest";
import { D, ZERO } from "../lib/decimal";
import { summarize, type ExpenseRow, type IncomeRow } from "../lib/income-tax/summary";
import { EMPTY_YEAR, isHumanCuit, parseYearData, type YearData } from "../lib/income-tax/types";

const sale = (activity: string, amount: number, month = 1): IncomeRow => ({ month, activity, amount: D(amount) });
const buy = (supplier: string, amount: number, over: Partial<ExpenseRow> = {}): ExpenseRow => ({ month: 1, supplier, name: supplier, amount: D(amount), capitalGoods: false, proratedVat: ZERO, ...over });
const data = (over: Partial<YearData>): YearData => ({ ...EMPTY_YEAR, ...over });

describe("resumen de Ganancias", () => {
    it("reparte por categoría, resta las notas de crédito y deja a la vista lo que falta asignar", () => {
        const r = summarize([sale("691001", 1000), sale("691001", -100), sale("471000", 500), sale("-", 70)], [buy("80|1", 200), buy("80|2", 50), buy("80|3", 30)],
            data({ activities: { "691001": 4, "471000": 3 }, suppliers: { "80|1": 3, "80|2": 0 } }), 12);
        expect(r.categories).toEqual([
            { category: 3, income: "500.00", incomeAdjustments: "0.00", expense: "200.00", expenseAdjustments: "0.00", net: "300.00" },
            { category: 4, income: "900.00", incomeAdjustments: "0.00", expense: "0.00", expenseAdjustments: "0.00", net: "900.00" },
        ]);
        expect(r).toMatchObject({ incomePending: "70.00", expensePending: "30.00", notDeductible: "50.00", defaultExpense: null });
    });
    it("con una sola categoría de ingresos los gastos van a ésa; una actividad sin categoría lo impide", () => {
        expect(summarize([sale("1", 100)], [buy("80|1", 40)], data({ activities: { "1": 4 } }), 12).categories[0]).toMatchObject({ category: 4, expense: "40.00", net: "60.00" });
        expect(summarize([sale("1", 100), sale("2", 1)], [buy("80|1", 40)], data({ activities: { "1": 4 } }), 12).expensePending).toBe("40.00");
    });
    it("los bienes de uso no son gasto del año; los ajustes suman o restan según el motivo", () => {
        const r = summarize([sale("1", 100)], [buy("80|1", 900, { capitalGoods: true }), buy("80|2", 10, { proratedVat: D(2) })], data({ activities: { "1": 4 }, adjustments: [
            { side: "INCOME", category: 4, reason: "PRIOR_YEAR", amount: "30", note: "" }, { side: "INCOME", category: 4, reason: "OTHER_YEAR", amount: "20.50", note: "" }, { side: "EXPENSE", category: 4, reason: "AMORTIZATION", amount: "5", note: "" },
        ] }), 12);
        expect(r.categories).toEqual([{ category: 4, income: "100.00", incomeAdjustments: "9.50", expense: "10.00", expenseAdjustments: "5.00", net: "94.50" }]);
        expect(r).toMatchObject({ capitalGoods: "900.00", proratedVat: "2.00" });
    });
    it("avisa los meses sin datos hasta el mes en curso", () => {
        const r = summarize([sale("1", 1, 2)], [buy("80|1", 1, { month: 3 })], EMPTY_YEAR, 3);
        expect([r.monthsWithoutSales, r.monthsWithoutPurchases]).toEqual([[1, 3], [1, 2]]);
    });
});

describe("datos del año", () => {
    const adj = { side: "INCOME", category: 4, reason: "PRIOR_YEAR", amount: "10.00", note: " x " };
    it("acepta lo válido y limpia la nota", () => expect(parseYearData({ ...EMPTY_YEAR, adjustments: [adj], extra: 1 })).toEqual({ ok: true, value: { ...EMPTY_YEAR, adjustments: [{ ...adj, note: "x" }] } }));
    it.each([
        ["categoría inexistente", { activities: { "1": 5 } }], ["código raro", { activities: { __proto__x: 4 } }], ["proveedor raro", { suppliers: { "a b": 3 } }],
        ["importe cero", { adjustments: [{ ...adj, amount: "0.00" }] }], ["importe negativo", { adjustments: [{ ...adj, amount: "-5" }] }], ["motivo heredado", { adjustments: [{ ...adj, reason: "toString" }] }],
        ["amortización de ingresos", { adjustments: [{ ...adj, reason: "AMORTIZATION" }] }], ["sin ajustes", { adjustments: null }],
    ])("rechaza %s", (_, over) => expect(parseYearData({ ...EMPTY_YEAR, ...over }).ok).toBe(false));
    it("persona humana por CUIT", () => expect(["20-12345678-6", "27333333334", "30-99999999-5", "20"].map(isHumanCuit)).toEqual([true, true, false, false]));
});
