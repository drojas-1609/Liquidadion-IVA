import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { personInflation } from "@/lib/income-tax/inflation";
import { regimeNotes, settleRegime, suggestRegime } from "@/lib/income-tax/regime";
import { summarize, type ExpenseRow } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type YearData, type YearRegime } from "@/lib/income-tax/types";
import { settleWealth } from "@/lib/income-tax/wealth";

/** Datos sintéticos. */
const regime = (kind: YearRegime["kind"], from = "", priorPurchases = false): YearRegime => ({ kind, from, priorPurchases });
const NONE = regime("");
const sales = (letter: string, ...dates: string[]) => dates.map((date) => ({ letter, date }));

describe("régimen del año", () => {
    it("sin elegir vale la condición actual; elegido, manda lo elegido", () => {
        expect([settleRegime(NONE, 2025, true), settleRegime(NONE, 2025, false), settleRegime(regime("GENERAL"), 2025, true), settleRegime(regime("MONOTRIBUTO"), 2025, false)].map((r) => [r.monotributo, r.split])).toEqual([[true, false], [false, false], [false, false], [true, false]]);
    });
    it("pase al general: exento hasta el día anterior", () => {
        const r = settleRegime(regime("TO_GENERAL", "2025-07-01"), 2025, false);
        expect(r).toMatchObject({ monotributo: false, split: true, transitionFrom: "2024-07-01", generalMonths: 6 });
        expect(["2025-06-30", "2025-07-01"].map(r.simplified)).toEqual([true, false]);
    });
    it("la renuncia de diciembre rige desde enero: año entero general, con las compras del año anterior", () => expect(settleRegime(regime("TO_GENERAL", "2026-01-01"), 2026, false)).toMatchObject({ monotributo: false, split: false, transitionFrom: "2025-01-01" }));
    it("pase al monotributo: exento desde ese día y sin compras anteriores", () => {
        const r = settleRegime(regime("TO_MONOTRIBUTO", "2025-05-01"), 2025, true);
        expect(r).toMatchObject({ monotributo: false, split: true, transitionFrom: null, generalMonths: 4 });
        expect(["2025-04-30", "2025-05-01"].map(r.simplified)).toEqual([false, true]);
    });
    it("propone la fecha por la letra de las ventas", () => {
        const suggest = (list: { letter: string; date: string }[], current = false) => suggestRegime(NONE, 2025, settleRegime(NONE, 2025, current), list).suggestion;
        expect(suggest([...sales("C", "2025-02-03", "2025-06-20"), ...sales("B", "2025-07-09")])).toEqual({ kind: "TO_GENERAL", from: "2025-07-01" });
        expect(suggest([...sales("C", "2025-07-03"), ...sales("A", "2025-07-09")])).toEqual({ kind: "TO_GENERAL", from: "2025-07-09" });
        expect(suggest([...sales("A", "2025-03-31"), ...sales("C", "2025-04-02")], true)).toEqual({ kind: "TO_MONOTRIBUTO", from: "2025-04-01" });
        expect(suggest(sales("C", "2025-02-03"))).toEqual({ kind: "MONOTRIBUTO", from: "" });
        expect(suggest(sales("A", "2025-02-03"), true)).toEqual({ kind: "GENERAL", from: "" });
        expect([suggest(sales("C", "2025-02-03"), true), suggest(sales("A", "2025-02-03")), suggest([]), suggest([...sales("C", "2025-01-01", "2025-09-01"), ...sales("A", "2025-05-01")])]).toEqual([null, null, null, null]);
    });
    it("elegido, sólo avisa lo que no coincide", () => {
        const r = regime("TO_GENERAL", "2025-07-01"), run = (...l: { letter: string; date: string }[]) => suggestRegime(r, 2025, settleRegime(r, 2025, false), l);
        expect(run(...sales("C", "2025-06-30"), ...sales("A", "2025-07-01"))).toEqual({ suggestion: null, note: null });
        expect(run(...sales("C", "2025-08-02")).note).toContain("02/08/2025");
        // Un exento en IVA también emite C: si eligió «General», avisa una vez y no insiste con cambiarlo.
        expect(suggestRegime(regime("GENERAL"), 2025, settleRegime(regime("GENERAL"), 2025, false), sales("C", "2025-01-01")).suggestion).toBeNull();
    });
});

describe("cuentas del año con cambio", () => {
    const buy = (supplier: string, amount: number, over: Partial<ExpenseRow> = {}): ExpenseRow => ({ month: 2, supplier, name: supplier, amount: D(amount), capitalGoods: false, proratedVat: ZERO, ...over });
    const rows = [
        buy("80|1", 121, { simplified: true, transition: D(100) }), buy("80|1", 242, { month: 9, simplified: true, priorYear: true, transition: D(200) }),
        buy("80|2", 50, { simplified: true, transition: null }), buy("80|3", 70, { simplified: true, transition: D(60) }),
        buy("80|4", 900, { simplified: true, transition: D(800), capitalGoods: true }), buy("80|1", 40, { month: 8 }),
    ];
    const year = (priorPurchases: boolean, over: Partial<YearData> = {}): YearData => ({ ...EMPTY_YEAR, regime: regime("TO_GENERAL", "2025-07-01", priorPurchases), activities: { "1": 4 }, suppliers: { "80|3": 0 }, ...over });
    const run = (d: YearData) => summarize([{ month: 2, activity: "1", amount: D(1000), simplified: true }, { month: 8, activity: "1", amount: D(5000) }], rows, d, 12);
    it("lo facturado como monotributista queda exento aunque la actividad tenga categoría", () => {
        const s = run(year(false));
        expect(s.categories).toMatchObject([{ category: 4, income: "5000.00", expense: "40.00" }]);
        expect(s).toMatchObject({ exempt: "1000.00", regimeIncome: "1000.00", monotributoIncome: "1000.00", monotributoExpenses: "241.00", activities: [{ code: "1", amount: "5000.00" }], transition: { amount: "300.00", withVat: "50.00", priorYear: "0.00" }, capitalGoods: "900.00" });
        expect(s.monthsWithoutPurchases).not.toContain(2);
        expect(s.monthsWithoutPurchases).toContain(9);
        expect(computeTax(s, year(false), 2025)!.steps[0]).toMatchObject({ label: "Ingresos por fecha de factura", amount: "5000.00" });
    });
    it("las compras de los 12 meses se deducen sin IVA, sin bienes de uso, sin lo no computable ni facturas B", () => {
        const s = run(year(true));
        expect(s.categories[0]).toMatchObject({ expense: "340.00", net: "4660.00" });
        // 121 − 100 + 50 + 70 − 60: lo no deducido del año. El proveedor no computable queda como gasto personal.
        expect(s).toMatchObject({ monotributoExpenses: "81.00", notDeductible: "60.00", transition: { amount: "300.00", priorYear: "200.00" } });
    });
    it("el consumo no cambia por deducir las compras: sólo salió la plata del año", () => {
        const wealth = { items: [{ kind: "BANK" as const, name: "", opening: "0.00", closing: "0.00" }], concepts: [] };
        const consumed = [false, true].map((p) => { const d = year(p, { wealth, suppliers: {} }), s = run(d); return settleWealth(d, s, computeTax(s, d, 2025), 2025, "0.00", null).consumed; });
        // 1.000 + 5.000 − 121 − 50 − 70 − 40.
        expect(consumed).toEqual(["5719.00", "5719.00"]);
    });
    it("el impuesto integrado es pago a cuenta hasta el impuesto y no genera saldo a favor", () => {
        const d = { ...EMPTY_YEAR, credits: { MONOTRIBUTO: "500.00", ADVANCE: "10.00" } };
        expect(computeTax(summarize([], [], d, 12), d, 2025)!.balance).toBe("-10.00");
    });
    it("el ajuste por inflación no se calcula", () => {
        const d = year(false, { activities: { "1": 3 }, inflation: { ...EMPTY_YEAR.inflation, opening: { CASH: "100.00" } } }), indexes = { "2022-12": "50", "2024-12": "100", "2025-12": "220" };
        expect(personInflation(d, 2025, indexes, "0.00").fixed).toBe("-120.00");
        expect(personInflation(d, 2025, indexes, "0.00", true)).toMatchObject({ split: true, fixed: "0.00", dynamic: "0.00" });
    });
    it("avisa cobros cruzados, amortizaciones en proporción e impuesto integrado", () => {
        const d = year(false, { adjustments: [{ side: "EXPENSE", category: 4, reason: "AMORTIZATION", amount: "1.00", note: "" }] }), notes = regimeNotes(d, 2025, settleRegime(d.regime, 2025, false)).join();
        for (const t of ["cobró en el otro", "6 meses", "impuesto integrado"]) expect(notes).toContain(t);
        expect(regimeNotes(EMPTY_YEAR, 2025, settleRegime(NONE, 2025, false))).toEqual([]);
    });
});

it("carga del régimen: los años viejos se leen igual y el cambio exige fecha", () => {
    const old: Partial<YearData> = { ...EMPTY_YEAR };
    delete old.regime;
    expect(parseYearData(old)).toEqual({ ok: true, value: EMPTY_YEAR });
    const parse = (r: unknown) => parseYearData({ ...EMPTY_YEAR, regime: r });
    for (const r of [regime("TO_GENERAL"), regime("TO_GENERAL", "2025-02-30"), { kind: "X", from: "", priorPurchases: false }, {}]) expect(parse(r).ok).toBe(false);
    expect(parse(regime("TO_MONOTRIBUTO", "2025-05-01", true))).toMatchObject({ ok: true, value: { regime: { priorPurchases: false } } });
    expect(parse(regime("GENERAL", "2025-05-01"))).toMatchObject({ ok: true, value: { regime: { from: "" } } });
});
