import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { applyBooks } from "@/lib/income-tax/books";
import { parseCompanyData } from "@/lib/income-tax/company";
import { applyCompanyAuto } from "@/lib/income-tax/company-auto";
import { EMPTY_COMPANY, type CompanyData } from "@/lib/income-tax/company-types";
import { EMPTY_YEAR, parseYearData, type YearData } from "@/lib/income-tax/types";
import { autoCredits, readWithholdings, withholdingTotal, type CreditBooks, type Withholding } from "@/lib/income-tax/withholdings";

/** Datos sintéticos, con las columnas de los dos formatos que exporta ARCA. */
const EXCEL = ["CUIT Agente Ret./Perc.", "Denominación o Razón Social", "Impuesto", "Descripción Impuesto", "Régimen", "Descripción Régimen", "Fecha Ret./Perc.", "Número Certificado", "Descripción Operación", "Importe Ret./Perc.", "Número Comprobante", "Fecha Comprobante", "Descripción Comprobante", "Fecha Registración DJ Ag.Ret."];
const TEXT = ["CUIT Agente Ret./Perc.", "Denominación o Razón Social   ", "Impuesto", "Descripción Impuesto  ", "Rgimen", "Descripción Régimen  ", "Fec. Ret./Perc.", "Nro. Certificado", "Desc. Operación", "Imp. Ret./Perc.", "Nro. Comprobante", "Fec. Comprobante", "Desc. Comprobante  ", "Fec. Registración DJ Ag.Ret.", ""];
const line = (over: Record<number, unknown> = {}) => Object.assign(["30999999995", "AGENTE SINTETICO SA", "217", "SICORE-IMPTO.A LAS GANANCIAS", "78", "ENAJENACION DE BIENES", "15/03/2026", "1001", "RETENCION", "1500.5", "123", "15/03/2026", "ORDEN DE PAGO", "01/04/2026"], over) as unknown[];
const read = (...rows: unknown[][]) => readWithholdings([EXCEL, ...rows], "2026-01-01", "2026-12-31");
const row = (over: Partial<Withholding> = {}): Withholding => ({ tax: 217, regime: "78", regimeName: "X", agent: "30999999995", name: "Agente", date: "2026-03-15", certificate: "1", voucher: "1", kind: "WITHHOLDING", amount: "100.00", ...over });
const BOOKS: CreditBooks = { withholding: "0.00", perception: "0.00", national: "0.00", advance: "0.00", bankTaxUsed: "0.00", from: "2026-08-01", to: "2027-07-31" };

describe("archivo de «Mis Retenciones»", () => {
    it("lee el Excel, con importes como texto o número, y separa retenciones de percepciones", () => {
        const r = read(line(), line({ 7: "1002", 9: 99.9 }), line({ 2: 787, 7: "1003", 9: "1.250,00" }), line({ 7: "1004", 8: "PERCEPCION", 9: "300" }), line({ 7: "1005", 8: "PERCEPCION", 9: "-50.25" }));
        expect(r).toMatchObject({ otherTax: 0, outside: 0, repeated: 0, invalid: [] });
        expect([withholdingTotal(r.rows, "WITHHOLDING"), withholdingTotal(r.rows, "PERCEPTION")]).toEqual(["2850.40", "249.75"]);
        expect(r.rows[0]).toMatchObject({ tax: 217, agent: "30999999995", date: "2026-03-15", amount: "1500.50", certificate: "1001" });
    });
    it("lee «Exportar a Texto», con espacios de relleno y la columna vacía del final", () => {
        const r = readWithholdings([TEXT, line({ 0: "30999999995   ", 2: "     217", 6: "  15/03/2026", 8: "RETENCION   ", 9: "   12.345,67", 14: "" }), [""]], "2026-01-01", "2026-12-31");
        expect([r.error, r.invalid, r.rows.map((w) => w.amount)]).toEqual([undefined, [], ["12345.67"]]);
    });
    it("deja afuera IVA, otras fechas y lo ya cargado, y avisa las filas ilegibles", () => {
        const first = read(line()).rows;
        const r = readWithholdings([EXCEL, line(), line({ 2: "767" }), line({ 6: "31/12/2025" }), [], line({ 7: "7", 9: "abc" }), line({ 7: "8", 8: "OTRA" }), line({ 7: "9" }), line({ 7: "9" }), []], "2026-01-01", "2026-12-31", first);
        expect(r).toMatchObject({ otherTax: 1, outside: 1, repeated: 2, invalid: [5, 6, 7] });
        expect(r.rows.map((w) => w.certificate)).toEqual(["9"]);
    });
    it("rechaza un archivo que no es de esa consulta", () => {
        expect([readWithholdings([], "2026-01-01", "2026-12-31").error, readWithholdings([["Fecha", "Importe"], ["1", "2"]], "2026-01-01", "2026-12-31").error].map((e) => e?.slice(0, 13))).toEqual(["No es un arch", "No es un arch"]);
    });
});

describe("pagos a cuenta automáticos", () => {
    it("manda lo importado de ARCA; sin archivo, los libros; un neto negativo no se computa", () => {
        const books = { ...BOOKS, withholding: "80.00", perception: "30.00", advance: "500.00" };
        expect(autoCredits([row()], books)).toEqual({ WITHHOLDING: { amount: "100.00", source: "«Mis Retenciones»" }, PERCEPTION: { amount: "30.00", source: "la contabilidad" }, ADVANCE: { amount: "500.00", source: "la contabilidad, pagos del 01/08/2026 al 31/07/2027" } });
        expect(autoCredits([row({ kind: "PERCEPTION", amount: "-5.00" })], null)).toEqual({});
    });
    const person = (credits: CreditBooks, data: Partial<YearData> = {}, over: object = {}) => applyBooks({ ...EMPTY_YEAR, ...data }, { accounts: [], assets: [], bankTax: D(40), credits, nationalPerceptions: D(9), employees: false, pendingMovements: 0, stock: false, monthsWithoutIibb: [], capitalGoods: ZERO }, { year: 2026, indexes: {}, defaultExpense: 3, monotributo: false, generalMonths: 12, ...over });
    it("personas: entran solos, el importe del estudio manda y el impuesto al cheque usado en anticipos no se repite", () => {
        const r = person({ ...BOOKS, advance: "500.00", bankTaxUsed: "15.00" }, { withholdings: [row()] });
        expect(r.full.credits).toEqual({ BANK_TAX: "25.00", WITHHOLDING: "100.00", ADVANCE: "500.00" });
        expect(r.view.missing.join()).toContain("percepciones nacionales");
        const typed = person({ ...BOOKS, advance: "500.00" }, { withholdings: [row()], credits: { WITHHOLDING: "0.00", ADVANCE: "7.00", PERCEPTION: "9.00" } });
        expect(typed.full.credits).toMatchObject({ WITHHOLDING: "0.00", ADVANCE: "7.00" });
        expect(typed.view.missing.join()).not.toContain("percepciones nacionales");
    });
    it("monotributista que declara: cuentan sus retenciones importadas, no sus libros", () => {
        expect(person({ ...BOOKS, advance: "500.00" }, { withholdings: [row({ tax: 787 })] }, { monotributo: true }).full.credits).toEqual({ WITHHOLDING: "100.00" });
    });
    const company = (credits: CreditBooks, data: Partial<CompanyData> = {}, simple = false) => applyCompanyAuto({ ...EMPTY_COMPANY, ...data }, { movements: [], assets: [], capExcess: "0.00", bankTax: { expense: "0.00", asset: "40.00" }, credits, representation: "0.00", wages: "0.00", simple, withoutDepreciation: false });
    it("sociedades: los anticipos cargados uno por uno reemplazan a los de los libros", () => {
        const books = { ...BOOKS, advance: "500.00", bankTaxUsed: "15.00", national: "3.00" };
        const r = company(books, { withholdings: [row()] });
        expect([r.full.credits, r.view.missing.length, r.full.adjustments]).toEqual([{ BANK_TAX: "25.00", WITHHOLDING: "100.00", ADVANCE: "500.00" }, 1, []]);
        expect(company(books, { advances: { base: "", paid: { 1: { PAID: "200.00" } } } }).full.credits).toEqual({ BANK_TAX: "40.00" });
    });
    it("una sociedad simple no tiene anticipos", () => {
        expect(company({ ...BOOKS, advance: "500.00", withholding: "8.00" }, {}, true).full.credits).toEqual({ BANK_TAX: "40.00", WITHHOLDING: "8.00" });
    });
    it("los papeles viejos se leen y los datos inválidos se rechazan", () => {
        for (const parse of [parseYearData, parseCompanyData]) {
            const base = (parse === parseYearData ? EMPTY_YEAR : EMPTY_COMPANY) as unknown as Record<string, unknown>, old = Object.fromEntries(Object.entries(base).filter(([k]) => k !== "withholdings"));
            expect(parse(old)).toMatchObject({ ok: true, value: { withholdings: [] } });
            expect(parse({ ...base, withholdings: [{ ...row(), extra: 1 }] })).toMatchObject({ ok: true, value: { withholdings: [row()] } });
            for (const w of [{}, null, row({ tax: 767 }), row({ amount: "x" }), row({ agent: "1" }), row({ date: "2026-13-01" }), row({ kind: "OTRO" as never }), { ...row(), name: 5 }]) expect(parse({ ...base, withholdings: [w] }).ok).toBe(false);
        }
    });
});
