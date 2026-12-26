import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { suggestAccounts } from "@/lib/eecc/asset-categories";
import { assetSchedule, saleResult, yearStart } from "@/lib/eecc/asset-schedule";
import { parseAssetFields } from "@/lib/eecc/fixed-assets";
import { autoSales, disposedAsset, type SoldAsset } from "@/lib/income-tax/asset-sales-auto";
import type { AssetSale } from "@/lib/income-tax/asset-sales-types";

/** Datos sintéticos. */
const asset = (over = {}) => ({ id: "a1", annex: "I" as const, category: "Rodados", description: "Auto", acquisitionDate: "2024-03-10", cost: D(1000), usefulLifeYears: 5, assetAccountId: "x", accumulatedAccountId: "y", expenseAccountId: "z", disposalDate: null as string | null, disposalAccountId: null, carCap: null as boolean | null, ...over });
const indices = new Map([["2024-03", D(100)], ["2024-12", D(150)], ["2025-12", D(200)]]);
const options = { closeMonth: 12, today: "2026-12-26", person: true, indices };

describe("cuadro de amortización del bien", () => {
    it("histórica, ajustada e impositiva por año; sin índice de cierre no inventa", () => {
        expect(assetSchedule(asset(), options)).toEqual([
            { close: "2024-12-31", depreciation: "200.00", accumulated: "200.00", residual: "800.00", adjusted: { depreciation: "300.00", residual: "1200.00" }, tax: "300.00" },
            { close: "2025-12-31", depreciation: "200.00", accumulated: "400.00", residual: "600.00", adjusted: { depreciation: "400.00", residual: "1200.00" }, tax: "400.00" },
            { close: "2026-12-31", depreciation: "200.00", accumulated: "600.00", residual: "400.00", adjusted: null, tax: null },
        ]);
    });
    it("respeta el mes de cierre de la sociedad y para en la baja o al terminar la vida útil", () => {
        expect(yearStart("2024-03-10", 6)).toBe("2023-07-01");
        expect(assetSchedule(asset(), { ...options, person: false, closeMonth: 6 }).map((r) => r.close)).toEqual(["2024-06-30", "2025-06-30", "2026-06-30", "2027-06-30"]);
        const sold = assetSchedule(asset({ disposalDate: "2025-05-01" }), options);
        expect(sold.map((r) => [r.close, r.depreciation, r.residual])).toEqual([["2024-12-31", "200.00", "800.00"], ["2025-12-31", "0.00", "0.00"]]);
        expect(assetSchedule(asset({ acquisitionDate: "2010-01-01" }), options)).toHaveLength(5);
        expect(assetSchedule(asset({ usefulLifeYears: 0 }), options)).toEqual([]);
    });
    it("el tope de los autos limita sólo Ganancias", () => {
        const [first] = assetSchedule(asset({ cost: D(500_000), carCap: true }), options);
        expect([first.depreciation, first.tax]).toEqual(["100000.00", "4000.00"]);
    });
    it("resultado de la venta: precio menos valor residual al inicio del ejercicio", () => {
        expect(saleResult(asset({ disposalDate: "2026-02-01" }), D(900), 12).toFixed(2)).toBe("300.00");
    });
});

describe("ficha del bien", () => {
    const raw = { annex: "I", category: "Rodados", description: "Auto", acquisitionDate: "2024-03-10", cost: "1000", usefulLifeYears: "5", assetAccountId: "x", accumulatedAccountId: "y", expenseAccountId: "z" };
    const invoice = (over = {}) => ({ invoiceId: "i1", kind: "PURCHASE", amount: "900.00", ...over });
    const fieldOf = (over: object) => { const r = parseAssetFields({ ...raw, ...over }); return r.ok ? null : r.field; };
    it("el costo puede superar a sus facturas, no al revés; sin baja no hay precio ni factura de venta", () => {
        expect(parseAssetFields({ ...raw, invoices: [invoice()], carCap: true })).toMatchObject({ ok: true, value: { carCap: true, disposalPrice: null, invoices: [{ invoiceId: "i1", kind: "PURCHASE" }] } });
        expect(fieldOf({ invoices: [invoice({ amount: "1000.01" })] })).toBe("cost");
        expect(fieldOf({ invoices: [invoice(), invoice()] })).toBe("invoices");
        expect(fieldOf({ invoices: [invoice({ amount: "0.00" })] })).toBe("invoices");
        expect(fieldOf({ invoices: [invoice({ kind: "OTRA" })] })).toBe("invoices");
        expect(fieldOf({ disposalPrice: "10.00" })).toBe("disposalDate");
        expect(fieldOf({ disposalDate: "2026-01-02", disposalPrice: "10.00", invoices: [invoice({ kind: "SALE" })] })).toBe("disposalPrice");
    });
    it("propone las cuentas del rubro por su nombre", () => {
        const plan = [["1", "1.06.01.01 Rodados"], ["2", "1.06.01.91 (−) Amortización acumulada rodados"], ["3", "4.03.01.02 Resultado por venta de bienes de uso"], ["4", "5.03.01.10 Amortizaciones de bienes de uso"]].map(([id, label]) => ({ id, label }));
        expect(suggestAccounts("Rodados", plan)).toEqual({ assetAccountId: "1", accumulatedAccountId: "2", expenseAccountId: "4", disposalAccountId: "3" });
        expect(suggestAccounts("Inmuebles", plan)).toMatchObject({ assetAccountId: "", accumulatedAccountId: "" });
    });
});

describe("ventas que entran solas a Ganancias", () => {
    const sold = (over: Partial<SoldAsset> = {}): SoldAsset => ({ id: "a1", name: "Auto", rubro: "Rodados", acquired: "2024-03-10", cost: "1000.00", years: 5, sold: "2026-02-01", price: "900.00", invoiced: "900.00", otherYear: false, ...over });
    const run = (a: SoldAsset, over = {}, loaded: AssetSale[] = []) => autoSales([a], loaded, { categoryOf: () => 3, person: true, replaced: false, ...over });
    it("toma precio y costo, y descuenta lo facturado para no contarlo dos veces", () => {
        expect(run(sold())).toMatchObject({ missing: [], sales: [{ id: "a1", price: "900.00", cost: "1000.00", booked: "900.00", category: 3 }] });
        expect(run(sold(), { person: false }).sales[0].booked).toBe("");
        expect(disposedAsset(sold(), "2026-01-01", true)).toMatchObject({ residual: "600.00", auto: true });
    });
    it("la cargada por el estudio manda; sin computar no entra", () => {
        expect(run(sold(), {}, [{ id: "a1" } as AssetSale])).toEqual({ sales: [], missing: [] });
        expect(run(sold(), { categoryOf: () => 0 })).toEqual({ sales: [], missing: [] });
    });
    it.each([["sin precio", { price: null }, {}], ["inmueble", { rubro: "Inmuebles" }, {}], ["terreno", { rubro: "Terrenos", years: 0 }, {}], ["otro año", { otherYear: true }, {}], ["sin categoría", {}, { categoryOf: () => null }], ["posible reemplazo", {}, { replaced: true }]])("%s: avisa y no suma", (_, a, over) => {
        const r = run(sold(a), over);
        expect(r.sales).toEqual([]);
        expect(r.missing).toHaveLength(1);
    });
});
