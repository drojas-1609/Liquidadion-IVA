import { describe, expect, it } from "vitest";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type IncomeKind, type YearData } from "@/lib/income-tax/types";

/** Datos sintéticos. */
const rent = (kind: IncomeKind, amount: string, expenses = "0.00") => ({ kind, amount, expenses, note: "" });
const run = (over: Partial<YearData>) => { const data = { ...EMPTY_YEAR, ...over }; return computeTax(summarize([], [], data, 12), data, 2025)!; };
const step = (r: ReturnType<typeof run>, label: string) => r.steps.find((s) => s.label.startsWith(label));
const LOCAL = rent("RENT", "20000000.00"), ABROAD = rent("FOREIGN", "10000000.00"), SALES = rent("FOREIGN_SALES", "4000000.00", "1000000.00");

describe("deducciones generales del exterior", () => {
    it("equivalen a menos renta del exterior y no tocan la argentina", () => {
        const r = run({ incomes: [LOCAL, ABROAD], foreignDeductions: { PENSION: "1000000.00", OTHER: "2000000.00" } }), same = run({ incomes: [LOCAL, rent("FOREIGN", "7000000.00")] });
        expect([r.tax, r.result, r.periodResult, r.foreignLoss]).toEqual([same.tax, same.result, same.periodResult, "0.00"]);
        expect(step(r, "Deducciones generales del exterior")).toMatchObject({ amount: "-3000000.00" });
    });
    it("bajan primero la escala, después las ventas al 15 % y lo que sobra es pérdida", () => {
        const r = run({ incomes: [LOCAL, ABROAD, SALES], foreignDeductions: { INTEREST: "14000000.00" } });
        expect(r.foreignLoss).toBe("1000000.00");
        expect(r.tax).toBe(run({ incomes: [LOCAL] }).tax);
        const part = run({ incomes: [LOCAL, ABROAD, SALES], foreignDeductions: { INTEREST: "11000000.00" } });
        expect(Number(part.tax) - Number(run({ incomes: [LOCAL] }).tax)).toBeCloseTo(2000000 * 0.15, 2);
    });
    it("se restan antes que las pérdidas de años anteriores, que quedan para después", () => {
        const r = run({ incomes: [ABROAD], foreignDeductions: { OTHER: "9500000.00" }, foreign: { losses: { 2024: "2000000.00" }, credits: {} } });
        expect(Number(r.foreignLossesLeft["2024"])).toBeGreaterThan(0);
        expect(r.foreignLoss).toBe("0.00");
    });
    it("sin rentas del exterior son pérdida; con resultado negativo se suman", () => {
        expect(run({ incomes: [LOCAL], foreignDeductions: { OTHER: "500.00" } })).toMatchObject({ foreignLoss: "500.00", foreignShare: null, tax: run({ incomes: [LOCAL] }).tax });
        expect(run({ incomes: [rent("FOREIGN", "100.00", "300.00")], foreignDeductions: { OTHER: "50.00" } }).foreignLoss).toBe("250.00");
    });
    it("muestra la parte del exterior en los ingresos brutos", () => {
        expect(run({ incomes: [rent("RENT", "3000.00"), rent("FOREIGN", "1000.00")] }).foreignShare).toBe("25.00");
        expect(run({ incomes: [rent("PENSION", "3000.00"), rent("FOREIGN", "1000.00")] }).foreignShare).toBe("25.00");
    });
    it("carga: los años viejos se leen igual y rechaza renglones raros", () => {
        const { foreignDeductions, ...old } = EMPTY_YEAR;
        expect(foreignDeductions).toEqual({});
        expect(parseYearData(old)).toEqual({ ok: true, value: EMPTY_YEAR });
        for (const d of [{ DONATIONS: "1.00" }, { OTHER: "-1.00" }, { OTHER: "0.00" }]) expect(parseYearData({ ...EMPTY_YEAR, foreignDeductions: d }).ok).toBe(false);
    });
});
