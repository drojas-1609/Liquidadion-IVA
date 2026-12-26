import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { parseCompanyData } from "@/lib/income-tax/company";
import { EMPTY_COMPANY } from "@/lib/income-tax/company-types";
import { settleCap, type CapRow } from "@/lib/income-tax/monotributo-cap";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { EMPTY_YEAR, parseYearData, type YearData } from "@/lib/income-tax/types";
import { settleWealth } from "@/lib/income-tax/wealth";

/** Datos sintéticos. */
const buy = (supplier: string, amount: number, over: Partial<CapRow> = {}): CapRow => ({ supplier, name: supplier, amount: D(amount), capitalGoods: false, ...over });
const c = (supplier: string, amount: number, condition: number | null = 6, operation = true, capitalGoods = false) => buy(supplier, amount, { capitalGoods, monotributista: { operation, condition } });
const many = (n: number, supplier: string, amount: number, condition: number | null = 6) => Array.from({ length: n }, () => c(supplier, amount, condition));
const one = (rows: CapRow[], choices = {}) => settleCap(rows, choices).suppliers[0];

describe("tope de compras a monotributistas", () => {
    it("2 % por proveedor sobre el total de compras, incluidas las suyas", () => {
        const r = settleCap([buy("80|9", 95000), c("80|1", 5000)], {});
        expect(r).toMatchObject({ base: "100000.00", one: "2000.00", all: "8000.00", excess: "3000.00" });
        expect(r.suppliers).toEqual([{ key: "80|1", name: "80|1", operations: 1, status: "CAPPED", amount: "5000.00", excess: "3000.00" }]);
    });
    it("8 % entre todos, repartido en proporción y sin correr centavos", () => {
        const r = settleCap([buy("80|9", 90000), ...["1", "2", "3", "4", "5", "6"].map((k) => c(`80|${k}`, k === "6" ? 1000 : 1800))], {});
        expect([r.one, r.all, r.excess]).toEqual(["2000.00", "8000.00", "2000.00"]);
        const uneven = settleCap([buy("80|9", 93), ...["1", "2", "3", "4", "5", "6", "7"].map((k) => c(`80|${k}`, 1.37))], {});
        expect(D(9.59).minus(uneven.excess).toFixed(2)).toBe(uneven.all);
    });
    it("recurrente: más de 23 facturas de bienes o más de 9 de servicios", () => {
        const status = (n: number, choice?: string) => one([buy("80|9", 1000), ...many(n, "80|1", 100)], choice ? { "80|1": choice } : {}).status;
        expect([9, 10, 23, 24].map((n) => status(n))).toEqual(["CAPPED", "PENDING", "PENDING", "RECURRENT"]);
        expect([status(10, "GOODS"), status(9, "SERVICES"), status(10, "SERVICES"), status(1, "NONE")]).toEqual(["CAPPED", "CAPPED", "RECURRENT", "NONE"]);
    });
    it("las notas de crédito bajan el importe y no cuentan como operación", () => {
        expect(one([buy("80|9", 1000), ...many(9, "80|1", 100), c("80|1", -100, 6, false)])).toMatchObject({ operations: 9, amount: "800.00", status: "CAPPED" });
        expect(one([buy("80|9", 1000), c("80|1", -100, 6, false)]).excess).toBe("0.00");
    });
    it("ficha exenta: sin tope, salvo que el estudio diga qué vende; la del monotributo social tiene tope", () => {
        expect([4, 13, null].map((k) => one([buy("80|9", 100), c("80|1", 100, k)]).status)).toEqual(["EXEMPT", "CAPPED", "CAPPED"]);
        expect(one([buy("80|9", 100), c("80|1", 100, 4)], { "80|1": "GOODS" }).status).toBe("CAPPED");
        expect(one([buy("80|9", 1000), ...many(24, "80|1", 100, 13)]).status).toBe("RECURRENT");
    });
    it("promovido: no se deduce nada, aunque sea recurrente, y no gasta el 8 % de los demás", () => {
        for (const choices of [{}, { "80|1": "SERVICES" }]) expect(one([buy("80|9", 97600), ...many(24, "80|1", 100, 16)], choices)).toMatchObject({ status: "PROMOTED", excess: "2400.00" });
        expect(one([buy("80|9", 100), c("80|1", 100, 16)], { "80|1": "NONE" })).toMatchObject({ status: "NONE", excess: "0.00" });
        const r = settleCap([buy("80|9", 82000), c("80|1", 10000, 16), ...["2", "3", "4", "5"].map((k) => c(`80|${k}`, 2000)), c("80|6", 500, 16, true, true)], {});
        expect(r).toMatchObject({ base: "100500.00", all: "8040.00", excess: "10000.00", capitalGoods: "500.00" });
    });
    it("los bienes de uso cuentan en el total, sin recorte", () => expect(settleCap([c("80|1", 1000, 6, true, true)], {})).toMatchObject({ base: "1000.00", excess: "0.00", capitalGoods: "1000.00" }));
    it("sin documento no se puede saber si es recurrente", () => expect(one([buy("80|9", 100), ...many(30, "-", 10)]).status).toBe("CAPPED"));
    it("la factura A del mismo proveedor no tiene tope", () => expect(one([buy("80|1", 900), c("80|1", 100)])).toMatchObject({ amount: "100.00", excess: "80.00" }));
});

describe("en el resultado de la persona", () => {
    const rows = [buy("80|9", 95000), c("80|1", 5000), c("80|2", 700)].map((r) => ({ ...r, month: 3, proratedVat: ZERO }));
    const run = (d: Partial<YearData> = {}, mono = false) => { const data = { ...EMPTY_YEAR, activities: { "1": 4 as const }, suppliers: { "80|2": 0 as const }, ...d }; return { data, s: summarize([{ month: 3, activity: "1", amount: D(200000) }], rows, data, 12, mono) }; };
    it("baja el gasto como ajuste; el gasto personal no entra en el total", () => expect(run().s).toMatchObject({ categories: [{ expense: "100000.00", expenseAdjustments: "-3000.00", net: "103000.00" }], cap: { base: "100000.00", excess: "3000.00", applied: "3000.00" } }));
    it("va a la categoría del proveedor; sin categoría, todavía no se aplica", () => {
        expect(run({ suppliers: { "80|1": 3, "80|2": 0 } }).s.categories.map((x) => [x.category, x.expenseAdjustments])).toEqual([[3, "-3000.00"], [4, "0.00"]]);
        expect(run({ activities: {} }).s.cap).toMatchObject({ applied: "0.00" });
    });
    it("los gastos del monotributista no llevan tope: no se deducen", () => expect(run({ activities: {} }, true).s.cap.suppliers).toEqual([]));
    it("lo pagado de más no cambia el consumo", () => {
        const wealth = { items: [{ kind: "BANK" as const, name: "", opening: "0.00", closing: "0.00" }], concepts: [] };
        const consumed = ([{}, { "80|1": "NONE" }] as YearData["monotributistas"][]).map((monotributistas) => { const { data, s } = run({ wealth, monotributistas }); return settleWealth(data, s, computeTax(s, data, 2025), 2025, "0.00", null).consumed; });
        expect(consumed[0]).toBe(consumed[1]);
    });
});

it("carga: los papeles viejos se leen igual y rechaza valores raros", () => {
    const { monotributistas: a, ...year } = EMPTY_YEAR, { monotributistas: b, ...company } = EMPTY_COMPANY;
    expect([a, b]).toEqual([{}, {}]);
    expect(parseYearData(year)).toEqual({ ok: true, value: EMPTY_YEAR });
    expect(parseCompanyData(company)).toEqual({ ok: true, value: EMPTY_COMPANY });
    for (const m of [{ "80|1": "X" }, { "a b": "GOODS" }, [], null, { "80|1": "toString" }]) expect([parseYearData({ ...EMPTY_YEAR, monotributistas: m }).ok, parseCompanyData({ ...EMPTY_COMPANY, monotributistas: m }).ok]).toEqual([false, false]);
});
