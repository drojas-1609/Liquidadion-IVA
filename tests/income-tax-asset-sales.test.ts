import { describe, expect, it } from "vitest";
import { settleSales, type SalePeriod } from "@/lib/income-tax/asset-sales";
import { parseSales, plusYear, type AssetSale, type NewProperty, type Replacement } from "@/lib/income-tax/asset-sales-types";
import { computeCompany, parseCompanyData } from "@/lib/income-tax/company";
import { EMPTY_COMPANY } from "@/lib/income-tax/company-types";
import { summarize } from "@/lib/income-tax/summary";
import { EMPTY_YEAR, parseYearData } from "@/lib/income-tax/types";

/** Datos sintéticos. Índices redondos: baja inflación (menos del 100 % en 36 meses) salvo en HIGH. */
const LOW = { "2021-12": "90", "2022-12": "95", "2023-03": "100", "2023-12": "100", "2024-12": "110", "2025-12": "120", "2026-06": "150", "2026-12": "160", "2027-12": "200" };
const HIGH = { ...LOW, "2023-12": "70" };
const sale = (over: Partial<AssetSale> = {}): AssetSale => ({ id: "s1", name: "Auto", acquired: "2023-03-10", cost: "100000.00", years: 5, sold: "2026-06-20", price: "90000.00", booked: "", category: 3, from: "", replace: false, replacement: null, property: null, ...over });
const next = (over: Partial<Replacement> = {}): Replacement => ({ name: "Nuevo", acquired: "2026-06-25", cost: "200000.00", years: 5, car: false, property: null, ...over });
const year = (y: number, ...sales: AssetSale[]): SalePeriod => ({ start: `${y}-01-01`, end: `${y}-12-31`, sales });
const settle = (periods: SalePeriod[], indexes: Record<string, string> = LOW, books = false) => settleSales(periods, indexes, { adjusts: (s) => books || s.category === 3, books });
const total = (...a: Parameters<typeof settle>) => settle(...a).total;

describe("venta de bienes de uso", () => {
    it("costo: compra menos los años usados, actualizado por IPC hasta la venta", () => {
        // 100.000 menos 3/5 = 40.000; por 150/100 = 60.000.
        expect(settle([year(2026, sale())]).results).toEqual([{ id: "s1", computable: "60000.00", gain: "30000.00" }]);
    });
    it("con ajuste por inflación actualiza hasta el cierre anterior; la profesión, hasta la venta", () => {
        const r = settle([year(2026, sale())], HIGH);
        expect(r.results[0].computable).toBe("48000.00"); // 40.000 × 120/100
        expect(r.startValue).toBe("48000.00");
        expect(settle([year(2026, sale({ category: 4 }))], HIGH).results[0].computable).toBe("60000.00");
        expect(settle([year(2026, sale({ acquired: "2026-01-05" }))], HIGH).results[0].computable).toBe("100000.00");
    });
    it("lo comprado antes de 2018 no se actualiza, y totalmente amortizado todo es ganancia", () => {
        expect(settle([year(2026, sale({ acquired: "2017-12-31", years: 10 }))]).results[0].computable).toBe("10000.00");
        expect(total([year(2026, sale({ acquired: "2019-01-01" }))])).toBe("90000.00");
    });
    it("sin índice, avisa y no actualiza; fuera del ejercicio, no suma", () => {
        const r = settle([year(2026, sale({ sold: "2026-05-20" }))]);
        expect(r.results[0].computable).toBe("40000.00");
        expect(r.notes.join()).toContain("falta el índice de 2026-05");
        const out = settle([year(2025, sale())]);
        expect(out.total).toBe("0.00");
        expect(out.notes.join()).toContain("no es de este ejercicio");
    });
    it("sociedades: saca el resultado contable, el cargado o el que sale del valor residual", () => {
        expect(total([year(2026, sale())], LOW, true)).toBe("-20000.00"); // 30.000 − (90.000 − 40.000)
        expect(total([year(2026, sale({ booked: "-5000.00" }))], LOW, true)).toBe("35000.00");
        expect(total([year(2026, sale({ booked: "90000.00" }))])).toBe("-60000.00");
    });
});

describe("venta y reemplazo (art. 71)", () => {
    const opted = (r: Replacement | null, over: Partial<AssetSale> = {}) => sale({ replace: true, replacement: r, ...over });
    it("la ganancia no tributa y baja la amortización del nuevo hasta agotarla", () => {
        const s = opted(next());
        // 30.000 / 5 = 6.000, actualizados desde 06/2026.
        expect(total([year(2026, s)])).toBe("6400.00");
        expect(total([year(2026, s), year(2027)])).toBe("8000.00");
        expect(settle([year(2026, s), year(2031)]).lines).toEqual([]);
    });
    it("comprado en un ejercicio anterior: devuelve lo amortizado de más", () => {
        const r = settle([year(2026, opted(next({ acquired: "2025-12-01" })))]);
        expect(r.lines.map((l) => l.amount)).toEqual(["0.00", "8000.00", "8000.00"]); // 6.000 × 160/120, por 2025 y por 2026
    });
    it("sin comprar en el año: tributa en el ejercicio en que vence, actualizada", () => {
        const s = opted(null);
        const first = settle([year(2026, s)]);
        expect(first.total).toBe("0.00");
        expect(first.notes.join()).toContain("hasta el 20/06/2027");
        expect(total([year(2026, s), year(2027)])).toBe("37500.00"); // 30.000 × 200/160
        expect(total([year(2026, s), year(2028)])).toBe("0.00");
    });
    it("la ganancia que supera el costo del nuevo tributa al vencer el plazo", () => {
        const s = opted(next({ cost: "10000.00" }));
        expect(settle([year(2026, s)]).lines.map((l) => l.label)).toEqual(["Venta: Auto", "Reemplazo por Nuevo: menor amortización"]);
        expect(settle([year(2026, s), year(2027)]).lines[0]).toMatchObject({ label: "Reemplazo de Auto: ganancia sin afectar", amount: "25000.00" });
    });
    it("un auto con tope: la menor amortización sólo cuenta por debajo de $ 20.000", () => {
        expect(settle([year(2026, opted(next({ car: true })))]).lines.map((l) => l.amount)).toEqual(["0.00"]);
        expect(total([year(2026, opted(next({ car: true, cost: "40000.00" })))])).toBe("2000.00"); // (20.000 − 10.000) / 5
    });
    it("al vender el reemplazo, la ganancia afectada baja su costo y deja de amortizar", () => {
        const second = sale({ id: "s2", name: "Nuevo", acquired: "2026-06-25", cost: "200000.00", sold: "2027-12-10", price: "300000.00", from: "s1" });
        const r = settle([year(2026, opted(next())), year(2027, second)]);
        // (200.000 − 30.000) × 4/5 × 200/150
        expect(r.results).toEqual([{ id: "s2", computable: "181333.33", gain: "118666.67" }]);
        expect(r.lines).toHaveLength(1);
    });
    it("con pérdida, la opción no tiene efecto", () => {
        const r = settle([year(2026, opted(next(), { price: "50000.00" }))]);
        expect(r.total).toBe("-10000.00");
        expect(r.notes.join()).toContain("no da ganancia");
    });
});

describe("inmuebles (arts. 63, 71 y 87; decreto, art. 159)", () => {
    // 1.000.000, de los que 400.000 son terreno; afectado desde el 10/03/2023 y vendido en el 2.º trimestre de 2026.
    const house = (over: Partial<AssetSale> = {}) => sale({ id: "h1", name: "Local", cost: "1000000.00", years: 50, price: "3000000.00", property: { land: "400000.00", used: "2023-03-10", works: [] }, ...over });
    const home = (over: Partial<Replacement> = {}, property: Partial<NewProperty> = {}) => next({ name: "Depósito", acquired: "2026-06-25", cost: "3000000.00", years: 50, property: { land: "1000000.00", building: null, ...property }, ...over });
    const opted = (r: Replacement | null, over: Partial<AssetSale> = {}) => house({ replace: true, replacement: r, ...over });
    it("costo: el edificio se amortiza 2 % por año, por trimestre; el terreno, no", () => {
        // 13 trimestres: 600.000 × 13/200 = 39.000. (400.000 + 561.000) × 150/100.
        expect(settle([year(2026, house())]).results[0]).toMatchObject({ computable: "1441500.00", gain: "1558500.00" });
    });
    it("las obras se suman, con su fecha y su amortización", () => {
        const works = [{ date: "2024-12-15", cost: "110000.00" }]; // 6 trimestres: 110.000 × 194/200 × 150/110
        expect(settle([year(2026, house({ property: { land: "400000.00", used: "2023-03-10", works } }))]).results[0].computable).toBe("1587000.00");
    });
    it("con ajuste por inflación, el valor al inicio no incluye obras del ejercicio", () => {
        const r = settle([year(2026, house({ property: { land: "400000.00", used: "2023-03-10", works: [{ date: "2026-06-01", cost: "50000.00" }] } }))], HIGH);
        expect(r.startValue).toBe("1153200.00"); // 961.000 × 120/100
        expect(r.results[0].computable).toBe("1203200.00");
    });
    it("reinversión total: difiere toda la ganancia y baja sólo la amortización del edificio", () => {
        const s = opted(home()), r = settle([year(2026, s)]);
        // 1.558.500 × 2/3 = 1.039.000; tres trimestres de 200, por 160/150.
        expect(r.lines.map((l) => l.amount)).toEqual(["0.00", "16624.00"]);
        expect(total([year(2026, s), year(2027)])).toBe("27706.67"); // cuatro trimestres, por 200/150
    });
    it("reinversión parcial: la proporción que falta tributa al vencer el año", () => {
        const s = opted(home({ cost: "1500000.00" }, { land: "1500000.00" })), first = settle([year(2026, s)]);
        expect(first.total).toBe("0.00");
        expect(first.notes.join()).toContain("50,00 %");
        expect(first.notes.join()).toContain("sólo terreno");
        expect(settle([year(2026, s), year(2027)]).lines).toMatchObject([{ label: "Reemplazo de Local: ganancia sin afectar", amount: "974062.50" }]); // 779.250 × 200/160
    });
    it("compara a moneda del mismo mes, comprado antes o después de vender", () => {
        const months = { ...LOW, "2026-03": "125" };
        // Antes: 2.500.000 × 150/125 = 3.000.000, todo reinvertido.
        expect(settle([year(2026, opted(home({ acquired: "2026-03-01", cost: "2500000.00" })))], months).notes.join()).not.toContain("reinvirtió");
        // Después: el precio llega a 3.200.000 y se reinvirtieron 3.000.000.
        expect(settle([year(2026, opted(home({ acquired: "2026-12-01" })))]).notes.join()).toContain("93,75 %");
    });
    it("obra: espera a que termine, y si no termina en cuatro años tributa todo", () => {
        const pending = opted(home({ cost: "0.00", acquired: "2026-08-01" }, { land: "0.00", building: { started: "2026-08-01", finished: "", works: [] } }));
        const first = settle([year(2026, pending)]);
        expect(first.total).toBe("0.00");
        expect(first.notes.join()).toContain("hasta el 01/08/2030");
        expect(settle([year(2026, pending), year(2030)], { ...LOW, "2030-12": "320" }).lines).toMatchObject([{ amount: "3117000.00", note: expect.stringContaining("No terminó la obra") }]);
        const done = opted(home({ cost: "0.00", acquired: "2026-08-01" }, { land: "0.00", building: { started: "2026-08-01", finished: "2027-12-05", works: [{ date: "2026-12-10", cost: "3200000.00" }] } }));
        expect(settle([year(2026, done)]).total).toBe("0.00");
        // Precio 3.000.000 × 200/150 = inversión 3.200.000 × 200/160: todo reinvertido, y un trimestre de amortización.
        expect(total([year(2026, done), year(2027)])).toBe("7792.50");
    });
    it("al vender el reemplazo, la ganancia diferida baja su costo y la amortización corre hasta el trimestre anterior", () => {
        const second = house({ id: "h2", name: "Depósito", acquired: "2026-06-25", cost: "3000000.00", sold: "2027-12-10", price: "5000000.00", from: "h1", property: { land: "1000000.00", used: "2026-06-25", works: [] } });
        const r = settle([year(2026, opted(home())), year(2027, second)]);
        // Queda 1.441.500: 480.500 de terreno y 961.000 × 194/200 de edificio, por 200/150.
        expect(r.results[0].computable).toBe("1883560.00");
        expect(r.lines.find((l) => l.label.includes("menor amortización"))?.amount).toBe("20780.00"); // tres trimestres
    });
    it("valida afectación de dos años, plazos de obra, terreno y categoría", () => {
        expect(parseSales([opted(home())])).toEqual({ ok: true, value: [opted(home())] });
        const building = (b: object) => opted(home({ cost: "0.00", acquired: "" }, { land: "0.00", building: { started: "2027-06-20", finished: "", works: [], ...b } }));
        expect(parseSales([building({})])).toMatchObject({ ok: true, value: [{ replacement: { acquired: "2027-06-20" } }] });
        for (const bad of [house({ category: 4 }), house({ property: { land: "1000000.01", used: "2023-03-10", works: [] } }), house({ property: { land: "0.00", used: "2023-03-09", works: [] } }), house({ property: { land: "0.00", used: "2023-03-10", works: [{ date: "2026-07-01", cost: "1.00" }] } }), opted(home(), { property: { land: "0.00", used: "2024-06-21", works: [] } }), opted(next()), building({ started: "2027-06-21" }), building({ finished: "2031-06-21", works: [{ date: "2028-01-01", cost: "1.00" }] }), building({ finished: "2028-01-01" })]) expect(parseSales([bad]).ok).toBe(false);
    });
    it("lo guardado antes, sin el dato de inmueble, se lee igual", () => {
        const current = sale({ replace: true, replacement: next() });
        expect(parseSales([{ ...current, property: undefined, replacement: { ...current.replacement, property: undefined } }])).toEqual({ ok: true, value: [current] });
    });
});

describe("carga y conexión", () => {
    it("valida fechas, plazo de un año, identificador y datos del reemplazo", () => {
        expect(parseSales([sale({ replace: true, replacement: next({ acquired: "2027-06-20" }) })]).ok).toBe(true);
        for (const bad of [sale({ sold: "2023-01-01" }), sale({ acquired: "2023-02-30" }), sale({ cost: "0.00" }), sale({ years: 0 }), sale({ from: "s1" }), sale({ replace: true, replacement: next({ acquired: "2027-06-21" }) }), sale({ replace: true, replacement: next({ name: " " }) })]) expect(parseSales([bad]).ok).toBe(false);
        expect(parseSales([sale(), sale()]).ok).toBe(false);
        expect(parseSales([sale({ replacement: next() })])).toMatchObject({ value: [{ replacement: null }] });
        expect(plusYear("2024-02-29")).toBe("2025-02-28");
    });
    it("los papeles guardados antes se leen igual", () => {
        expect(parseCompanyData({ ...EMPTY_COMPANY, sales: undefined })).toEqual({ ok: true, value: EMPTY_COMPANY });
        expect(parseYearData({ ...EMPTY_YEAR, sales: undefined })).toEqual({ ok: true, value: EMPTY_YEAR });
    });
    it("sociedades: entra en el módulo 4 y en el resultado", () => {
        const r = computeCompany({ startDate: "2026-01-01", endDate: "2026-12-31", simple: false, adjusted: { preTax: "1000000.00", tax: "0" }, historic: { preTax: "1000000.00" }, opening: [], indexes: LOW, partners: [], bankTax: { expense: "0", asset: "0" } }, { ...EMPTY_COMPANY, sales: [sale({ booked: "10000.00" })] });
        expect(r.result).toBe("1020000.00");
        expect(r.steps.find((s) => s.label === "Venta: Auto")).toMatchObject({ module: 4, amount: "20000.00" });
    });
    it("personas: suma en su categoría", () => {
        const { lines } = settle([year(2026, sale({ category: 4 }))]);
        expect(summarize([], [], EMPTY_YEAR, 12, false, lines).categories).toMatchObject([{ category: 4, other: "30000.00", net: "30000.00" }]);
    });
});
