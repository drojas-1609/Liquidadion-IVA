import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { computeCashFlow, serializeCashFlow, type EfeAccount, type EfeEntry, type EfeInput } from "@/lib/eecc/cash-flow";

/**
 * Etapa E4c — estado de flujo de efectivo (método directo).
 * Datos sintéticos.
 */
const acc = (id: string, espGroup: EfeAccount["espGroup"], cashFlow: EfeAccount["cashFlow"], extra: Partial<EfeAccount> = {}): EfeAccount =>
    ({ id, code: id, name: id, espGroup, erGroup: null, expenseNature: null, cashFlow, relatedParty: false, ...extra });
const ACC: EfeAccount[] = [
    acc("caja", "CASH_BANKS", "CASH"),
    acc("banco", "CASH_BANKS", "CASH"),
    acc("cli", "TRADE_RECEIVABLES", "OPERATING"),
    acc("bu", "FIXED_ASSETS", "INVESTING"),
    acc("prest", "LOANS", "FINANCING"),
    acc("socio", "OTHER_PAYABLES", "FINANCING", { relatedParty: true }),
    acc("cap", "EQ_CAPITAL", "FINANCING"),
    acc("rna", "EQ_RETAINED", null),
    acc("interes", "RESULT", "OPERATING", { erGroup: "FINANCING", expenseNature: "INTEREST" }),
];
// Índices: cierre anterior (1994-12) 100, enero 100, febrero 110, cierre (1995-03) 120.
const INDICES = new Map([["1994-12", D(100)], ["1995-01", D(100)], ["1995-02", D(110)], ["1995-03", D(120)]]);
const line = (accountId: string, amount: number) => ({ accountId, amount: D(amount) });
const ENTRIES: EfeEntry[] = [
    { id: "cobro", number: 1, date: "1995-01-10", description: "Cobro a cliente", lines: [line("caja", 500), line("cli", -500)] },
    { id: "transf", number: 2, date: "1995-01-20", description: "Depósito", lines: [line("banco", 500), line("caja", -500)] },
    { id: "bu", number: 3, date: "1995-02-05", description: "Compra de rodado", lines: [line("bu", 330), line("banco", -330)] },
    { id: "cuota", number: 4, date: "1995-02-15", description: "Cuota de préstamo", lines: [line("prest", 110), line("interes", 11), line("banco", -121)] },
    { id: "aporte", number: 5, date: "1995-03-01", description: "Aporte de capital", lines: [line("caja", 100), line("cap", -100)] },
    { id: "divid", number: 6, date: "1995-03-10", description: "Pago de dividendos", lines: [line("rna", 50), line("caja", -50)] },
];

function base(extra: Partial<EfeInput> = {}): EfeInput {
    return {
        fiscalYear: { startDate: "1995-01-01", endDate: "1995-03-31" },
        accounts: ACC,
        openingCash: new Map([["caja", D(100)]]),
        // Efectivo al cierre: caja 150 + banco 49 = 199 (monetario: no se ajusta).
        closingCash: new Map([["caja", D(150)], ["banco", D(49)]]),
        indices: INDICES,
        entries: ENTRIES,
        choices: new Map([["divid", "FIN_DIVIDENDS"]]),
        synthetic: false,
        espCash: D(199),
        prior: null,
        ...extra,
    };
}
const amount = (r: ReturnType<typeof computeCashFlow>, key: string) => {
    for (const s of r.sections) {
        if (s.total.key === key) return s.total.current.toFixed(2);
        const x = s.rows.find((y) => y.key === key);
        if (x) return x.current.toFixed(2);
    }
    return undefined;
};

describe("EFE — método directo y moneda de cierre", () => {
    it("clasifica cada flujo por sus contrapartidas y lo reexpresa con el índice de su mes", () => {
        const r = computeCashFlow(base());
        expect(r.issues).toEqual([]);
        expect(r.opening.current.toFixed(2)).toBe("120.00"); // 100 × 120/100
        expect(r.closing.current.toFixed(2)).toBe("199.00");
        expect(r.change.current.toFixed(2)).toBe("79.00");
        expect(amount(r, "OP_CUSTOMERS")).toBe("600.00"); // 500 × 1,2
        expect(amount(r, "INV_FIXED_ASSETS_OUT")).toBe("-360.00"); // 330 × 120/110
        // Asiento mixto: la cuota se reparte entre financiación (capital) y operativas (intereses).
        expect(amount(r, "FIN_LOANS_OUT")).toBe("-120.00");
        expect(amount(r, "OP_INTEREST")).toBe("-12.00");
        expect(amount(r, "FIN_CONTRIBUTIONS")).toBe("100.00");
        expect(amount(r, "FIN_DIVIDENDS")).toBe("-50.00");
        // RECPAM del efectivo (¶661): cierra la variación dentro de operativas.
        expect(amount(r, "OP_CASH_RESULTS")).toBe("-79.00");
        expect(amount(r, "TOTAL_OPERATING")).toBe("509.00");
        expect(amount(r, "TOTAL_INVESTING")).toBe("-360.00");
        expect(amount(r, "TOTAL_FINANCING")).toBe("-70.00");
        expect(r.controls.every((c) => c.ok)).toBe(true);
        expect(r.blocked).toBe(false);
    });

    it("las transferencias entre cuentas de efectivo no son flujos", () => {
        const r = computeCashFlow(base());
        expect(r.classified.map((c) => c.entryId)).toEqual(["divid"]);
        expect(r.sections.flatMap((s) => s.rows).some((x) => x.current.isZero() && x.key !== "OP_CASH_RESULTS")).toBe(false);
    });

    it("lo que no se deduce de las cuentas bloquea hasta que el contador lo clasifica (P1)", () => {
        const r = computeCashFlow(base({ choices: new Map() }));
        expect(r.blocked).toBe(true);
        expect(r.issues.map((i) => i.code)).toEqual(["EFE_PENDING"]);
        expect(r.classified).toEqual([expect.objectContaining({ entryId: "divid", choice: null })]);
        expect(r.classified[0].amount.toFixed(2)).toBe("-50.00");
    });

    it("presentación sintética: las operativas en un solo renglón", () => {
        const r = computeCashFlow(base({ synthetic: true }));
        const op = r.sections.find((s) => s.activity === "OPERATING")!;
        expect(op.rows).toEqual([]);
        expect(op.total.current.toFixed(2)).toBe("509.00");
        expect(r.sections.find((s) => s.activity === "INVESTING")!.rows.length).toBe(1);
    });

    it("préstamos de socios: van a financiación en su propio renglón", () => {
        const loan: EfeEntry = { id: "ps", number: 7, date: "1995-03-20", description: "Préstamo del socio", lines: [line("caja", 40), line("socio", -40)] };
        const r = computeCashFlow(base({ entries: [...ENTRIES, loan], closingCash: new Map([["caja", D(190)], ["banco", D(49)]]), espCash: D(239) }));
        expect(amount(r, "FIN_PARTNERS_IN")).toBe("40.00");
        expect(r.controls.every((c) => c.ok)).toBe(true);
    });

    it("el impuesto a las ganancias pagado va en su propio renglón (RT 54 ¶662)", () => {
        const accounts = [...ACC, acc("igpagar", "TAX_PAYABLES", "OPERATING", { name: "Impuesto a las ganancias a pagar" }), acc("iva", "TAX_PAYABLES", "OPERATING", { name: "IVA a pagar" })];
        const pay: EfeEntry = { id: "ig", number: 8, date: "1995-03-25", description: "Pago de impuestos", lines: [line("igpagar", 30), line("iva", 20), line("caja", -50)] };
        const r = computeCashFlow(base({ accounts, entries: [...ENTRIES, pay], closingCash: new Map([["caja", D(100)], ["banco", D(49)]]), espCash: D(149) }));
        expect(amount(r, "OP_INCOME_TAX")).toBe("-30.00");
        expect(amount(r, "OP_TAXES")).toBe("-20.00");
    });

    it("sin índice de un mes con movimientos: información faltante", () => {
        const idx = new Map(INDICES);
        idx.delete("1995-02");
        const r = computeCashFlow(base({ indices: idx }));
        expect(r.blocked).toBe(true);
        expect(r.issues.find((i) => i.code === "INDEX_MISSING")?.message).toContain("1995-02");
    });

    it("X10: el efectivo al cierre debe coincidir con caja y bancos del ESP", () => {
        const r = computeCashFlow(base({ espCash: D(200) }));
        expect(r.blocked).toBe(true);
        expect(r.controls.find((c) => !c.ok)?.difference.toFixed(2)).toBe("-1.00");
    });

    it("X10: el efectivo al inicio debe coincidir con el cierre del ejercicio anterior (un centavo de tolerancia)", () => {
        expect(computeCashFlow(base({ prior: { breakdown: false, rows: { CLOSING: D("120.01") } } })).blocked).toBe(false);
        const r = computeCashFlow(base({ prior: { breakdown: false, rows: { CLOSING: D(125) } } }));
        expect(r.blocked).toBe(true);
        expect(r.closing.prior?.toFixed(2)).toBe("125.00");
    });

    it("primer ejercicio: efectivo al inicio cero", () => {
        const r = computeCashFlow(base({ openingCash: new Map(), closingCash: new Map([["caja", D(99)], ["banco", D(49)]]), espCash: D(148) }));
        expect(r.opening.current.toFixed(2)).toBe("0.00");
        expect(r.controls.every((c) => c.ok)).toBe(true);
    });

    it("se serializa con importes en texto", () => {
        const p = serializeCashFlow(computeCashFlow(base()));
        expect(p.closing.current).toBe("199.00");
        expect(p.choices.map((c) => c.key)).toContain("FIN_DIVIDENDS");
        expect(p.sections.map((s) => s.activity)).toEqual(["OPERATING", "INVESTING", "FINANCING"]);
    });
});
