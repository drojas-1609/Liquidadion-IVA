import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { settleSales } from "@/lib/income-tax/asset-sales";
import type { AssetSale } from "@/lib/income-tax/asset-sales-types";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type IncomeKind, type YearData } from "@/lib/income-tax/types";
import { settleWealth } from "@/lib/income-tax/wealth";
import { carryWealth, type WealthItem, type WealthKind, type YearWealth } from "@/lib/income-tax/wealth-types";

/** Datos sintéticos. Los ejemplos del Consejo de CABA son los de su charla del 05/05/2026. */
const item = (opening: string, closing: string, kind: WealthKind = "BANK", name = ""): WealthItem => ({ kind, name, opening, closing });
const income = (kind: IncomeKind, amount: string, expenses = "0.00") => ({ kind, amount, expenses, note: "" });
const year = (items: WealthItem[], over: Partial<YearData> = {}, concepts: YearWealth["concepts"] = []): YearData => ({ ...EMPTY_YEAR, ...over, wealth: { items, concepts } });
function run(d: YearData, { inflation, sales = [], gap = "0.00", prior = null, y = 2025, monotributo = false }: { inflation?: { fixed: string; dynamic: string }; sales?: { category: 3 | 4; label: string; amount: string }[]; gap?: string; prior?: YearWealth | null; y?: number; monotributo?: boolean } = {}) {
    const summary = summarize([], [], d, 12, monotributo, sales, inflation), tax = computeTax(summary, d, y);
    const w = settleWealth(d, summary, tax, y, gap, prior);
    const side = (c: 1 | 2) => w.rows.filter((r) => r.column === c).reduce((n, r) => n.plus(r.amount), D(0)).toFixed(2);
    if (w.consumed !== null) expect(side(1)).toBe(side(2));
    return w;
}

describe("monto consumido", () => {
    it("alquiler con amortización (ejemplo del Consejo de CABA)", () => {
        const w = run(year([item("1250000.00", "1250000.00", "PROPERTY")], { incomes: [income("RENT", "2400000.00")], adjustments: [{ side: "EXPENSE", category: 1, reason: "AMORTIZATION", amount: "100000.00", note: "" }] }));
        expect(w.consumed).toBe("2400000.00");
        expect(w.rows.find((r) => r.label.startsWith("Resultado"))).toMatchObject({ column: 2, amount: "2300000.00" });
        expect(w.rows.find((r) => r.label.includes("que justifican"))).toMatchObject({ amount: "100000.00", note: "Amortizaciones: $ 100.000,00" });
    });
    it("venta exenta: precio menos valor de compra (ejemplo del Consejo de CABA)", () => expect(run(year([item("210000.00", "80000.00", "SHARES")], { incomes: [income("EXEMPT", "480000.00", "130000.00")] })).consumed).toBe("480000.00"));
    it("venta con costo actualizado: se carga lo que supera al valor de compra", () => {
        const incomes = [income("SHARES", "1000.00", "900.00")], items = [item("300.00", "0.00", "SHARES")];
        const w = run(year(items, { incomes }, [{ kind: "UPDATED_COST", amount: "600.00", note: "" }]));
        expect(w.consumed).toBe("1000.00");
        expect(w.notes.join()).not.toContain("costo está actualizado");
        expect(run(year(items, { incomes })).notes.join()).toContain("costo está actualizado");
    });
    it("las pérdidas de otros años y las deducciones personales no cambian el consumo", () => {
        const base = { incomes: [income("PROFESSIONAL", "9000000.00"), income("DERIVATIVES", "500.00")] }, items = [item("0.00", "0.00")];
        expect(run(year(items, base)).consumed).toBe("9000500.00");
        expect(run(year(items, { ...base, losses: { "2024": "1000000.00" }, derivativeLosses: { "2024": "300.00" }, family: [{ kind: "CHILD", months: 12, share: 100 }] })).consumed).toBe("9000500.00");
    });
    it("suma lo cedular, lo del exterior y las pérdidas que no bajan otras rentas", () => {
        // 1.000 + 70 − 20 (acciones) + 30 (exterior) − 5 (derivados) + 40 − 10 (ventas del exterior)
        const incomes = [income("CAPITAL", "1000.00"), income("DIVIDENDS", "70.00"), income("SHARES", "0.00", "20.00"), income("FOREIGN", "30.00"), income("DERIVATIVES", "0.00", "5.00"), income("FOREIGN_SALES", "40.00", "10.00")];
        expect(run(year([item("0.00", "0.00")], { incomes })).consumed).toBe("1105.00");
    });
    it("los inmuebles del país son renta exenta desde 2026", () => {
        const d = year([item("100.00", "0.00", "PROPERTY")], { incomes: [income("PROPERTY", "500.00", "100.00")] });
        expect([2025, 2026].map((y) => { const w = run(d, { y }); return [w.consumed, w.rows.find((r) => r.label.startsWith("Ganancias"))!.amount]; })).toEqual([["500.00", "0.00"], ["500.00", "400.00"]]);
    });
    it("el ajuste por inflación no mueve dinero, sume o reste", () => {
        const d = year([item("0.00", "0.00")], { activities: { "1": 3 }, incomes: [income("BUSINESS", "1000.00")] });
        for (const fixed of ["-300.00", "250.00"]) expect(run(d, { inflation: { fixed, dynamic: "20.00" } }).consumed).toBe("1000.00");
    });
    it("un resultado negativo va en la columna I", () => {
        const w = run(year([item("500.00", "100.00")], { incomes: [income("RENT", "0.00", "150.00")] }));
        expect(w.consumed).toBe("250.00");
        expect(w.rows.find((r) => r.label.startsWith("Resultado"))).toMatchObject({ column: 1, amount: "150.00" });
    });
    it("venta de un bien de uso: queda el precio, cualquiera sea el costo impositivo", () => {
        const sale: AssetSale = { id: "a", name: "Máquina", acquired: "2023-03-01", cost: "1000.00", years: 10, sold: "2025-06-01", price: "5000.00", booked: "", category: 3, from: "", replace: false, replacement: null, property: null };
        for (const s of [sale, { ...sale, booked: "5000.00" }]) {
            const settled = settleSales([{ start: "2025-01-01", end: "2025-12-31", sales: [s] }], { "2023-03": "100", "2025-06": "300" }, { adjusts: () => false, books: false });
            // Con 5.000 ya registrados en otro lado, esa renta entra aparte.
            const incomes = s.booked ? [income("BUSINESS", "5000.00")] : [];
            expect(run(year([item("1000.00", "0.00", "BUSINESS")], { incomes, sales: [s] }), { sales: settled.lines, gap: settled.wealthGap }).consumed).toBe("5000.00");
        }
    });
    it("deudas, herencias y lo que no entró en dinero", () => {
        const w = run(year([item("0.00", "900.00"), item("100.00", "300.00", "DEBT")], { incomes: [income("RENT", "1000.00")] }, [{ kind: "INHERITANCE", amount: "400.00", note: "" }, { kind: "OTHER_OUT", amount: "50.00", note: "Valor locativo" }]));
        // −100 + 1.000 + 400 − 50 − 600
        expect(w).toMatchObject({ opening: "-100.00", closing: "600.00", consumed: "650.00" });
    });
    it("monotributo: lo facturado menos sus gastos", () => {
        const d = year([item("0.00", "0.00")]), summary = { ...summarize([{ month: 1, activity: "1", amount: D(1000) }], [{ month: 1, supplier: "80|1", name: "", amount: D(300), capitalGoods: false, proratedVat: D(0) }], d, 12, true) };
        expect(settleWealth(d, summary, computeTax(summary, d, 2025), 2025, "0.00", null).consumed).toBe("700.00");
    });
});

describe("avisos del patrimonio", () => {
    it("sin datos no avisa nada", () => expect(run(EMPTY_YEAR)).toMatchObject({ loaded: false, consumed: null, rows: [], notes: [] }));
    it("falta un valor: no calcula", () => {
        const w = run(year([item("10.00", "", "VEHICLE", "Auto")]));
        expect(w.consumed).toBeNull();
        expect(w.notes.join()).toContain("cierre de: Auto");
    });
    it("cero o negativo: aumento sin justificar", () => {
        expect(run(year([item("0.00", "10.00")])).notes.join()).toContain("sin justificar");
        expect(run(year([item("10.00", "0.00")])).notes).toEqual([]);
    });
    it("compara con lo pagado que no se dedujo, no con todo lo pagado", () => {
        // Alquiler: paga 1.000 y deduce 400; quedan 600 en el consumo. El 10 % es sobre el mismo alquiler.
        const d = (rent: string, more: YearData["deductions"] = {}) => year([item("0.00", "0.00")], { incomes: [income("RENT", rent)], deductions: { RENT: "1000.00", ...more } });
        expect(run(d("1000.00")).notes).toEqual([]);
        expect(run(d("900.00")).notes.join()).toContain("$ 600,00");
        expect(run(d("900.00", { RENT_TENTH: "1000.00" })).notes.join()).toContain("$ 500,00");
    });
    it("el inicio tiene que ser el cierre anterior", () => {
        const prior: YearWealth = { items: [item("1.00", "80.00")], concepts: [] };
        expect(run(year([item("80.00", "0.00")]), { prior }).notes).toEqual([]);
        expect(run(year([item("90.00", "0.00")]), { prior }).notes.join()).toContain("no coincide con el cierre de 2024");
    });
    it("sin los montos del año no calcula", () => expect(run(year([item("10.00", "0.00")]), { y: 2024 })).toMatchObject({ consumed: null, notes: [expect.stringContaining("2024")] }));
});

describe("carga del patrimonio", () => {
    it("el cierre pasa como inicio y lo que ya no está, no", () => expect(carryWealth({ items: [item("1.00", "5.00"), item("9.00", "0.00"), item("7.00", "")], concepts: [{ kind: "INHERITANCE", amount: "1.00", note: "" }] })).toEqual({ items: [item("5.00", ""), item("", "")], concepts: [] }));
    it("los años guardados antes se leen igual, y rechaza valores inválidos", () => {
        const old: Partial<YearData> = { ...EMPTY_YEAR };
        delete old.wealth;
        expect(parseYearData(old)).toEqual({ ok: true, value: EMPTY_YEAR });
        const good = year([item("0.00", "", "DEBT", "Banco")], {}, [{ kind: "OTHER_IN", amount: "1.00", note: "x" }]);
        expect(parseYearData(good)).toEqual({ ok: true, value: good });
        for (const wealth of [{ items: [item("-1.00", "0.00")], concepts: [] }, { items: [{ ...item("1.00", "1.00"), kind: "X" }], concepts: [] }, { items: [], concepts: [{ kind: "OTHER_IN", amount: "0.00", note: "" }] }, { items: [] }]) expect(parseYearData({ ...EMPTY_YEAR, wealth }).ok).toBe(false);
    });
});
