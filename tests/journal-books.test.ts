import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { allocate, buildPurchasesBookEntry, buildSalesBookEntry, BookConsistencyError, bookSourceKey, type PurchaseRow, type SaleRow } from "@/lib/accounting/journal-books";

const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const acc = { vatCredit: "vatc", vatDebit: "vatd", vatPerceptions: "vperc", iibbPerceptions: "iperc", nationalPerceptions: "nperc", internalTaxes: "itax", salesTaxed: "stax", salesExempt: "sexe", suspense: "susp" };
const cp = (id: string | null) => ({ id, label: id ?? "Sin ficha", contraAccountId: "suppliers" });
const p = (over: Partial<PurchaseRow>): PurchaseRow => ({ sign: 1, counterparty: cp("cp1"), expenseAccountId: "exp", taxedNet: Z, netWithoutVat: Z, nonTaxed: Z, exempt: Z, totalVat: Z, directComputable: Z, globalVat: Z, vatPerception: Z, nationalPerception: Z, iibbPerception: Z, municipalPerception: Z, internalTaxes: Z, otherTaxes: Z, total: Z, ...over });
const rows = (e: ReturnType<typeof buildPurchasesBookEntry>) => e!.lines.map((l) => [l.accountId, l.counterpartyId ?? null, l.debit.toFixed(2), l.credit.toFixed(2)]);

describe("buildPurchasesBookEntry", () => {
    it("un comprobante por $0,00 no agrega renglones", () => {
        const base = { year: 2026, month: 10, accounts: acc, describe: (x: string) => x, targetVatCredit: D("21") };
        const one = p({ taxedNet: D("100"), totalVat: D("21"), directComputable: D("21"), total: D("121") });
        expect(rows(buildPurchasesBookEntry({ ...base, rows: [one, p({ counterparty: cp("cp2"), expenseAccountId: "otra" })] }))).toEqual(rows(buildPurchasesBookEntry({ ...base, rows: [one] })));
    });
    it("factura A con IVA computable y percepción; nota de crédito resta; contrapartida por ficha", () => {
        const e = buildPurchasesBookEntry({
            year: 2026, month: 10, accounts: acc, describe: (a) => a, targetVatCredit: D("189.00"),
            rows: [
                p({ taxedNet: D("1000"), totalVat: D("210"), directComputable: D("210"), vatPerception: D("30"), total: D("1240") }),
                p({ sign: -1, taxedNet: D("100"), totalVat: D("21"), directComputable: D("21"), total: D("121") }),
                p({ counterparty: cp(null), exempt: D("50"), total: D("50") }),
            ],
        });
        expect(e!.kind).toBe("PURCHASES_BOOK");
        expect(rows(e)).toEqual([
            ["exp", null, "950.00", "0.00"],
            ["vatc", null, "189.00", "0.00"],
            ["vperc", null, "30.00", "0.00"],
            ["suppliers", null, "0.00", "50.00"],
            ["suppliers", "cp1", "0.00", "1119.00"],
        ]);
    });

    it("IVA no computable directo va al gasto", () => {
        const e = buildPurchasesBookEntry({ year: 2026, month: 10, accounts: acc, describe: (a) => a, targetVatCredit: D("0"), rows: [p({ taxedNet: D("100"), totalVat: D("21"), total: D("121") })] });
        expect(rows(e)).toEqual([["exp", null, "121.00", "0.00"], ["suppliers", "cp1", "0.00", "121.00"]]);
    });

    it("prorrateo global: el crédito queda igual al de la liquidación y el resto va al gasto", () => {
        // IVA global 210 + 105; liquidación con coeficiente 0,6 → 189,00.
        const e = buildPurchasesBookEntry({
            year: 2026, month: 10, accounts: acc, describe: (a) => a, targetVatCredit: D("189.00"),
            rows: [
                p({ expenseAccountId: "e1", taxedNet: D("1000"), totalVat: D("210"), globalVat: D("210"), total: D("1210") }),
                p({ expenseAccountId: "e2", taxedNet: D("500"), totalVat: D("105"), globalVat: D("105"), total: D("605"), counterparty: cp("cp2") }),
            ],
        });
        const vat = e!.lines.filter((l) => l.accountId === "vatc").reduce((s, l) => s.plus(l.debit).minus(l.credit), Z);
        expect(vat.toFixed(2)).toBe("189.00");
        const exp = (id: string) => e!.lines.filter((l) => l.accountId === id).reduce((s, l) => s.plus(l.debit).minus(l.credit), Z).toFixed(2);
        expect([exp("e1"), exp("e2")]).toEqual(["1084.00", "542.00"]); // 126 = 84 + 42 de IVA no computable
    });

    it("sin IVA sujeto a prorrateo, una diferencia con la liquidación es un error", () => {
        expect(() => buildPurchasesBookEntry({ year: 2026, month: 10, accounts: acc, describe: (a) => a, targetVatCredit: D("1"), rows: [p({ taxedNet: D("10"), total: D("10") })] })).toThrow(BookConsistencyError);
    });
});

describe("buildPurchasesBookEntry — prorrateo sólo en notas de crédito", () => {
    it("reparte el ajuste aunque el IVA global esté sólo en notas de crédito", () => {
        // NC con IVA global 100; liquidación con coeficiente 0,6 → −60,00 (la NC resta 100 en el asiento).
        const e = buildPurchasesBookEntry({ year: 2026, month: 10, accounts: acc, describe: (a) => a, targetVatCredit: D("-60.00"), rows: [p({ sign: -1, taxedNet: D("1000"), totalVat: D("100"), globalVat: D("100"), total: D("1100") })] });
        const vat = e!.lines.filter((l) => l.accountId === "vatc").reduce((t, l) => t.plus(l.debit).minus(l.credit), Z);
        expect(vat.toFixed(2)).toBe("-60.00");
    });
});

describe("buildSalesBookEntry", () => {
    const s = (over: Partial<SaleRow>): SaleRow => ({ sign: 1, counterparty: { id: "c1", label: "Cliente", contraAccountId: "customers" }, taxedNet: Z, netWithoutVat: Z, nonTaxed: Z, exempt: Z, totalVat: Z, collectedTaxes: Z, turivaCredit: Z, total: Z, ...over });
    it("deudores por ficha, ventas gravadas y exentas, IVA débito igual a la liquidación", () => {
        const e = buildSalesBookEntry({ year: 2026, month: 10, accounts: acc, targetVatDebit: D("210"), targetTurivaCredit: Z, rows: [s({ taxedNet: D("1000"), totalVat: D("210"), total: D("1210") }), s({ exempt: D("300"), total: D("300"), counterparty: { id: null, label: "Consumidor final", contraAccountId: "customers" } })] });
        expect(rows(e)).toEqual([
            ["customers", "c1", "1210.00", "0.00"],
            ["customers", null, "300.00", "0.00"],
            ["sexe", null, "0.00", "300.00"],
            ["stax", null, "0.00", "1000.00"],
            ["vatd", null, "0.00", "210.00"],
        ]);
    });
    it("percepciones cobradas a «Retenciones y percepciones a depositar» si existe; si no, a pendientes", () => {
        const row = s({ taxedNet: D("100"), totalVat: D("21"), collectedTaxes: D("3"), total: D("124") });
        const withAcc = buildSalesBookEntry({ year: 2026, month: 10, accounts: { ...acc, collectedTaxes: "retdep" }, targetVatDebit: D("21"), targetTurivaCredit: Z, rows: [row] });
        expect(withAcc!.lines.find((l) => l.accountId === "retdep")?.credit.toFixed(2)).toBe("3.00");
        const without = buildSalesBookEntry({ year: 2026, month: 10, accounts: acc, targetVatDebit: D("21"), targetTurivaCredit: Z, rows: [row] });
        expect(without!.lines.find((l) => l.accountId === "susp")?.credit.toFixed(2)).toBe("3.00");
    });
    it("TurIVA: el IVA del comprobante T es crédito fiscal y no lo paga el cliente; debe coincidir con la liquidación", () => {
        const row = s({ taxedNet: D("1000"), totalVat: D("210"), turivaCredit: D("210"), total: D("1210") });
        const e = buildSalesBookEntry({ year: 2026, month: 10, accounts: acc, targetVatDebit: D("210"), targetTurivaCredit: D("210"), rows: [row] });
        expect(rows(e)).toEqual([
            ["customers", "c1", "1000.00", "0.00"],
            ["stax", null, "0.00", "1000.00"],
            ["vatc", null, "210.00", "0.00"],
            ["vatd", null, "0.00", "210.00"],
        ]);
        expect(() => buildSalesBookEntry({ year: 2026, month: 10, accounts: acc, targetVatDebit: D("210"), targetTurivaCredit: Z, rows: [row] })).toThrow(BookConsistencyError);
    });
    it("si el IVA débito no coincide con la liquidación, no se arma", () => {
        expect(() => buildSalesBookEntry({ year: 2026, month: 10, accounts: acc, targetVatDebit: D("1"), targetTurivaCredit: Z, rows: [s({ taxedNet: D("10"), totalVat: D("2.10"), total: D("12.10") })] })).toThrow(BookConsistencyError);
    });
});

describe("allocate / bookSourceKey", () => {
    it("reparte con resto mayor sin perder centavos", () => {
        const r = allocate(D("10.00"), new Map([["a", D("1")], ["b", D("1")], ["c", D("1")]]));
        expect([...r.values()].reduce((s, v) => s.plus(v), Z).toFixed(2)).toBe("10.00");
        expect(bookSourceKey("SALES_BOOK", "p1")).toBe("BOOK:SALES:p1");
    });
});
