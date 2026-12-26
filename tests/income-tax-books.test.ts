import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { applyBooks, WAGES_KEY, yearDepreciation, type BookAccount, type BookAsset, type BooksInput } from "@/lib/income-tax/books";
import { EMPTY_YEAR, parseYearData, type YearData } from "@/lib/income-tax/types";

/** Datos sintéticos. */
const account = (id: string, name: string, balance: number, over: Partial<BookAccount> = {}): BookAccount => ({ id, code: `5.${id}`, name, income: false, nature: null, incomeTax: false, balance: D(balance), ...over });
const asset = (over: Partial<BookAsset> = {}): BookAsset => ({ id: "f1", name: "Torno", category: "Maquinarias", acquired: "2017-05-10", disposed: null, linked: D(0), carCap: null, cost: D(1000), years: 10, ...over });
const input = (over: Partial<BooksInput> = {}): BooksInput => ({ accounts: [], assets: [], bankTax: ZERO, credits: { withholding: "0.00", perception: "0.00", national: "0.00", advance: "0.00", bankTaxUsed: "0.00", from: "2025-08-01", to: "2026-07-31" }, nationalPerceptions: ZERO, employees: false, pendingMovements: 0, stock: false, monthsWithoutIibb: [], capitalGoods: ZERO, ...over });
const run = (i: Partial<BooksInput>, data: Partial<YearData> = {}, over: object = {}) => applyBooks({ ...EMPTY_YEAR, ...data }, input(i), { year: 2025, indexes: { "2020-03": "100", "2025-12": "400" }, defaultExpense: 3, monotributo: false, generalMonths: 12, ...over });
const used = (r: ReturnType<typeof run>) => r.full.adjustments.map((a) => [a.category, a.reason, a.amount]);

describe("gastos de la contabilidad", () => {
    it("entran como gasto de la categoría general; un saldo acreedor resta", () => {
        expect(used(run({ accounts: [account("1", "Cargas sociales", 100), account("2", "Diferencias", -30), account("3", "Sin saldo", 0)] }))).toEqual([[3, "UNBILLED", "100.00"], [3, "DISCOUNT", "30.00"]]);
    });
    it("la corrección manda aunque cambien los libros, y se puede volver a computar lo excluido", () => {
        const books = { "A:1": { amount: "80.00" }, "A:2": { category: 0 as const }, "A:3": { category: 4 as const } };
        const r = run({ accounts: [account("1", "Seguros", 100), account("2", "Personal", 50), account("3", "Multas", 7)] }, { books });
        expect(used(r)).toEqual([[3, "UNBILLED", "80.00"], [4, "UNBILLED", "7.00"]]);
        expect(r.view.items[0]).toMatchObject({ auto: "100.00", used: "80.00", corrected: true });
    });
    it("Ganancias, Bienes Personales, monotributo, multas y punitorios no se deducen solos", () => {
        const names = ["Impuesto sobre los Bienes Personales", "Monotributo", "Multas", "Intereses punitorios"];
        expect(used(run({ accounts: [account("0", "Impuesto a las ganancias", 9, { incomeTax: true }), ...names.map((n, i) => account(`${i + 1}`, n, 10))] }))).toEqual([]);
    });
    it("autónomos va a deducciones generales y el impuesto al cheque a pagos a cuenta; lo cargado, incluso cero, manda", () => {
        const i = { accounts: [account("1", "Aportes autónomos", 60)], bankTax: D(20) };
        expect(run(i).full).toMatchObject({ adjustments: [], deductions: { SELF_EMPLOYED: "60.00" }, credits: { BANK_TAX: "20.00" } });
        expect(run(i, { deductions: { SELF_EMPLOYED: "0.00" }, credits: { BANK_TAX: "5.00" } }).full).toMatchObject({ deductions: { SELF_EMPLOYED: "0.00" }, credits: { BANK_TAX: "5.00" } });
    });
    it("sueldos: los del asiento; si no hay, pide un total y no lo suma dos veces cuando aparece", () => {
        const wages = account("1", "Sueldos", 500, { nature: "SALARIES" });
        expect(used(run({ accounts: [wages], employees: true }))).toEqual([[3, "UNBILLED", "500.00"]]);
        expect(run({ employees: true }).view.missing.join()).toContain("total bruto");
        const typed = { books: { [WAGES_KEY]: { amount: "650.00" } } };
        expect(used(run({ employees: true }, typed))).toEqual([[3, "UNBILLED", "650.00"]]);
        const both = run({ accounts: [wages], employees: true }, typed);
        expect(used(both)).toEqual([[3, "UNBILLED", "650.00"]]);
        expect(both.view.items).toMatchObject([{ key: WAGES_KEY, auto: "500.00", used: "650.00" }]);
    });
    it("sin categoría pide elegirla y no suma; el monotributista no deduce", () => {
        const i = { accounts: [account("1", "Seguros", 100)] };
        const r = run(i, {}, { defaultExpense: null });
        expect([used(r), r.view.missing]).toEqual([[], ["Elegí la categoría general de los gastos: hay 1 concepto de la contabilidad sin sumar, por $ 100,00."]]);
        expect(used(run(i, {}, { monotributo: true }))).toEqual([]);
    });
    it("avisa lo que no puede sumar", () => {
        const text = run({ accounts: [account("1", "Intereses ganados", -40, { income: true })], pendingMovements: 2, stock: true, monthsWithoutIibb: [3, 11], capitalGoods: D(10) }).view.missing.join("\n");
        for (const part of ["2 movimientos", "03, 11", "bienes de uso sin dar de alta", "existencias", "$ 40,00"]) expect(text).toContain(part);
    });
});

describe("amortizaciones", () => {
    const amount = (a: Partial<BookAsset>, year = 2025) => yearDepreciation(asset(a), year, { "2020-03": "100", "2025-12": "400" })?.amount.toFixed(2);
    it("año completo de alta, nada en el de baja ni después de la vida útil", () => {
        expect([amount({}), amount({ years: 9 }), amount({ years: 8 }), amount({ disposed: "2025-08-01" }), amount({ years: 0 }), amount({ acquired: "2026-01-02" })]).toEqual(["100.00", "111.11", "0.00", "0.00", undefined, undefined]);
    });
    it("actualiza por IPC lo comprado desde 2018 y avisa si falta el índice", () => {
        expect(amount({ acquired: "2020-03-15" })).toBe("400.00");
        expect(run({ assets: [asset({ acquired: "2021-04-01" })] }).view.missing.join()).toContain("Falta un índice");
    });
    it("los edificios van por trimestre: desde el de alta hasta el anterior al de venta", () => {
        const building = { category: "Inmuebles", cost: D(20000), years: 50, acquired: "2017-05-10" };
        expect([amount(building), amount({ ...building, disposed: "2025-08-01" }), amount(building, 2017)]).toEqual(["400.00", "200.00", "300.00"]);
    });
    it("un auto espera la decisión; con tope, lo de uno de $ 20.000; el año partido, en proporción", () => {
        const car = asset({ name: "Auto", category: "Rodados", cost: D(1_000_000), years: 5, acquired: "2017-01-01" }), assets = [{ ...car, years: 10 }];
        const waiting = run({ assets });
        expect([used(waiting), waiting.view.missing.length]).toEqual([[], 1]);
        expect(used(run({ assets }, { books: { "F:f1": { car: "CAPPED" } } }))).toEqual([[3, "AMORTIZATION", "2000.00"]]);
        expect(used(run({ assets }, { books: { "F:f1": { car: "FULL" } } }, { generalMonths: 6 }))).toEqual([[3, "AMORTIZATION", "50000.00"]]);
    });
    it("con bienes cargados no repite la amortización del balance", () => {
        const accounts = [account("1", "Amortizaciones", 70, { nature: "DEPRECIATION" })];
        expect(used(run({ accounts }))).toEqual([[3, "AMORTIZATION", "70.00"]]);
        expect(used(run({ accounts, assets: [asset()] }))).toEqual([[3, "AMORTIZATION", "100.00"]]);
    });
});

describe("papeles guardados", () => {
    it("los anteriores se leen sin el campo y se rechaza lo inválido", () => {
        const old: Partial<YearData> = { ...EMPTY_YEAR };
        delete old.books;
        expect(parseYearData(old)).toMatchObject({ ok: true, value: { books: {} } });
        const books = { "A:abc": { category: 0, amount: "0.00" }, "F:x": { car: "CAPPED" }, WAGES: {} };
        expect(parseYearData({ ...EMPTY_YEAR, books })).toMatchObject({ ok: true, value: { books: { "A:abc": { category: 0, amount: "0.00" }, "F:x": { car: "CAPPED" } } } });
        for (const bad of [{ "Z:1": {} }, { "A:1": { category: 9 } }, { "A:1": { amount: "-1" } }, { "F:1": { car: "NO" } }]) expect(parseYearData({ ...EMPTY_YEAR, books: bad }).ok).toBe(false);
    });
});
