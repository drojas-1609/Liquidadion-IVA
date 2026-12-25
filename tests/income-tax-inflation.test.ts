import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { personInflation } from "@/lib/income-tax/inflation";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type YearData, type YearInflation } from "@/lib/income-tax/types";

/** Datos sintéticos. El índice sube 10 puntos por mes en 2025: de 100 a 220. */
const INDEXES: Record<string, string> = { "2022-12": "50", "2024-12": "100", ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`2025-${String(i + 1).padStart(2, "0")}`, String(110 + i * 10)])) };
const NONE: YearInflation = EMPTY_YEAR.inflation;
const data = (inflation: Partial<YearInflation>, over: Partial<YearData> = {}): YearData => ({ ...EMPTY_YEAR, activities: { "1": 3 }, inflation: { ...NONE, ...inflation }, ...over });
const run = (d: YearData, indexes = INDEXES, startValue = "0.00") => personInflation(d, 2025, indexes, startValue);

describe("ajuste por inflación de la empresa unipersonal", () => {
    it("estático: más activo que pasivo da pérdida, y al revés ganancia", () => {
        // (1.000 + 500 − 300) × (220/100 − 1) = 1.440
        expect(run(data({ opening: { CASH: "1000.00", INVENTORY: "500.00", TRADE: "300.00" } }))).toMatchObject({ applies: true, exposed: "1200.00", fixed: "-1440.00", dynamic: "0.00" });
        expect(run(data({ opening: { BANK: "100.00" } })).fixed).toBe("120.00");
    });
    it("el saldo de IVA entra sólo si se marca", () => {
        const opening = { VAT: "100.00" };
        expect([run(data({ opening })).fixed, run(data({ opening, vatComputed: true })).fixed]).toEqual(["0.00", "-120.00"]);
    });
    it("el valor al inicio de lo vendido se suma al activo", () => expect(run(data({ opening: { BANK: "100.00" } }), INDEXES, "300.00")).toMatchObject({ exposed: "200.00", fixed: "-240.00" }));
    it("dinámico: retiros y compras suman; aportes restan, cada uno desde su mes", () => {
        const movements: YearInflation["movements"] = [{ kind: "WITHDRAWAL", month: "2025-01", amount: "110.00", note: "" }, { kind: "PURCHASE", month: "2025-12", amount: "999.00", note: "" }, { kind: "CONTRIBUTION", month: "2025-10", amount: "200.00", note: "" }];
        // 110 × (220/110 − 1) = 110; diciembre, 0; 200 × (220/200 − 1) = 20.
        expect(run(data({ movements }))).toMatchObject({ fixed: "0.00", dynamic: "90.00" });
    });
    it("el total de retiros equivale a doce retiros iguales", () => {
        const months = Array.from({ length: 12 }, (_, i) => ({ kind: "WITHDRAWAL" as const, month: `2025-${String(i + 1).padStart(2, "0")}`, amount: "100000.00", note: "" }));
        const one = run(data({ drawings: "1200000.00" })).dynamic, each = run(data({ movements: months })).dynamic;
        expect(D(one).minus(each).abs().lessThan("0.06")).toBe(true);
        expect(D(one).greaterThan(0)).toBe(true);
    });
    it("no se computa sin empresa propia, con menos del 100 % en 36 meses ni sin índice", () => {
        const inflation = { opening: { CASH: "1000.00" }, drawings: "1200.00" };
        expect(run(data(inflation, { activities: { "1": 4 } }))).toMatchObject({ business: false, fixed: "0.00", dynamic: "0.00" });
        // La sociedad simple hace su propio ajuste.
        expect(run(data(inflation, { activities: {}, incomes: [{ kind: "COMPANY_SHARE", amount: "9", expenses: "0", note: "" }] })).business).toBe(false);
        expect(run(data(inflation), { ...INDEXES, "2022-12": "110" })).toMatchObject({ applies: false, accumulated: "100.0", fixed: "0.00", dynamic: "0.00" });
        const pending = run(data(inflation), { "2022-12": "50", "2024-12": "100" });
        expect(pending).toMatchObject({ applies: null, fixed: "0.00", dynamic: "0.00" });
        expect(pending.notes.join()).toContain("Falta el índice de 2025-12");
    });
    it("avisa y no suma lo de otro año o de un mes sin índice", () => {
        const gap = { ...INDEXES, "2025-03": "" }, r = run(data({ drawings: "1200.00", movements: [{ kind: "WITHDRAWAL", month: "2024-05", amount: "10.00", note: "" }] }), gap);
        expect(r.dynamic).toBe("0.00");
        expect(r.notes).toHaveLength(2);
    });
    it("llega al impuesto: baja o sube la tercera categoría, con un renglón por cada uno", () => {
        const d = data({ opening: { CASH: "1000.00" }, movements: [{ kind: "WITHDRAWAL", month: "2025-01", amount: "110.00", note: "" }] });
        const s = summarize([{ month: 1, activity: "1", amount: D(5000) }], [], d, 12, false, [], run(d)), t = computeTax(s, d, 2025)!;
        // 5.000 − 1.200 + 110
        expect(s.categories).toMatchObject([{ category: 3, income: "5000.00", incomeAdjustments: "-1090.00", other: "0.00", net: "3910.00" }]);
        expect(t.result).toBe("3910.00");
        expect(t.steps.filter((x) => x.label.startsWith("Ajuste por inflación")).map((x) => [x.module, x.amount])).toEqual([[2, "-1200.00"], [2, "110.00"]]);
    });
    it("los años ya guardados se leen igual, y rechaza datos inválidos", () => {
        expect(parseYearData({ ...EMPTY_YEAR, inflation: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
        const ok = data({ opening: { CASH: "1.00" }, vatComputed: true, drawings: "5.00", movements: [{ kind: "PURCHASE", month: "2025-02", amount: "3.00", note: "x" }] });
        expect(parseYearData(ok)).toEqual({ ok: true, value: ok });
        for (const bad of [{ opening: { CASH: "-1" } }, { opening: { OTRA: "1.00" } }, { vatComputed: "si" }, { drawings: "x" }, { movements: [{ kind: "DIVIDEND", month: "2025-02", amount: "3.00", note: "" }] }, { movements: [{ kind: "PURCHASE", month: "2025-13", amount: "3.00", note: "" }] }, { movements: [{ kind: "PURCHASE", month: "2025-02", amount: "0", note: "" }] }]) expect(parseYearData({ ...EMPTY_YEAR, inflation: { ...NONE, ...bad } }).ok).toBe(false);
    });
});
