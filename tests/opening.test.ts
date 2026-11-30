import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { buildOpeningEntry, parseAmount, parseOpeningSheet, validateOpening } from "@/lib/accounting/opening";

const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const plan = [
    { id: "caja", code: "1.01.01.01", name: "Caja", imputable: true, active: true, role: "CASH" },
    { id: "prov", code: "2.01.01.01", name: "Proveedores", imputable: true, active: true, role: "SUPPLIERS" },
    { id: "cap", code: "3.01.01.01", name: "Capital social", imputable: true, active: true, role: null },
    { id: "vtas", code: "4.01.01.01", name: "Ventas", imputable: true, active: true, role: null },
    { id: "rubro", code: "1.01", name: "Caja y bancos", imputable: false, active: true, role: null },
];

describe("parseAmount", () => {
    it("formatos de planillas argentinas y en inglés", () => {
        expect(["1.234,56", "1234,56", "1,234.56", "1234.5", "-100", "(100,00)", "100-", "", "$ 10", 12.345].map((v) => parseAmount(v)?.toFixed(2))).toEqual(["1234.56", "1234.56", "1234.56", "1234.50", "-100.00", "-100.00", "-100.00", "0.00", "10.00", "12.35"]);
        expect(parseAmount("abc")).toBeNull();
    });
});

describe("parseOpeningSheet", () => {
    it("Debe/Haber con detalle por CUIT", () => {
        const r = parseOpeningSheet([
            ["Balance de sumas y saldos al 06/05/2026"],
            ["Código", "Cuenta", "Debe", "Haber", "CUIT", "Razón social"],
            ["1.01.01.01", "Caja", "100.000,00", "", "", ""],
            ["2.01.01.01", "Proveedores", "", "60.000,00", "30-71111111-1", "PROVEEDOR SINTETICO"],
            ["2.01.01.01", "Proveedores", "", "10.000,00", "", ""],
            ["3.01.01.01", "Capital", 0, 30000, "", ""],
            ["", "Totales", "100.000,00", "100.000,00"],
        ]);
        expect(r.issues).toEqual([]);
        expect(r.lines.map((l) => [l.accountCode, l.debit.toFixed(2), l.credit.toFixed(2), l.cuit, l.name])).toEqual([
            ["1.01.01.01", "100000.00", "0.00", null, null],
            ["2.01.01.01", "0.00", "60000.00", "30711111111", "PROVEEDOR SINTETICO"],
            ["2.01.01.01", "0.00", "10000.00", null, null],
            ["3.01.01.01", "0.00", "30000.00", null, null],
        ]);
    });
    it("columna única «Saldo» (acreedor en negativo) y errores por fila", () => {
        const r = parseOpeningSheet([["Codigo", "Saldo"], ["1.01.01.01", "500"], ["3.01.01.01", "-500"], ["X1", "1"], ["2.01.01.01", "abc"]]);
        expect(r.lines.map((l) => [l.accountCode, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([["1.01.01.01", "500.00", "0.00"], ["3.01.01.01", "0.00", "500.00"]]);
        expect(r.issues.map((i) => i.row)).toEqual([4, 5]);
    });
    it("sin encabezado: lo informa", () => {
        expect(parseOpeningSheet([["a", "b"]]).issues[0].message).toContain("encabezado");
    });
});

describe("validateOpening", () => {
    it("el detalle por ficha sólo en Deudores y Proveedores", () => {
        const r = validateOpening([{ accountCode: "1.01.01.01", debit: D("1"), credit: Z, cuit: "30711111111", name: null }, { accountCode: "3.01.01.01", debit: Z, credit: D("1"), cuit: null, name: null }], plan);
        expect(r.map((i) => i.message)).toEqual([expect.stringContaining("no admite detalle por ficha")]);
    });
    it("cuentas patrimoniales imputables del plan y Debe = Haber", () => {
        const ok = [{ accountCode: "1.01.01.01", debit: D("100"), credit: Z, cuit: null, name: null }, { accountCode: "3.01.01.01", debit: Z, credit: D("100"), cuit: null, name: null }];
        expect(validateOpening(ok, plan)).toEqual([]);
        const bad = validateOpening([
            { accountCode: "4.01.01.01", debit: D("10"), credit: Z, cuit: null, name: null },
            { accountCode: "1.01", debit: D("5"), credit: Z, cuit: null, name: null },
            { accountCode: "9.99", debit: Z, credit: D("1"), cuit: null, name: null },
        ], plan).map((i) => i.message);
        expect(bad).toEqual([
            expect.stringContaining("es de resultados"),
            expect.stringContaining("no es imputable"),
            expect.stringContaining("no existe"),
            expect.stringContaining("no es igual al Haber"),
        ]);
    });
});

describe("buildOpeningEntry", () => {
    it("una línea por cuenta y ficha, fechada al inicio; cuadra", () => {
        const e = buildOpeningEntry({ startDate: "2026-05-07", ledger: "ADJUSTED", fiscalYearName: "Ejercicio 2026", lines: [
            { accountId: "caja", counterpartyId: null, debit: D("100"), credit: Z, memo: "Caja" },
            { accountId: "prov", counterpartyId: "cp1", debit: Z, credit: D("60"), memo: "Proveedores · X" },
            { accountId: "prov", counterpartyId: null, debit: Z, credit: D("10"), memo: "Proveedores" },
            { accountId: "cap", counterpartyId: null, debit: Z, credit: D("30"), memo: "Capital" },
        ] });
        expect([e.kind, e.date, e.description]).toEqual(["OPENING", "2026-05-07", "Apertura ajustada por inflación · Ejercicio 2026"]);
        expect(e.lines.map((l) => [l.accountId, l.counterpartyId, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([["caja", null, "100.00", "0.00"], ["prov", "cp1", "0.00", "60.00"], ["prov", null, "0.00", "10.00"], ["cap", null, "0.00", "30.00"]]);
    });
});
