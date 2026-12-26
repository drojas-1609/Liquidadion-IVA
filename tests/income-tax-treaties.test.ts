import { describe, expect, it } from "vitest";
import { computeCompany, parseCompanyData, type CompanyInput } from "@/lib/income-tax/company";
import { EMPTY_COMPANY, type ForeignIncome } from "@/lib/income-tax/company-types";
import { summarize } from "@/lib/income-tax/summary";
import { computeTax } from "@/lib/income-tax/tax";
import { applyTreaties, COUNTRY_NAMES, treatyHint } from "@/lib/income-tax/treaties";
import { EMPTY_YEAR, parseYearData, type IncomeKind, type YearData } from "@/lib/income-tax/types";

/** Datos sintéticos. */
const rent = (kind: IncomeKind, amount: string, country?: string, expenses = "0.00") => ({ kind, amount, expenses, note: "", ...(country && { country }) });
const run = (incomes: YearData["incomes"]) => { const data = applyTreaties({ ...EMPTY_YEAR, incomes }), summary = summarize([], [], data, 12); return { summary, tax: computeTax(summary, data, 2025, {})! }; };
const LOCAL = rent("RENT", "20000000.00");

describe("convenios de doble imposición", () => {
    it("personas: lo de Bolivia no se grava, en ninguna clase, y queda como exento", () => {
        const r = run([LOCAL, rent("FOREIGN", "5000000.00", "BO"), rent("FOREIGN_SALES", "3000000.00", "BO"), rent("FOREIGN_PROPERTY", "2000000.00", "BO", "2500000.00")]);
        expect(r.tax).toMatchObject({ tax: run([LOCAL]).tax.tax, foreignPropertyLoss: "0.00" });
        expect(r.summary.exempt).toBe("10000000.00");
    });
    it("personas: los demás países y los papeles sin país no cambian", () => {
        const base = run([LOCAL, rent("FOREIGN", "5000000.00")]).tax.tax;
        for (const [code] of COUNTRY_NAMES) if (code !== "BO") expect(run([LOCAL, rent("FOREIGN", "5000000.00", code)]).tax.tax, code).toBe(base);
    });
    const input: CompanyInput = { startDate: "2026-01-01", endDate: "2026-12-31", simple: false, adjusted: { preTax: "1000000.00", tax: "0.00" }, historic: { preTax: "1000000.00" }, opening: [], indexes: {}, partners: [], bankTax: { expense: "0.00", asset: "0.00" } };
    const item = (o: Partial<ForeignIncome> = {}): ForeignIncome => ({ note: "Dividendos", income: "400000.00", expenses: "0.00", tax: "50000.00", booked: "350000.00", securities: false, ...o });
    const company = (items: ForeignIncome[], over: Partial<CompanyInput> = {}) => computeCompany({ ...input, ...over }, { ...EMPTY_COMPANY, foreign: { ...EMPTY_COMPANY.foreign, items } });
    it("sociedades: sale del balance, no se grava y su impuesto no es crédito", () => {
        const r = company([item({ country: "BO" })]);
        expect(r).toMatchObject({ result: "650000.00", tax: "162500.00", balance: "162500.00" });
        expect(r.notes.join()).toContain("sólo paga en el otro país: $ 400.000,00");
        expect(company([item({ country: "BR" })])).toMatchObject({ tax: "262500.00", balance: "212500.00" });
    });
    it("sociedad simple: a los socios no les llega ni la renta ni el impuesto", () => {
        const r = company([item({ country: "BO" }), item({ country: "ES", booked: "0.00" })], { simple: true, partners: [{ cuit: "20-11111111-2", name: "Uno", percent: "100" }] });
        expect(r.shares).toMatchObject([{ amount: "650000.00", foreign: "400000.00", foreignTax: "50000.00" }]);
    });
    it("valida el país y sólo lo guarda en rentas del exterior", () => {
        const parse = (r: object) => parseYearData({ ...EMPTY_YEAR, incomes: [r] });
        expect(parse(rent("FOREIGN", "1.00", "BR"))).toMatchObject({ ok: true, value: { incomes: [{ country: "BR" }] } });
        expect(parse(rent("RENT", "1.00", "BR"))).toEqual({ ok: true, value: { ...EMPTY_YEAR, incomes: [rent("RENT", "1.00")] } });
        for (const country of ["ZZ", "toString", 1, null]) {
            expect(parse({ ...rent("FOREIGN", "1.00"), country }).ok).toBe(false);
            expect(parseCompanyData({ ...EMPTY_COMPANY, foreign: { ...EMPTY_COMPANY.foreign, items: [{ ...item(), country }] } }).ok).toBe(false);
        }
    });
    it("cada país explica qué pasa", () => {
        for (const [code] of COUNTRY_NAMES) expect(treatyHint(code).length).toBeGreaterThan(40);
        expect([treatyHint("ES"), treatyHint("US"), treatyHint("SE"), treatyHint("CN")]).toEqual([expect.stringContaining("intereses, 12 %"), expect.stringContaining("Sin convenio"), expect.stringContaining("a mano"), expect.stringContaining("revisá el texto")]);
    });
});
