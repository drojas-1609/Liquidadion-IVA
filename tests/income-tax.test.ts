import { describe, expect, it } from "vitest";
import { D, sum, ZERO } from "../lib/decimal";
import { summarize, type ExpenseRow, type IncomeRow } from "../lib/income-tax/summary";
import { TABLES } from "../lib/income-tax/tables";
import { applyShares, type PartnerShare } from "../lib/income-tax/shares";
import { computeTax, scaleTax } from "../lib/income-tax/tax";
import { EMPTY_YEAR, isHumanCuit, parseYearData, type IncomeKind, type YearData } from "../lib/income-tax/types";

const sale = (activity: string, amount: number, month = 1): IncomeRow => ({ month, activity, amount: D(amount) });
const buy = (supplier: string, amount: number, over: Partial<ExpenseRow> = {}): ExpenseRow => ({ month: 1, supplier, name: supplier, amount: D(amount), capitalGoods: false, proratedVat: ZERO, ...over });
const data = (over: Partial<YearData>): YearData => ({ ...EMPTY_YEAR, ...over });

describe("resumen de Ganancias", () => {
    it("reparte por categoría, resta las notas de crédito y deja a la vista lo que falta asignar", () => {
        const r = summarize([sale("691001", 1000), sale("691001", -100), sale("471000", 500), sale("-", 70)], [buy("80|1", 200), buy("80|2", 50), buy("80|3", 30)],
            data({ activities: { "691001": 4, "471000": 3 }, suppliers: { "80|1": 3, "80|2": 0 } }), 12);
        expect(r.categories).toEqual([
            { category: 3, income: "500.00", incomeAdjustments: "0.00", expense: "200.00", expenseAdjustments: "0.00", other: "0.00", net: "300.00" },
            { category: 4, income: "900.00", incomeAdjustments: "0.00", expense: "0.00", expenseAdjustments: "0.00", other: "0.00", net: "900.00" },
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
        expect(r.categories).toEqual([{ category: 4, income: "100.00", incomeAdjustments: "9.50", expense: "10.00", expenseAdjustments: "5.00", other: "0.00", net: "94.50" }]);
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
    const other = (kind: IncomeKind, amount: string, expenses = "0") => ({ kind, amount, expenses, note: "" });
    it("sueldo: descuentos, deducción del apartado 2 y doceava parte", () => {
        const r = run({}, { incomes: [other("SALARY", "60000000", "10200000")] });
        // (6.019.671,36 + 28.894.422,56) / 12 = 2.909.507,83; 49.800.000 − 34.914.093,92 − 2.909.507,83 = 11.976.398,25
        expect([r.at("Aportes y descuentos"), r.at("Deducción especial"), r.at("Deducción especial: doceava"), r.at("Ganancia neta sujeta")]).toEqual(["-10200000.00", "-28894422.56", "-2909507.83", "11976398.25"]);
        // 1.133.422,54 + 19 % de 1.460.106,66
        expect(r.tax).toBe("1410842.81");
    });
    it("sueldo con trabajo propio: hasta el tope del apartado 1 se suman; sin aportes, sólo el sueldo (decreto, art. 98)", () => {
        const incomes = [other("SALARY", "10000000")];
        expect(run({ 4: 5000000 }, { incomes, special: PAID }).at("Deducción especial")).toBe("-15000000.00");
        expect(run({ 4: 50000000 }, { incomes, special: PAID }).at("Deducción especial")).toBe("-21068849.78");
        expect(run({ 4: 50000000 }, { incomes }).at("Deducción especial")).toBe("-10000000.00");
        // Las deducciones generales bajan primero el trabajo propio y al final el sueldo.
        expect(run({ 4: 5000000 }, { incomes, deductions: { SELF_EMPLOYED: "4000000" } }).at("Deducción especial")).toBe("-10000000.00");
    });
    it("jubilado: la específica reemplaza a las otras dos, salvo Bienes Personales u otros ingresos sobre el límite", () => {
        const incomes = [other("PENSION", "50000000")];
        const r = run({}, { incomes, pensioner: true });
        expect([r.at("Deducción específica"), r.at("Ganancia no imponible"), r.at("Deducción especial"), r.at("Ganancia neta sujeta")]).toEqual(["-38792544.64", undefined, undefined, "11207455.36"]);
        expect(run({}, { incomes }).at("Ganancia no imponible")).toBe("-6019671.36");
        expect(run({}, { incomes: [...incomes, other("EXEMPT", "7000000")], pensioner: true }).at("Deducción específica")).toBeUndefined();
        expect(run({}, { incomes: [...incomes, other("EXEMPT", "6000000")], pensioner: true }).at("Deducción específica")).toBe("-38792544.64");
    });
    it("cedular: alícuota propia, deducción repartida entre inversiones y sin tocar la escala", () => {
        const r = run({ 4: 1000 }, { incomes: [other("DIVIDENDS", "1000000"), other("INVESTMENT_5", "6000000"), other("INVESTMENT_15", "7000000", "1000000"), other("SHARES", "100", "900")], losses: { 2024: "5000" } });
        // La pérdida de 800 en acciones baja 400 a cada una; la deducción de 6.019.671,36, 3.009.835,68.
        expect([r.at("2ª · Dividendos"), r.at("2ª · Inversiones en pesos"), r.at("2ª · Inversiones en moneda"), r.at("2ª · Venta de acciones")]).toEqual(["70000.00", "149488.22", "448464.65", "0.00"]);
        expect(r).toMatchObject({ result: "1000.00", tax: "667952.87" });
    });
    describe("ventas del exterior al 15 % (arts. 94, 132 y 165)", () => {
        it("pagan 15 % aparte de la escala; si la ganancia argentina absorbe todo, no se les resta nada", () => {
            const alone = run({ 4: 20000000 }), r = run({ 4: 20000000 }, { incomes: [other("FOREIGN_SALES", "3000000", "1000000"), other("FOREIGN_PROPERTY", "1000000")] });
            expect(D(r.tax).minus(alone.tax).toFixed(2)).toBe("450000.00");
        });
        it("bloque «Acciones de fuente extranjera» del F.2711: resta la ganancia no imponible y la familia que sobran, no la especial", () => {
            // (10.000.000 − 6.019.671,36) × 15 %
            const r = run({}, { incomes: [other("FOREIGN_SALES", "10000000")], special: { personalWork: true, newProfessional: false, contributionsPaid: true } });
            expect([r.at("Deducciones personales contra las ventas"), r.tax]).toEqual(["-6019671.36", "597049.30"]);
            // La ganancia argentina absorbe 2.000.000 y sólo pasa el resto.
            expect(run({ 4: 2000000 }, { incomes: [other("FOREIGN_SALES", "10000000")] }).tax).toBe("897049.30");
            const spouse = { family: [{ kind: "SPOUSE" as const, months: 12, share: 100 as const }] };
            expect(D(run({}, { ...spouse, incomes: [other("FOREIGN_SALES", "20000000")] }).tax).toFixed(2)).toBe(D("20000000").minus(TABLES[2026].exempt).minus(TABLES[2026].spouse).times("0.15").toFixed(2));
        });
        it("resta la pérdida argentina del año y las anteriores, y lo usado no queda para otros años", () => {
            const r = run({ 4: -3000000 }, { incomes: [other("FOREIGN_SALES", "9000000"), other("FOREIGN_PROPERTY", "5000000")], losses: { 2024: "1000000", 2025: "20000000" } });
            // 2025 no tiene índice en la prueba: va sin actualizar y usa los 10.000.000 que quedan.
            expect([r.at("Pérdida argentina del año"), r.at("Pérdida de 2024"), r.at("Pérdida de 2025")]).toEqual(["-3000000.00", "-1000000.00", "-10000000.00"]);
            expect(r).toMatchObject({ tax: "0.00", yearLoss: "0.00", lossesLeft: { 2025: "10000000.00" } });
        });
        it("si hay otras rentas del exterior, bajan primero ésas", () => {
            const r = run({ 4: -3000000 }, { incomes: [other("FOREIGN", "2000000"), other("FOREIGN_SALES", "10000000")] });
            // Las rentas absorben 2.000.000 y las ventas, 1.000.000 más 6.019.671,36.
            expect([r.at("Pérdida argentina del año"), r.at("Ganancia neta sujeta"), r.tax, r.yearLoss]).toEqual(["-1000000.00", "0.00", "447049.30", "0.00"]);
        });
        it("la pérdida de valores no baja inmuebles, otras rentas del exterior ni inversiones argentinas", () => {
            const incomes = [other("FOREIGN_PROPERTY", "1000"), other("FOREIGN", "20000000"), other("SHARES", "1000")], alone = run({}, { incomes });
            expect(run({}, { incomes: [...incomes, other("FOREIGN_SALES", "100", "900")] })).toMatchObject({ tax: alone.tax, foreignSalesLoss: "800.00", foreignLoss: "0.00", investmentLoss: "0.00", foreignSalesLossesLeft: {} });
        });
        it("las anteriores bajan sólo esas ventas; las de inversiones argentinas no las bajan", () => {
            const alone = run({ 4: 20000000 }), r = run({ 4: 20000000 }, { incomes: [other("FOREIGN_SALES", "1000")], foreignSalesLosses: { 2020: "9", 2023: "400", 2024: "700" }, investmentLosses: { 2024: "50" } });
            expect(r).toMatchObject({ tax: alone.tax, foreignSalesLossesLeft: { 2024: "100.00" }, investmentLossesLeft: { 2024: "50.00" } });
            expect(D(run({ 4: 20000000 }, { incomes: [other("FOREIGN_SALES", "1000")], investmentLosses: { 2024: "50" } }).tax).minus(alone.tax).toFixed(2)).toBe("150.00");
        });
        it("el impuesto de afuera se computa hasta el 15 %, y el resto queda para otros años", () => {
            const r = run({ 4: 20000000 }, { incomes: [other("FOREIGN_SALES", "1000000")], credits: { FOREIGN_TAX: "200000.00" } });
            expect([r.at("Impuesto a la renta pagado"), r.foreignCreditsLeft]).toEqual(["-150000.00", { 2026: "50000.00" }]);
        });
        it("los años ya guardados se leen igual, y rechaza datos inválidos", () => {
            expect(parseYearData({ ...EMPTY_YEAR, foreignSalesLosses: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
            expect(parseYearData({ ...EMPTY_YEAR, foreignSalesLosses: { 2024: "-1" } }).ok).toBe(false);
        });
    });
    describe("derivados que no son de cobertura (arts. 25 y 48 inc. j)", () => {
        it("la ganancia va a la escala, en segunda categoría", () => {
            expect(run({ 4: 20000000 }, { incomes: [other("DERIVATIVES", "9000000", "4000000")] }).tax).toBe(run({ 4: 20000000 }, { incomes: [other("CAPITAL", "5000000")] }).tax);
        });
        it("la pérdida del año no baja nada, ni inversiones ni otras rentas de segunda, y queda para el siguiente", () => {
            const incomes = [other("CAPITAL", "3000000"), other("SHARES", "1000")], alone = run({ 4: 20000000 }, { incomes });
            const r = run({ 4: 20000000 }, { incomes: [...incomes, other("DERIVATIVES", "100", "900")] });
            expect(r).toMatchObject({ tax: alone.tax, result: alone.result, yearLoss: "0.00", investmentLoss: "0.00", derivativeLoss: "800.00", derivativeLossesLeft: {} });
        });
        it("las anteriores bajan sólo la ganancia de derivados, aunque el resto dé pérdida", () => {
            const r = run({ 4: 1000 }, { incomes: [other("CAPITAL", "0", "300"), other("DERIVATIVES", "500")], derivativeLosses: { 2020: "9", 2023: "400", 2024: "700" } });
            // Se usan 500: 400 de 2023 y 100 de 2024. La pérdida de 300 de segunda queda entera y baja la cuarta.
            expect([r.at("Pérdida de derivados de 2020"), r.at("Pérdida de derivados de 2023"), r.at("Pérdida de derivados de 2024"), r.at("Resultado neto · Segunda")]).toEqual([undefined, "-400.00", "-100.00", "-300.00"]);
            expect(r).toMatchObject({ result: "700.00", derivativeLossesLeft: { 2024: "600.00" }, lossesLeft: {} });
        });
        it("si la ganancia y otra pérdida de segunda se anulan, la pérdida anterior igual cuenta", () => {
            expect(run({ 4: 1000 }, { incomes: [other("CAPITAL", "0", "300"), other("DERIVATIVES", "300")], derivativeLosses: { 2024: "300" } })).toMatchObject({ result: "700.00", derivativeLossesLeft: {} });
        });
        it("IPC desde 2025, y rechaza datos inválidos", () => {
            const d = data({ incomes: [other("DERIVATIVES", "1000")], derivativeLosses: { 2025: "1000" } });
            expect(computeTax(summarize([], [], d, 12), d, 2026, { 2025: "100", 2026: "125" })).toMatchObject({ result: "0.00", derivativeLossesLeft: { 2025: "200.00" } });
            expect(parseYearData({ ...EMPTY_YEAR, derivativeLosses: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
            expect(parseYearData({ ...EMPTY_YEAR, derivativeLosses: { 2024: "0" } }).ok).toBe(false);
        });
    });
    describe("pérdidas de inversiones (arts. 25 y 98)", () => {
        it("la del año no baja la escala ni los dividendos, y queda para el siguiente", () => {
            const r = run({ 4: 20000000 }, { incomes: [other("DIVIDENDS", "1000"), other("SHARES", "100", "900")] }), alone = run({ 4: 20000000 }, { incomes: [other("DIVIDENDS", "1000")] });
            expect(r).toMatchObject({ tax: alone.tax, yearLoss: "0.00", investmentLoss: "800.00", investmentLossesLeft: {} });
        });
        it("las anteriores bajan en proporción a cada alícuota, la más vieja primero, antes de la deducción especial", () => {
            const r = run({}, { incomes: [other("INVESTMENT_5", "10000000"), other("SHARES", "30000000")], investmentLosses: { 2020: "9", 2024: "8000000" } });
            // Quedan 32.000.000: 8.000.000 al 5 %, menos 6.019.671,36, y 24.000.000 al 15 %.
            expect([r.at("Pérdida de inversiones de 2020"), r.at("Pérdida de inversiones de 2024"), r.at("2ª · Inversiones en pesos"), r.at("2ª · Venta de acciones")]).toEqual([undefined, "-8000000.00", "99016.43", "3600000.00"]);
            expect(r).toMatchObject({ investmentLoss: "0.00", investmentLossesLeft: {}, tax: "3699016.43" });
        });
        it("lo que no se usa queda en pesos de su año, y no compensa inmuebles", () => {
            const d = data({ incomes: [other("SHARES", "1000"), other("PROPERTY", "5000")], investmentLosses: { 2025: "1000" } });
            const r = computeTax(summarize([], [], d, 12), d, 2026, { 2025: "100", 2026: "125" })!;
            expect(r).toMatchObject({ investmentLossesLeft: { 2025: "200.00" }, lossesLeft: {}, tax: "0.00" });
            expect(run({}, { incomes: [other("PROPERTY", "5000")], investmentLosses: { 2024: "1000" } }, 2025)).toMatchObject({ tax: "750.00", investmentLossesLeft: { 2024: "1000.00" } });
        });
        it("el reparto con centavos no pierde ni agrega nada", () => {
            const r = run({}, { incomes: [other("INVESTMENT_5", "0.01"), other("INVESTMENT_15", "0.01"), other("SHARES", "0.01")], investmentLosses: { 2024: "0.01" } });
            expect(r).toMatchObject({ tax: "0.00", investmentLossesLeft: {} });
        });
        it("los años ya guardados se leen igual", () => {
            expect(parseYearData({ ...EMPTY_YEAR, investmentLosses: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
            expect(parseYearData({ ...EMPTY_YEAR, investmentLosses: { x: "1" } }).ok).toBe(false);
        });
    });
    it("la venta de inmuebles tributa en 2025 y está exenta desde 2026", () => {
        const incomes = [other("PROPERTY", "3000000", "1000000")];
        expect([run({}, { incomes }, 2025).tax, run({}, { incomes }, 2026).tax]).toEqual(["300000.00", "0.00"]);
    });
    it("sociedad simple: la parte del socio, con ganancia o pérdida, entra en tercera", () => {
        expect(run({ 4: 1000 }, { incomes: [other("COMPANY_SHARE", "0", "400")] }).at("Resultado neto · Tercera")).toBe("-400.00");
        expect(run({}, { incomes: [other("COMPANY_SHARE", "10000000")], special: { ...PAID, personalWork: true } }).at("Deducción especial")).toBe("-10000000.00");
    });
    it("pérdidas anteriores: cinco años, la más vieja primero, IPC desde 2025 y saldo en pesos de origen", () => {
        const d = data({ activities: { "4": 4 }, losses: { 2020: "999", 2024: "600", 2025: "1000" } });
        const r = computeTax(summarize([sale("4", 1000)], [], d, 12), d, 2026, { 2025: "100", 2026: "125" })!;
        const at = (l: string) => r.steps.find((s) => s.label.startsWith(l));
        expect([at("Pérdida de 2020"), at("Pérdida de 2024")?.amount, at("Pérdida de 2025")?.amount, at("Pérdida de 2025")?.note]).toEqual([undefined, "-600.00", "-400.00", "Actualizada por IPC: $ 1.250,00. Hasta agotar la ganancia"]);
        // 1.250 − 400 = 850; en pesos de 2025: 680
        expect(r).toMatchObject({ lossesLeft: { 2025: "680.00" }, lossesNotIndexed: [], tax: "0.00" });
        expect(run({ 4: 1000 }, { losses: { 2025: "10" } }).lossesNotIndexed).toEqual(["2025"]);
    });
    it("el inquilino suma el 10 % al 40 %", () => {
        const r = run({ 4: 40000000 }, { deductions: { RENT: "5000000", RENT_TENTH: "5000000" } });
        expect([r.at("Alquiler de la vivienda (sólo"), r.at("Alquiler de la vivienda, 10")]).toEqual(["-2000000.00", "-500000.00"]);
    });
    it("monotributista: lo facturado es exento y sus gastos no restan; sólo tributa la sociedad", () => {
        const d = data({ activities: { "9": 4 }, incomes: [other("DIRECTOR", "30000000"), other("MONOTRIBUTO", "50")], special: PAID });
        const s = summarize([sale("1", 9000), sale("9", 500)], [buy("80|1", 300)], d, 12, true);
        expect(s).toMatchObject({ exempt: "9050.00", monotributoIncome: "9000.00", monotributoExpenses: "300.00", incomePending: "0.00", expensePending: "0.00" });
        const r = computeTax(s, d, 2026)!;
        expect(r.steps[0]).toMatchObject({ label: "Ingresos por fecha de factura", amount: "500.00" });
        expect(r.result).toBe("30000500.00");
    });
    describe("exterior", () => {
        const abroad = (amount: string, expenses = "0.00") => ({ kind: "FOREIGN" as const, amount, expenses, note: "" });
        const EXEMPT = Number(TABLES[2026].exempt);
        it("suma a la escala y el impuesto de afuera baja hasta lo que aumenta el argentino", () => {
            const alone = run({ 3: 20000000 }), r = run({ 3: 20000000 }, { incomes: [abroad("1000000.00")], credits: { FOREIGN_TAX: "900000.00" }, foreign: { losses: {}, credits: { 2020: "5.00", 2024: "100000.00" } } });
            const extra = Number(r.tax) - Number(alone.tax);
            expect(extra).toBeGreaterThan(0);
            expect(Number(r.balance)).toBeCloseTo(Number(alone.tax), 2);
            expect(Number(r.at("Impuesto a la renta pagado en el exterior"))).toBeCloseTo(-extra, 2);
            expect(r.foreignCreditsLeft[2020]).toBeUndefined();
            expect(Number(r.foreignCreditsLeft[2026]) + Number(r.foreignCreditsLeft[2024] ?? 0)).toBeCloseTo(1000000 - extra, 2);
        });
        it("una pérdida del exterior no baja la ganancia argentina", () => {
            const r = run({ 3: 20000000 }, { incomes: [abroad("0.00", "500000.00")] });
            expect(r).toMatchObject({ tax: run({ 3: 20000000 }).tax, foreignLoss: "500000.00", yearLoss: "0.00" });
        });
        it("usa primero sus pérdidas, después la argentina del año y las anteriores", () => {
            const r = run({ 3: -1000000 }, { incomes: [abroad(String(EXEMPT + 5000000))], losses: { 2023: "1000000.00" }, foreign: { losses: { 2024: "500000.00" }, credits: {} } });
            expect(r).toMatchObject({ yearLoss: "0.00", lossesLeft: {}, foreignLossesLeft: {} });
            // 5.000.000 − 500.000 − 1.000.000 − 1.000.000, después de la ganancia no imponible.
            expect(Number(r.at("Ganancia neta sujeta"))).toBeCloseTo(2500000, 1);
        });
        it("la especial no baja la ganancia del exterior; la no imponible, sólo en lo que supera a la argentina", () => {
            const r = run({ 4: 1000000 }, { special: PAID, incomes: [abroad(String(EXEMPT))] });
            expect(Number(r.at("Ganancia neta sujeta"))).toBeCloseTo(1000000, 2);
        });
        it("la pérdida argentina que no entra queda para el año siguiente", () => expect(run({ 3: -3000000 }, { incomes: [abroad("1000000.00")] }).yearLoss).toBe("2000000.00"));
        it("valida y acepta años guardados antes", () => {
            expect(parseYearData({ ...EMPTY_YEAR, foreign: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
            for (const foreign of [null, { losses: {} }, { losses: { x: "1.00" }, credits: {} }, { losses: {}, credits: { 2025: "0.00" } }]) expect(parseYearData({ ...EMPTY_YEAR, foreign }).ok).toBe(false);
        });
    });
    describe("participaciones en sociedades simples", () => {
        const share = (over: Partial<PartnerShare> = {}): PartnerShare => ({ note: "Uno", amount: "1000.00", foreign: "0.00", foreignSales: "0.00", foreignTax: "0.00", withholding: "0.00", perception: "0.00", bankTax: "0.00", donations: "0.00", ...over });
        /** Impuesto del 10 % de las participaciones. */
        const taxOf = (d: YearData) => sum(d.incomes.map((r) => D(r.amount).minus(r.expenses))).times("0.1");
        it("suma cada concepto a lo propio, con la pérdida como gasto", () => {
            const { full } = applyShares(data({ credits: { WITHHOLDING: "1.00" }, deductions: { DONATIONS: "2.00" } }), [share({ amount: "-50.00", foreign: "70.00", foreignSales: "30.00", foreignTax: "7.00", withholding: "10.00", perception: "3.00", donations: "4.00" })], taxOf);
            expect(full.incomes).toEqual([{ kind: "COMPANY_SHARE", note: "Uno", amount: "0.00", expenses: "50.00" }, { kind: "FOREIGN", note: "Uno", amount: "70.00", expenses: "0.00" }, { kind: "FOREIGN_SALES", note: "Uno", amount: "30.00", expenses: "0.00" }]);
            expect(full.credits).toEqual({ WITHHOLDING: "11.00", PERCEPTION: "3.00", FOREIGN_TAX: "7.00" });
            expect(full.deductions).toEqual({ DONATIONS: "6.00" });
        });
        it("el impuesto a los débitos llega hasta lo que aumenta el impuesto por esa sociedad, sin cruzarse con otra", () => {
            const { full, bankTax } = applyShares(data({ credits: { BANK_TAX: "5.00" } }), [share({ bankTax: "150.00" }), share({ note: "Dos", bankTax: "60.00" }), share({ note: "Tres", amount: "-10.00", bankTax: "9.00" })], taxOf);
            expect(bankTax).toEqual([{ note: "Uno", used: "100.00", excess: "50.00" }, { note: "Dos", used: "60.00", excess: "0.00" }, { note: "Tres", used: "0.00", excess: "9.00" }]);
            expect(full.credits.BANK_TAX).toBe("165.00");
        });
        it("sin participaciones no cambia nada", () => expect(applyShares(data({}), [], taxOf).full).toEqual(data({})));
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
        ["renta inexistente", { incomes: [{ kind: "toString", amount: "1", expenses: "0", note: "" }] }], ["renta en cero", { incomes: [{ kind: "SALARY", amount: "0", expenses: "0.00", note: "" }] }], ["renta con texto", { incomes: [{ kind: "SALARY", amount: "abc", expenses: "0", note: "" }] }],
        ["pérdida negativa", { losses: { 2024: "-5" } }], ["pérdida sin año", { losses: { x: "5" } }], ["jubilado que no es sí o no", { pensioner: "no" }],
        ["confirmación que no es sí o no", { special: { ...EMPTY_YEAR.special, contributionsPaid: "no" } }],
    ])("rechaza %s", (_, over) => expect(parseYearData({ ...EMPTY_YEAR, ...over }).ok).toBe(false));
    it("persona humana por CUIT", () => expect(["20-12345678-6", "27333333334", "30-99999999-5", "20"].map(isHumanCuit)).toEqual([true, true, false, false]));
});
