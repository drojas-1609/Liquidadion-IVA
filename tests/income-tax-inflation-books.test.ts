import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import type { BookAsset } from "@/lib/income-tax/books";
import { applyInflationBooks, isOwnerAccount, openingFromBooks, type ClosingAccount, type InflationBooks } from "@/lib/income-tax/inflation-books";
import { EMPTY_YEAR, parseYearData, type YearData, type YearInflation } from "@/lib/income-tax/types";

/** Datos sintéticos. */
const account = (name: string, group: ClosingAccount["group"], amount: number, code = "1"): ClosingAccount => ({ code, name, group, amount: D(amount) });
const data = (inflation: Partial<YearInflation> = {}, over: Partial<YearData> = {}): YearData => ({ ...EMPTY_YEAR, inflation: { ...EMPTY_YEAR.inflation, ...inflation }, ...over });
const books = (over: Partial<InflationBooks> = {}): InflationBooks => ({ closing: [], stockPending: false, pendingPrior: 0, movements: [], ...over });
const asset = (over: Partial<BookAsset> = {}): BookAsset => ({ id: "a1", name: "Horno", category: "Máquinas", acquired: "2025-03-10", disposed: null, linked: D(0), carCap: null, cost: D(500), years: 10, ...over });
const withdrawal = { key: "M:e1", kind: "WITHDRAWAL" as const, month: "2025-04", amount: "100.00", note: "Banco", review: false };
const run = (d: YearData, b = books(), assets: BookAsset[] = [], c: 3 | 4 | null = 3) => applyInflationBooks(d, b, assets, 2025, c);

describe("saldos al cierre anterior desde la contabilidad", () => {
    it("reparte por rubro y deja afuera bienes de uso, Ganancias, patrimonio y la cuenta particular", () => {
        const r = openingFromBooks([
            account("Banco", "CASH_BANKS", 1000), account("Deudores por ventas", "TRADE_RECEIVABLES", 200), account("IIBB saldo a favor", "TAX_CREDITS", 30), account("Mercaderías", "INVENTORIES", 400),
            account("Rodados", "FIXED_ASSETS", 9999), account("Anticipos de Impuesto a las Ganancias", "TAX_CREDITS", 9999), account("Impuesto a las Ganancias a pagar", "TAX_PAYABLES", -9999), account("Capital", "EQ_CAPITAL", -9999), account("Cuentas particulares de socios", "OTHER_PAYABLES", -9999),
            account("Proveedores", "TRADE_PAYABLES", -300), account("Préstamos", "LOANS", -50), account("Sueldos a pagar", "PAYROLL_PAYABLES", -70), account("IIBB a pagar", "TAX_PAYABLES", -5), account("Anticipos de clientes", "OTHER_PAYABLES", -8),
        ]);
        expect(r.amounts).toEqual({ CASH: "1000.00", RECEIVABLES: "230.00", INVENTORY: "400.00", TRADE: "300.00", BANK: "50.00", TAX_SOCIAL: "75.00", OTHER_LIABILITIES: "8.00" });
    });
    it("un saldo al revés pasa al otro lado", () => expect(openingFromBooks([account("Banco", "CASH_BANKS", -100), account("Proveedores", "TRADE_PAYABLES", 40)]).amounts).toEqual({ BANK: "100.00", RECEIVABLES: "40.00" }));
    it("compensa débito y crédito de IVA; lo determinado a pagar es deuda aparte", () => {
        const credit = account("IVA crédito fiscal", "TAX_CREDITS", 100), due = account("IVA a pagar", "TAX_PAYABLES", -20);
        expect(openingFromBooks([credit, account("IVA débito fiscal", "TAX_PAYABLES", -60), due]).amounts).toEqual({ VAT: "40.00", TAX_SOCIAL: "20.00" });
        expect(openingFromBooks([credit, account("IVA débito fiscal", "TAX_PAYABLES", -160)]).amounts).toEqual({ TAX_SOCIAL: "60.00" });
    });
    it("avisa lo que no tiene rubro, lo que excluye y la mercadería sin ajustar", () => {
        const r = run(data(), books({ closing: [account("Rara", null, 5, "1.9"), account("Previsión", "PROVISIONS", -5, "2.6"), account("Mercaderías", "INVENTORIES", 5)], stockPending: true, pendingPrior: 2 }));
        expect(r.view.opening).toEqual({});
        expect(r.view.missing).toHaveLength(4);
    });
});

describe("ajuste por inflación automático de la empresa unipersonal", () => {
    it("sin apertura no usa saldos parciales y lo pide, salvo que ya estén cargados", () => {
        expect(run(data(), books({ closing: null })).view.missing.join()).toContain("faltan los saldos");
        expect(run(data({ opening: { CASH: "1.00" } }), books({ closing: null })).view.missing).toEqual([]);
    });
    it("lo cargado manda sobre los libros, también el cero", () => {
        const r = run(data({ opening: { CASH: "0.00" } }), books({ closing: [account("Banco", "CASH_BANKS", 100), account("Proveedores", "TRADE_PAYABLES", -40)] }));
        expect(r.inflation.opening).toEqual({ CASH: "0.00", TRADE: "40.00" });
        expect(r.view.opening).toEqual({ CASH: "100.00", TRADE: "40.00" });
    });
    it("retiros y aportes entran en su mes; el importe corregido manda", () => {
        const b = books({ movements: [withdrawal, { ...withdrawal, key: "M:e2", kind: "CONTRIBUTION", amount: "30.00" }] });
        expect(run(data(), b).inflation.movements.map((m) => [m.kind, m.amount])).toEqual([["WITHDRAWAL", "100.00"], ["CONTRIBUTION", "30.00"]]);
        const r = run(data({ auto: { "M:e1": "80.00", "M:e2": "0.00" } }), b);
        expect(r.inflation.movements.map((m) => m.amount)).toEqual(["80.00"]);
        expect(r.view.items[1]).toMatchObject({ auto: "30.00", used: "0.00", corrected: true });
    });
    it("no cuenta dos veces: ni con el total del año ni con un movimiento igual ya cargado", () => {
        const b = books({ movements: [withdrawal] });
        const total = run(data({ drawings: "1200.00" }), b);
        expect(total.inflation.movements).toEqual([]);
        expect(total.view.missing.join()).toContain("100,00");
        expect(run(data({ movements: [{ kind: "WITHDRAWAL", month: "2025-04", amount: "100.00", note: "" }] }), b).inflation.movements).toHaveLength(1);
    });
    it("lo que puede ser el cierre del ejercicio se muestra y no se suma", () => {
        const r = run(data(), books({ movements: [{ ...withdrawal, review: true }] }));
        expect(r.inflation.movements).toEqual([]);
        expect(r.view.items).toMatchObject([{ auto: "100.00", used: "0.00" }]);
    });
    it("bienes de uso: sólo los del año, de la empresa y que siguen al cierre", () => {
        const assets = [asset(), asset({ id: "a2", acquired: "2024-12-31" }), asset({ id: "a3", disposed: "2025-12-31" }), asset({ id: "a4", disposed: "2026-01-02" }), asset({ id: "a5" })];
        const r = run(data({}, { books: { "F:a5": { category: 0 } } }), books(), assets);
        expect(r.view.items.map((i) => i.key)).toEqual(["F:a1", "F:a4"]);
        expect(run(data(), books(), assets, 4).view.items).toEqual([]);
        expect(run(data({}, { books: { "F:a5": { category: 3 } } }), books(), assets, 4).view.items.map((i) => i.key)).toEqual(["F:a5"]);
    });
    it("reconoce la cuenta del titular", () => expect(["Cuenta particular del titular", "Cuentas particulares de socios", "Retiros", "Retiros del titular", "Capital social", "Retiro de residuos"].map(isOwnerAccount)).toEqual([true, true, true, true, false, false]));
    it("guarda las correcciones y rechaza claves ajenas", () => {
        const d = data({ auto: { "M:e1": "0.00", "F:a1": "5.00" }, opening: { CASH: "0.00" } });
        expect(parseYearData(d)).toEqual({ ok: true, value: d });
        expect(parseYearData({ ...d, inflation: { ...d.inflation, auto: undefined } })).toMatchObject({ ok: true, value: { inflation: { auto: {} } } });
        for (const auto of [{ X: "1.00" }, { "M:e1": "-1" }]) expect(parseYearData({ ...d, inflation: { ...d.inflation, auto } }).ok).toBe(false);
    });
});
