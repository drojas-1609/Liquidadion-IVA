import { describe, expect, it } from "vitest";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type IncomeKind, type YearData } from "@/lib/income-tax/types";

/** Datos sintéticos. */
const rent = (kind: IncomeKind, amount: string, expenses = "0.00") => ({ kind, amount, expenses, note: "" });
const run = (over: Partial<YearData>, indexes: Record<string, string> = {}, year = 2025) => { const data = { ...EMPTY_YEAR, ...over }; return computeTax(summarize([], [], data, 12), data, year, indexes)!; };
// Con ganancia argentina suficiente, el mínimo no imponible no baja las ventas del exterior (art. 128).
const LOCAL = rent("RENT", "20000000.00");
const flatTax = (over: Partial<YearData>, indexes = {}, year = 2025) => (Number(run({ ...over, incomes: [LOCAL, ...over.incomes!] }, indexes, year).tax) - Number(run({ incomes: [LOCAL] }, indexes, year).tax)).toFixed(2);
const LOST = rent("FOREIGN_PROPERTY", "5000000.00", "15000000.00");

describe("pérdida por inmuebles del exterior", () => {
    it("no baja acciones, otras rentas del exterior ni la ganancia argentina", () => {
        const others = [rent("RENT", "20000000.00"), rent("FOREIGN", "15000000.00"), rent("FOREIGN_SALES", "3000000.00")], r = run({ incomes: [...others, LOST] });
        expect(r).toMatchObject({ tax: run({ incomes: others }).tax, foreignPropertyLoss: "10000000.00", foreignLoss: "0.00", foreignSalesLoss: "0.00" });
    });
    it("dos ventas del mismo año se compensan", () => {
        const incomes = [LOST, rent("FOREIGN_PROPERTY", "12000000.00")];
        expect([run({ incomes }).foreignPropertyLoss, flatTax({ incomes })]).toEqual(["0.00", "300000.00"]);
    });
    it("las anteriores bajan sólo ventas de inmuebles del exterior, primero la más vieja", () => {
        const losses = { 2019: "9.00", 2022: "1000000.00", 2024: "2000000.00" };
        const r = run({ incomes: [rent("FOREIGN_PROPERTY", "2500000.00")], foreignPropertyLosses: losses });
        expect(r).toMatchObject({ tax: "0.00", foreignPropertyLossesLeft: { 2024: "500000.00" } });
        expect(run({ incomes: [rent("FOREIGN_SALES", "2500000.00")], foreignPropertyLosses: losses }).foreignPropertyLossesLeft).toEqual({ 2022: "1000000.00", 2024: "2000000.00" });
        expect(run({ incomes: [rent("FOREIGN_PROPERTY", "2500000.00")], foreignSalesLosses: losses }).foreignSalesLossesLeft).toEqual({ 2022: "1000000.00", 2024: "2000000.00" });
    });
    it("las de 2025 se actualizan por IPC", () => expect(flatTax({ incomes: [rent("FOREIGN_PROPERTY", "3000.00")], foreignPropertyLosses: { 2025: "1000.00" } }, { 2025: "100", 2026: "120" }, 2026)).toBe("270.00"));
    it("el patrimonio la toma completa: la plata se perdió igual", () => expect(run({ incomes: [LOST] }).periodResult).toBe("-10000000.00"));
    it("carga: los años viejos se leen igual", () => {
        const { foreignPropertyLosses, ...old } = EMPTY_YEAR;
        expect(foreignPropertyLosses).toEqual({});
        expect(parseYearData(old)).toEqual({ ok: true, value: EMPTY_YEAR });
        expect(parseYearData({ ...EMPTY_YEAR, foreignPropertyLosses: { 2024: "-1" } }).ok).toBe(false);
    });
});
