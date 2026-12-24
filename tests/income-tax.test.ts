import { describe, expect, it } from "vitest";
import { D, ZERO } from "../lib/decimal";
import { summarize, type ExpenseRow, type IncomeRow } from "../lib/income-tax/summary";
import { TABLES } from "../lib/income-tax/tables";
import { computeTax, scaleTax } from "../lib/income-tax/tax";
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

describe("impuesto", () => {
    const PAID = { personalWork: false, newProfessional: false, contributionsPaid: true };
    /** Ventas por categoría (la clave es la actividad) y resultado del año indicado. */
    const run = (net: Partial<Record<1 | 2 | 3 | 4, number>>, over: Partial<YearData> = {}, year = 2026) => {
        const d = data({ activities: { "1": 1, "2": 2, "3": 3, "4": 4 }, ...over });
        const r = computeTax(summarize(Object.entries(net).map(([c, n]) => sale(c, n)), [], d, 12), d, year)!;
        return { ...r, at: (label: string) => r.steps.find((s) => s.label.startsWith(label))?.amount };
    };
    it("ejemplo del manual del F.2711 de ARCA: 3.500.000 de 2025 paga 245.009,85", () => expect(scaleTax(D(3500000), TABLES[2025]).tax.toFixed(2)).toBe("245009.85"));
    it.each([2025, 2026])("la escala de %i es continua y las deducciones guardan la proporción del art. 30", (year) => {
        const t = TABLES[year];
        for (let i = 1; i < t.scale.length; i++) {
            const [from, fixed, rate] = t.scale[i - 1];
            expect(D(t.scale[i][0]).minus(from).times(rate).div(100).plus(fixed).minus(t.scale[i][1]).abs().toNumber()).toBeLessThanOrEqual(0.02);
        }
        expect(D(t.exempt).times(3.5).minus(t.special).abs().toNumber()).toBeLessThan(0.05);
        expect(D(t.exempt).times(4).minus(t.specialNew).abs().toNumber()).toBeLessThan(0.05);
        expect(D(t.child).times(2).minus(t.disabledChild).abs().toNumber()).toBeLessThan(0.05);
    });
    it("calcula de punta a punta: aportes, familia por meses y al 50 %, especial, escala y saldo", () => {
        const r = run({ 4: 50000000 }, { special: PAID, family: [{ kind: "SPOUSE", months: 6, share: 100 }, { kind: "CHILD", months: 12, share: 50 }], deductions: { SELF_EMPLOYED: "1000000" }, credits: { WITHHOLDING: "500000" } });
        // 50.000.000 − 1.000.000 − 6.019.671,36 − 2.834.661,53 − 1.429.530,16 − 21.068.849,78 = 17.647.287,17
        expect(r.at("Ganancia neta sujeta")).toBe("17647287.17");
        // 1.133.422,54 + 19 % de 7.130.995,58
        expect(r).toMatchObject({ tax: "2488311.70", balance: "1988311.70" });
    });
    it("la especial exige aportes pagos, no supera la renta que la habilita y en tercera pide trabajo personal", () => {
        expect(run({ 4: 40000000 }).at("Deducción especial")).toBe("0.00");
        expect(run({ 4: 10000000, 1: 40000000 }, { special: PAID }).at("Deducción especial")).toBe("-10000000.00");
        expect(run({ 3: 40000000 }, { special: PAID }).at("Deducción especial")).toBe("0.00");
        expect(run({ 3: 40000000 }, { special: { ...PAID, personalWork: true, newProfessional: true } }).at("Deducción especial")).toBe("-24078685.46");
    });
    it("quebrantos y deducciones se restan primero de segunda, primera y tercera, y último de cuarta", () => {
        const loss = { adjustments: [{ side: "EXPENSE", category: 3, reason: "UNBILLED", amount: "5000000", note: "" }] } satisfies Partial<YearData>;
        expect(run({ 1: 4000000, 4: 10000000 }, { special: PAID, ...loss }).at("Deducción especial")).toBe("-9000000.00");
        expect(run({ 1: 4000000, 4: 10000000 }, { special: PAID, deductions: { SELF_EMPLOYED: "3000000" } }).at("Deducción especial")).toBe("-10000000.00");
    });
    it("aplica los topes: seguro, alquiler al 40 %, educación y el 5 % antes de las tres que lo usan", () => {
        const r = run({ 4: 40000000 }, { deductions: { LIFE_INSURANCE: "900000", RENT: "5000000", EDUCATION: "9000000", HEALTH_PLAN: "8000000", MEDICAL_FEES: "1000000", DONATIONS: "10" } });
        expect([r.at("Seguro de vida"), r.at("Alquiler"), r.at("Educación")]).toEqual(["-753472.14", "-2000000.00", "-2407868.54"]);
        // 5 % de 40.000.000 − 5.161.340,68
        expect([r.at("Cuota de medicina"), r.at("Honorarios"), r.at("Donaciones")]).toEqual(["-1741932.97", "-400000.00", "-10.00"]);
    });
    it("nunca da ganancia sujeta negativa; débitos y créditos no genera saldo a favor, las retenciones sí", () => {
        expect(run({ 4: 1000 }, { credits: { BANK_TAX: "300", WITHHOLDING: "50" } })).toMatchObject({ tax: "0.00", balance: "-50.00", bankTaxCarried: "300.00" });
        expect(run({ 4: 1000 }, { deductions: { SELF_EMPLOYED: "3000" } })).toMatchObject({ result: "-2000.00", tax: "0.00" });
    });
    it("módulo 1: separa la imputación, los otros ajustes y la amortización", () => {
        const r = run({ 4: 1000 }, { adjustments: [{ side: "INCOME", category: 4, reason: "PRIOR_YEAR", amount: "30", note: "" }, { side: "INCOME", category: 4, reason: "DISCOUNT", amount: "5", note: "" }, { side: "EXPENSE", category: 4, reason: "AMORTIZATION", amount: "7", note: "" }] });
        expect([r.at("Ingresos: ajuste"), r.at("Ingresos: otros"), r.at("Ingresos a distribuir"), r.at("Egresos computables a distribuir"), r.at("Resultado neto · Cuarta")]).toEqual(["30.00", "-5.00", "1025.00", "0.00", "1018.00"]);
    });
    it("sin montos de ARCA para el año no inventa el impuesto", () => expect(computeTax(summarize([], [], EMPTY_YEAR, 12), EMPTY_YEAR, 2024)).toBeNull());
});

describe("datos del año", () => {
    it("lee los años guardados antes de la etapa 2", () => expect(parseYearData({ activities: { "1": 4 }, defaultExpense: null, suppliers: {}, adjustments: [] })).toEqual({ ok: true, value: { ...EMPTY_YEAR, activities: { "1": 4 } } }));
    const adj = { side: "INCOME", category: 4, reason: "PRIOR_YEAR", amount: "10.00", note: " x " };
    it("acepta lo válido y limpia la nota", () => expect(parseYearData({ ...EMPTY_YEAR, adjustments: [adj], extra: 1 })).toEqual({ ok: true, value: { ...EMPTY_YEAR, adjustments: [{ ...adj, note: "x" }] } }));
    it.each([
        ["categoría inexistente", { activities: { "1": 5 } }], ["código raro", { activities: { __proto__x: 4 } }], ["proveedor raro", { suppliers: { "a b": 3 } }],
        ["importe cero", { adjustments: [{ ...adj, amount: "0.00" }] }], ["importe negativo", { adjustments: [{ ...adj, amount: "-5" }] }], ["motivo heredado", { adjustments: [{ ...adj, reason: "toString" }] }],
        ["amortización de ingresos", { adjustments: [{ ...adj, reason: "AMORTIZATION" }] }], ["sin ajustes", { adjustments: null }],
        ["modalidad heredada", { modality: "toString" }], ["13 meses", { family: [{ kind: "CHILD", months: 13, share: 100 }] }], ["cónyuge al 50 %", { family: [{ kind: "SPOUSE", months: 12, share: 50 }] }],
        ["dos cónyuges todo el año", { family: [1, 2].map(() => ({ kind: "SPOUSE", months: 12, share: 100 })) }], ["deducción inexistente", { deductions: { constructor: "5" } }], ["pago negativo", { credits: { ADVANCE: "-5" } }],
        ["confirmación que no es sí o no", { special: { ...EMPTY_YEAR.special, contributionsPaid: "no" } }],
    ])("rechaza %s", (_, over) => expect(parseYearData({ ...EMPTY_YEAR, ...over }).ok).toBe(false));
    it("persona humana por CUIT", () => expect(["20-12345678-6", "27333333334", "30-99999999-5", "20"].map(isHumanCuit)).toEqual([true, true, false, false]));
});
