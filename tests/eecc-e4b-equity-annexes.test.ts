import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { computeEquityStatement, serializeEquityStatement, type EepnAccount, type EepnEntry, type EepnInput } from "@/lib/eecc/equity-statement";
import { computeAnnexes, type AnnexAccount, type AnnexInput } from "@/lib/eecc/annexes";

/**
 * Etapa E4b — estado de evolución del patrimonio neto y anexos I a IV y VI.
 * Datos sintéticos.
 */
const ACC: EepnAccount[] = [
    { id: "caja", code: "1.1", name: "Caja", espGroup: "CASH_BANKS" },
    { id: "deuda", code: "2.1", name: "Dividendos a pagar", espGroup: "OTHER_PAYABLES" },
    { id: "cap", code: "3.1", name: "Capital", espGroup: "EQ_CAPITAL" },
    { id: "capadj", code: "3.2", name: "Ajuste de capital", espGroup: "EQ_CAPITAL_ADJ" },
    { id: "rl", code: "3.3", name: "Reserva legal", espGroup: "EQ_LEGAL_RESERVE" },
    { id: "rna", code: "3.4", name: "Resultados no asignados", espGroup: "EQ_RETAINED" },
    { id: "ventas", code: "4.1", name: "Ventas", espGroup: "RESULT" },
];
// Índices: cierre anterior (1994-12) 100, febrero 110, cierre (1995-03) 120.
const INDICES = new Map([["1994-12", D(100)], ["1995-01", D(100)], ["1995-02", D(110)], ["1995-03", D(120)]]);
const line = (accountId: string, amount: number) => ({ accountId, amount: D(amount) });
const SUBSCRIPTION: EepnEntry = { id: "e1", number: 10, date: "1995-02-10", description: "Suscripción", lines: [line("caja", 100), line("cap", -100)] };

function base(extra: Partial<EepnInput> = {}): EepnInput {
    return {
        fiscalYear: { startDate: "1995-01-01", endDate: "1995-03-31" },
        accounts: ACC,
        openingAdjusted: new Map([["cap", D(-1000)], ["rna", D(-200)]]),
        // Libro ajustado al cierre: capital nominal 1.100; ajuste 200 + 9,09; RNA 200 × 1,2 = 240.
        closing: new Map([["cap", D(-1100)], ["capadj", D(-209.09)], ["rna", D(-240)]]),
        result: D(50),
        indices: INDICES,
        entries: [SUBSCRIPTION],
        choices: new Map(),
        axiPosted: true,
        prior: null,
        ...extra,
    };
}
const row = (r: ReturnType<typeof computeEquityStatement>, key: string) => r.rows.find((x) => x.key === key);

describe("EEPN", () => {
    it("saldos al inicio por diferencia, suscripción nominal con su ajuste y resultado del ejercicio", () => {
        const r = computeEquityStatement(base());
        expect(r.issues).toEqual([]);
        expect(r.blocked).toBe(false);
        expect(row(r, "OPENING")!.cells.CAPITAL.toFixed(2)).toBe("1000.00");
        expect(row(r, "OPENING")!.cells.CAPITAL_ADJ.toFixed(2)).toBe("200.00");
        expect(row(r, "OPENING")!.cells.RETAINED.toFixed(2)).toBe("240.00");
        expect(row(r, "SUBSCRIPTION")!.cells.CAPITAL.toFixed(2)).toBe("100.00");
        expect(row(r, "SUBSCRIPTION")!.cells.CAPITAL_ADJ.toFixed(2)).toBe("9.09");
        expect(row(r, "RESULT")!.total.toFixed(2)).toBe("50.00");
        expect(row(r, "CLOSING")!.total.toFixed(2)).toBe("1599.09");
        expect(row(r, "CLOSING")!.contributions.toFixed(2)).toBe("1309.09");
        expect(serializeEquityStatement(r).rows.map((x) => x.key)).toEqual(["OPENING", "SUBSCRIPTION", "RESULT", "CLOSING"]);
    });

    it("la apertura que no concilia con el libro ajustado bloquea", () => {
        const r = computeEquityStatement(base({ closing: new Map([["cap", D(-1100)], ["capadj", D(-209.09)], ["rna", D(-250)]]) }));
        expect(r.issues.map((i) => i.code)).toContain("EEPN_UNRECONCILED");
        expect(r.blocked).toBe(true);
    });

    it("dividendos en efectivo: bloquea hasta que el contador los clasifica", () => {
        const div: EepnEntry = { id: "e2", number: 11, date: "1995-02-20", description: "Distribución", lines: [line("rna", 30), line("deuda", -30)] };
        const closing = new Map([["cap", D(-1100)], ["capadj", D(-209.09)], ["rna", D(-240).add(D(30).mul(D(120).div(110))).toDecimalPlaces(2)]]);
        const pending = computeEquityStatement(base({ entries: [SUBSCRIPTION, div], closing }));
        expect(pending.issues.map((i) => i.code)).toEqual(["EEPN_PENDING"]);
        expect(pending.classified).toHaveLength(1);
        const ok = computeEquityStatement(base({ entries: [SUBSCRIPTION, div], closing, choices: new Map([["e2", "DIVIDENDS_CASH"]]) }));
        expect(ok.blocked).toBe(false);
        expect(row(ok, "DIVIDENDS_CASH")!.cells.RETAINED.toFixed(2)).toBe("-32.73");
        expect(row(ok, "OPENING")!.cells.RETAINED.toFixed(2)).toBe("240.00");
    });

    it("reserva legal: asiento sólo del patrimonio, reexpresado desde el cierre anterior", () => {
        const res: EepnEntry = { id: "e3", number: 12, date: "1995-02-28", description: "Asamblea", lines: [line("rna", 10), line("rl", -10)] };
        const closing = new Map([["cap", D(-1100)], ["capadj", D(-209.09)], ["rl", D(-12)], ["rna", D(-228)]]);
        const r = computeEquityStatement(base({ entries: [SUBSCRIPTION, res], closing }));
        expect(r.blocked).toBe(false);
        expect(row(r, "LEGAL_RESERVE")!.cells.LEGAL_RESERVE.toFixed(2)).toBe("12.00");
        expect(row(r, "LEGAL_RESERVE")!.cells.RETAINED.toFixed(2)).toBe("-12.00");
        expect(row(r, "LEGAL_RESERVE")!.total.toFixed(2)).toBe("0.00");
    });

    it("un asiento que mezcla resultados con el patrimonio bloquea; el comparativo del ejercicio anterior se controla", () => {
        const mixed: EepnEntry = { id: "e4", number: 13, date: "1995-03-31", description: "Refundición", lines: [line("ventas", 50), line("rna", -50)] };
        expect(computeEquityStatement(base({ entries: [SUBSCRIPTION, mixed] })).issues.map((i) => i.code)).toContain("EEPN_RESULT_ENTRY");
        const r = computeEquityStatement(base({ prior: { breakdown: true, rows: { CLOSING: D(1440), RESULT: D(40) } } }));
        expect(r.controls).toEqual([expect.objectContaining({ code: "X4", ok: true })]);
        expect(row(r, "RESULT")!.prior!.toFixed(2)).toBe("40.00");
    });
});

const AN: AnnexAccount[] = [
    { id: "merc", code: "1.3", name: "Mercaderías", espGroup: "INVENTORIES", erGroup: null, expenseFunction: null, expenseNature: null },
    { id: "cmv", code: "5.1", name: "CMV", espGroup: "RESULT", erGroup: "COST", expenseFunction: null, expenseNature: null },
    { id: "sueldos", code: "5.2", name: "Sueldos", espGroup: "RESULT", erGroup: "ADMIN", expenseFunction: null, expenseNature: "SALARIES" },
    { id: "fletes", code: "5.3", name: "Fletes", espGroup: "RESULT", erGroup: "SELLING", expenseFunction: null, expenseNature: "FREIGHT" },
    { id: "amort", code: "5.4", name: "Amortizaciones", espGroup: "RESULT", erGroup: "ADMIN", expenseFunction: null, expenseNature: "DEPRECIATION" },
    { id: "servicios", code: "5.5", name: "Mano de obra del servicio", espGroup: "RESULT", erGroup: "COST", expenseFunction: null, expenseNature: "SALARIES" },
];
const fig = (o: Partial<Record<string, number>>) => Object.fromEntries(["costStart", "additions", "disposals", "costEnd", "accumStart", "accumDisposals", "depreciation", "accumEnd", "netEnd", "netStart"].map((k) => [k, D(o[k] ?? 0)])) as never;
function annexBase(extra: Partial<AnnexInput> = {}): AnnexInput {
    return {
        accounts: AN,
        balances: new Map([["cmv", D(600)], ["sueldos", D(300)], ["fletes", D(80)], ["amort", D(40)], ["servicios", D(100)]]),
        fixedAssets: { status: "POSTED", stale: false, rows: [{ annex: "I", category: "Rodados", figures: fig({ costStart: 400, costEnd: 400, depreciation: 40, accumEnd: 40, netEnd: 360, netStart: 400 }) }] },
        inventory: { status: "POSTED", stale: false, cmvAccountId: "cmv", openingRestated: D(200) },
        investments: { status: "NONE", stale: false, items: [], restatedCost: new Map() },
        statements: {
            esp: { FIXED_ASSETS: { current: D(360), prior: null }, INTANGIBLES: { current: ZERO, prior: null }, INVENTORIES: { current: D(300), prior: null }, INVESTMENTS: { current: ZERO, prior: null } },
            er: { COST: { current: D(-700), prior: null }, SELLING: { current: D(-80), prior: null }, ADMIN: { current: D(-340), prior: null } },
        },
        prior: null,
        ...extra,
    };
}

describe("Anexos", () => {
    it("I, III y IV cierran contra los estados (X5, X6, X7, X8)", () => {
        const r = computeAnnexes(annexBase());
        expect(r.issues).toEqual([]);
        expect(r.controls.every((c) => c.ok)).toBe(true);
        expect(r.controls.map((c) => c.code).sort()).toEqual(["X5", "X6", "X7", "X8", "X8"]);
        const a3 = Object.fromEntries(r.annex3.rows.map((x) => [x.key, x.current.toFixed(2)]));
        expect(a3).toEqual({ OPENING_STOCK: "200.00", PURCHASES: "700.00", CLOSING_STOCK: "-300.00", CMV: "600.00", SERVICES: "100.00", TOTAL: "700.00" });
        const salaries = r.annex4.rows.find((x) => x.nature === "SALARIES")!;
        expect([salaries.cells.COST, salaries.cells.ADMIN, salaries.total].map((d) => d.toFixed(2))).toEqual(["100.00", "300.00", "400.00"]);
        expect(r.annex4.total.toFixed(2)).toBe("520.00");
        expect(r.blocked).toBe(false);
    });

    it("bloquea sin naturaleza del gasto, sin amortizaciones registradas o con inversiones sin valuar", () => {
        const accounts = AN.map((a) => (a.id === "fletes" ? { ...a, expenseNature: null } : a));
        const r = computeAnnexes(annexBase({
            accounts,
            fixedAssets: { status: "PROPOSED", stale: false, rows: [] },
            statements: { ...annexBase().statements, esp: { ...annexBase().statements.esp, INVESTMENTS: { current: D(50), prior: null } } },
        }));
        expect(r.issues.map((i) => i.code).sort()).toEqual(["FA_NOT_POSTED", "INVESTMENTS_NOT_POSTED", "NO_EXPENSE_NATURE"]);
        expect(r.blocked).toBe(true);
    });

    it("VI: valor contable contra el rubro (X12) y comparativo del PDF sin detalle", () => {
        const item = { accountId: "plazo", description: "Plazo fijo", kindLabel: "Plazo fijo", currency: "ARS", quantity: D(1), unitPrice: D(50), exchangeRate: null, maturityDate: null, value: D(50) };
        const r = computeAnnexes(annexBase({
            investments: { status: "POSTED", stale: false, items: [item], restatedCost: new Map([["plazo", D(48)]]) },
            statements: { ...annexBase().statements, esp: { ...annexBase().statements.esp, INVESTMENTS: { current: D(50), prior: D(30) } } },
            prior: { breakdown: false },
        }));
        expect(r.controls.find((c) => c.code === "X12")).toEqual(expect.objectContaining({ ok: true }));
        expect(r.annex6.accounts[0].restatedCost!.toFixed(2)).toBe("48.00");
        expect(r.annex6.priorTotal!.toFixed(2)).toBe("30.00");
        expect(r.issues.map((i) => i.code)).toEqual(["ANNEX_IV_PRIOR"]);
    });
});
