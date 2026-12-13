import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { computeInvestments, currencyOf, investmentsCanonical, kindOf, parseAmount6, parseInvestmentsSheet, serializeInvestments, suggestResultAccount, type InvtAccount, type InvtInput, type InvtItem } from "@/lib/eecc/investments";
import { computeAxi, type AxiAccount, type AxiInput, type AxiLine } from "@/lib/eecc/axi";

/**
 * Etapa E3c — inversiones: tenencia al cierre valuada con la cotización de la
 * planilla del cliente, asiento de valuación contra resultados financieros y por
 * tenencia y efecto en el ajuste por inflación (RT 54 ¶187). Datos sintéticos.
 */
const acc = (id: string, code: string, name: string, espGroup: InvtAccount["espGroup"], extra: Partial<InvtAccount> = {}): InvtAccount =>
    ({ id, code, name, imputable: true, espGroup, monetary: null, erGroup: null, ...extra });
const ACCOUNTS: InvtAccount[] = [
    acc("fci", "1.1.04.01", "Fondos comunes de inversión", "INVESTMENTS", { monetary: false }),
    acc("pf", "1.1.04.02", "Plazos fijos", "INVESTMENTS", { monetary: true }),
    acc("tit", "1.1.04.03", "Títulos públicos", "INVESTMENTS", { monetary: false }),
    acc("ventas", "4.1.01", "Ventas", "RESULT", { erGroup: "SALES" }),
    acc("tenencia", "4.3.01", "Resultado por tenencia de inversiones", "RESULT", { erGroup: "FIN_HOLDING" }),
    acc("intereses", "4.3.02", "Intereses ganados", "RESULT", { erGroup: "FIN_HOLDING" }),
];
const item = (position: number, accountId: string, kind: InvtItem["kind"], quantity: string, unitPrice: string, extra: Partial<InvtItem> = {}): InvtItem =>
    ({ accountId, position, kind, description: `Inversión ${position}`, currency: "ARS", quantity: D(quantity), unitPrice: D(unitPrice), exchangeRate: null, maturityDate: null, ...extra });
const base = (over: Partial<InvtInput> = {}): InvtInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-12-31" },
    items: [item(2, "fci", "FCI", "1000.5", "1.234567"), item(3, "pf", "TERM_DEPOSIT", "1", "50000", { maturityDate: "2027-01-15" })],
    accounts: ACCOUNTS,
    ledgerBalances: new Map([["fci", D(1000)], ["pf", D(48000)], ["tenencia", D(-20)]]),
    resultAccountId: "tenencia",
    ...over,
});
const entry = (r: ReturnType<typeof computeInvestments>) => r.entryLines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]);
const codes = (r: ReturnType<typeof computeInvestments>) => r.issues.map((i) => i.code);

describe("EECC E3c · valuación de inversiones al cierre", () => {
    it("valúa cantidad × cotización (centavo por renglón) y lleva cada cuenta a ese valor contra el resultado por tenencia", () => {
        const r = computeInvestments(base());
        expect(r.blocked).toBe(false);
        expect(r.issues).toEqual([]);
        // 1000,5 × 1,234567 = 1235,1842… → 1235,18; plazo fijo 50.000.
        expect(r.rows.map((x) => [x.accountId, x.closingValue.toFixed(2), x.ledger.toFixed(2), x.adjustment.toFixed(2)])).toEqual([
            ["fci", "1235.18", "1000.00", "235.18"],
            ["pf", "50000.00", "48000.00", "2000.00"],
        ]);
        expect(entry(r)).toEqual([["fci", "235.18", "0.00"], ["pf", "2000.00", "0.00"], ["tenencia", "0.00", "2235.18"]]);
        expect([r.result.before!.toFixed(2), r.result.after!.toFixed(2)]).toEqual(["-20.00", "-2255.18"]);
        const debit = r.entryLines.reduce((s, l) => s.add(l.debit), D(0)), credit = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(debit.equals(credit)).toBe(true);
    });

    it("en moneda extranjera multiplica por el tipo de cambio; una pérdida acredita la cuenta y debita el resultado", () => {
        const r = computeInvestments(base({
            items: [item(2, "tit", "SECURITY", "100", "0.85", { currency: "USD", exchangeRate: D("1050.5") })],
            ledgerBalances: new Map([["tit", D(95000)]]),
        }));
        // 100 × 0,85 × 1050,5 = 89.292,50.
        expect(r.rows[0].closingValue.toFixed(2)).toBe("89292.50");
        expect(entry(r)).toEqual([["tenencia", "5707.50", "0.00"], ["tit", "0.00", "5707.50"]]);
    });

    it("sin diferencia no propone asiento", () => {
        const r = computeInvestments(base({ ledgerBalances: new Map([["fci", D("1235.18")], ["pf", D(50000)]]) }));
        expect(r.entryLines).toEqual([]);
        expect(r.blocked).toBe(false);
    });

    it("bloquea sin planilla, sin cuenta del resultado, con cuenta del resultado inválida, cuenta desconocida o no imputable", () => {
        expect(codes(computeInvestments(base({ items: [] })))).toContain("NO_ITEMS");
        expect(codes(computeInvestments(base({ resultAccountId: null })))).toContain("RESULT_ACCOUNT");
        expect(codes(computeInvestments(base({ resultAccountId: "fci" })))).toContain("RESULT_ACCOUNT");
        expect(codes(computeInvestments(base({ items: [item(2, "otra", "FCI", "1", "1")] })))).toContain("ACCOUNT_UNKNOWN");
        const r = computeInvestments(base({ accounts: ACCOUNTS.map((a) => (a.id === "fci" ? { ...a, imputable: false } : a)) }));
        expect(codes(r)).toContain("ACCOUNT_NOT_IMPUTABLE");
        expect(r.blocked).toBe(true);
    });

    it("avisa (sin bloquear) atributos, monetaria con fondos, plazos fijos vencidos, cotización cero y cuentas fuera de la planilla", () => {
        const accounts = ACCOUNTS.map((a) => (a.id === "fci" ? { ...a, monetary: true } : a));
        const r = computeInvestments(base({
            accounts: [...accounts, acc("otra", "1.1.04.09", "Otras inversiones", null)],
            items: [item(2, "fci", "FCI", "10", "0"), item(3, "pf", "TERM_DEPOSIT", "1", "50000", { maturityDate: "2026-12-30" }), item(4, "otra", "OTHER", "1", "5")],
            ledgerBalances: new Map([["fci", D(0)], ["pf", D(50000)], ["tit", D(300)]]),
            resultAccountId: "ventas",
        }));
        expect(r.blocked).toBe(false);
        expect(codes(r).sort()).toEqual(["ACCOUNT_ATTRIBUTES", "ACCOUNT_MONETARY", "MATURED", "RESULT_ATTRIBUTES", "UNCOUNTED_ACCOUNT", "ZERO_PRICE"]);
        // Plazo fijo en una cuenta no monetaria también se avisa.
        const pfNoMon = computeInvestments(base({ accounts: ACCOUNTS.map((a) => (a.id === "pf" ? { ...a, monetary: false } : a)) }));
        expect(codes(pfNoMon)).toEqual(["ACCOUNT_MONETARY"]);
    });

    it("sugiere la cuenta del resultado por renglón y nombre, o la única del renglón", () => {
        expect(suggestResultAccount(ACCOUNTS)).toBe("tenencia");
        expect(suggestResultAccount(ACCOUNTS.filter((a) => a.id !== "tenencia"))).toBe("intereses");
        expect(suggestResultAccount([...ACCOUNTS, acc("t2", "4.3.03", "Diferencia de cotización", "RESULT", { erGroup: "FIN_HOLDING" })])).toBeNull();
    });

    it("la huella cambia con la planilla, el mayor o la cuenta del resultado; el papel es serializable", () => {
        const i = base();
        const h = investmentsCanonical(i, computeInvestments(i));
        const changed = [
            base({ items: [item(2, "fci", "FCI", "1000.5", "1.234568"), i.items[1]] }),
            base({ ledgerBalances: new Map([["fci", D(1001)], ["pf", D(48000)], ["tenencia", D(-20)]]) }),
            base({ resultAccountId: "intereses" }),
            base({ items: [i.items[0], item(3, "pf", "TERM_DEPOSIT", "1", "50000", { maturityDate: "2027-01-16" })] }),
        ];
        for (const c of changed) expect(investmentsCanonical(c, computeInvestments(c))).not.toBe(h);
        const paper = JSON.parse(JSON.stringify(serializeInvestments(computeInvestments(i))));
        expect(paper.total).toEqual({ closingValue: "51235.18", ledger: "49000.00", adjustment: "2235.18" });
        expect(paper.result).toEqual({ accountId: "tenencia", before: "-20.00", after: "-2255.18" });
    });
});

describe("EECC E3c · planilla de inversiones", () => {
    const PLAN = ACCOUNTS.map((a) => ({ id: a.id, code: a.code, legacyCode: a.id === "tit" ? "135" : null }));

    it("encuentra el encabezado, lee cantidades y cotizaciones es-AR, moneda, tipo de cambio, vencimiento y cuenta", () => {
        const rows = [
            ["Tenencia al 31/12/2026"],
            [],
            ["Cuenta", "Tipo", "Especie", "Moneda", "Cuotapartes", "Valor cuotaparte", "Tipo de cambio", "Vencimiento", "Valuación"],
            ["1.1.04.01", "FCI", "Fondo Ahorro Pesos", "ARS", "1.000,5", "1,234567", "", "", "1.235,18"],
            ["135", "Bono", "Bono sintético 2030", "USD", "100", "0,85", "1050,5", "09/07/2030", ""],
            ["Subtotal", "", "", "", "", "", "", "", "90.527,68"],
        ];
        const p = parseInvestmentsSheet(rows, PLAN, null);
        expect(p.issues).toEqual([]);
        expect(p.items.map((i) => [i.position, i.accountId, i.kind, i.currency, i.quantity.toString(), i.unitPrice.toString(), i.exchangeRate?.toString() ?? null, i.maturityDate])).toEqual([
            [4, "fci", "FCI", "ARS", "1000.5", "1.234567", null, null],
            [5, "tit", "SECURITY", "USD", "100", "0.85", "1050.5", "2030-07-09"],
        ]);
    });

    it("un renglón con sólo la valuación se toma como cantidad 1 (plazo fijo con intereses devengados)", () => {
        const rows = [["Banco", "Tipo", "Vencimiento", "Importe"], ["Banco sintético", "Plazo fijo", "15/01/2027", "50.000,00"]];
        const p = parseInvestmentsSheet(rows, PLAN, "pf");
        expect(p.issues).toEqual([]);
        expect(p.items[0]).toMatchObject({ accountId: "pf", kind: "TERM_DEPOSIT", maturityDate: "2027-01-15" });
        expect([p.items[0].quantity.toString(), p.items[0].unitPrice.toString()]).toEqual(["1", "50000"]);
    });

    it("sin columna de cuenta usa la elegida; sin ninguna, lo pide", () => {
        const rows = [["Descripción", "Cantidad", "Cotización"], ["FCI Renta", "10", "2"]];
        expect(parseInvestmentsSheet(rows, PLAN, "fci").items[0].accountId).toBe("fci");
        expect(parseInvestmentsSheet(rows, PLAN, null).issues[0]).toMatchObject({ level: "ERROR" });
    });

    it("informa moneda sin tipo de cambio, cuenta inexistente, números inválidos, valuación que no cierra y falta de encabezado", () => {
        const rows = [
            ["Descripción", "Cuenta", "Moneda", "Cantidad", "Cotización", "TC", "Valuación"],
            ["Título USD", "1.1.04.03", "USD", "10", "1", "", ""],
            ["Fondo", "9.9.99", "", "10", "1", "", ""],
            ["Fondo 2", "1.1.04.01", "", "diez", "1", "", ""],
            ["Fondo 3", "1.1.04.01", "", "10", "1", "", "11"],
            ["Fondo 4", "1.1.04.01", "Yenes raros", "10", "1", "1", ""],
        ];
        const p = parseInvestmentsSheet(rows, PLAN, null);
        expect(p.issues.filter((i) => i.level === "ERROR").map((i) => i.row)).toEqual([2, 3, 4, 6]);
        expect(p.issues.filter((i) => i.level === "WARN").map((i) => i.row)).toEqual([5]);
        expect(parseInvestmentsSheet([["Nada", "útil"]], PLAN, "fci").issues[0].message).toMatch(/encabezado/);
    });

    it("lee importes, tipos y monedas en los formatos habituales", () => {
        expect(["1.234,567891", "1234.5", "1,234.5", "$ 12,5", "", "x"].map((v) => { const r = parseAmount6(v); return r === null || r === "EMPTY" ? r : r.toString(); }))
            .toEqual(["1234.567891", "1234.5", "1234.5", "12.5", "EMPTY", null]);
        expect(["FCI Renta fija", "Plazo fijo UVA", "PF", "Obligación negociable", "Acciones", "Otros", "Caución"].map(kindOf)).toEqual(["FCI", "TERM_DEPOSIT", "TERM_DEPOSIT", "SECURITY", "SECURITY", "OTHER", null]);
        expect(["", "Pesos", "US$", "Dólares", "eur", "Yenes raros"].map(currencyOf)).toEqual(["ARS", "ARS", "USD", "USD", "EUR", null]);
    });
});

describe("EECC E3c · ajuste por inflación con inversiones a valor corriente (RT 54 ¶187)", () => {
    // Índices 12/2025 = 100, 01 = 110, 02 = 120, 03 = 125. FCI: apertura 400, suscripción de 300 en febrero
    // y valuación al cierre de 800 (asiento de inversiones: +100 contra el resultado por tenencia).
    // Plazo fijo (monetario): apertura 200 e intereses devengados al cierre de 10.
    const a = (id: string, code: string, espGroup: AxiAccount["espGroup"], extra: Partial<AxiAccount> = {}): AxiAccount =>
        ({ id, code, name: id, imputable: true, espGroup, monetary: null, erGroup: null, expenseNature: null, ...extra });
    const accounts: AxiAccount[] = [
        a("caja", "1.1.01", "CASH_BANKS", { monetary: true }),
        a("fci", "1.1.04.01", "INVESTMENTS", { monetary: false }),
        a("pf", "1.1.04.02", "INVESTMENTS", { monetary: true }),
        a("capital", "3.1.01", "EQ_CAPITAL"), a("ajcap", "3.1.02", "EQ_CAPITAL_ADJ"), a("rna", "3.3.01", "EQ_RETAINED"),
        a("tenencia", "4.3.01", "RESULT", { erGroup: "FIN_HOLDING" }),
        a("recpam", "4.9.01", "RESULT", { erGroup: "FIN_HOLDING" }),
        a("cmv", "5.1.01", "RESULT", { erGroup: "COST" }),
    ];
    const ln = (entryId: string, date: string, accountId: string, amount: number): AxiLine => ({ entryId, date, accountId, amount: D(amount) });
    const opening = [{ accountId: "caja", amount: D(1000) }, { accountId: "fci", amount: D(400) }, { accountId: "pf", amount: D(200) }, { accountId: "capital", amount: D(-1600) }];
    const input = (over: Partial<AxiInput> = {}): AxiInput => ({
        fiscalYear: { startDate: "2026-01-01", endDate: "2026-03-31" },
        accounts,
        adjustedOpening: opening, historicOpening: opening, openingStatus: "PRESENT",
        lines: [
            ln("s1", "2026-02-10", "fci", 300), ln("s1", "2026-02-10", "caja", -300),
            ln("c1", "2026-02-15", "cmv", 50), ln("c1", "2026-02-15", "caja", -50),
            ln("invt", "2026-03-31", "fci", 100), ln("invt", "2026-03-31", "pf", 10), ln("invt", "2026-03-31", "tenencia", -110),
        ],
        indices: new Map([["2025-12", D(100)], ["2026-01", D(110)], ["2026-02", D(120)], ["2026-03", D(125)]]),
        recpamAccountId: "recpam", tolerance: D(1),
        ...over,
    });
    const CV = [{ accountId: "fci", counterpartAccountId: "tenencia", kind: "INVESTMENT" as const }, { accountId: "pf", counterpartAccountId: "tenencia", kind: "INVESTMENT" as const }];
    const row = (r: ReturnType<typeof computeAxi>, id: string) => r.rows.find((x) => x.accountId === id)!;

    it("sin la valuación registrada, reexpresa el fondo como cualquier no monetaria", () => {
        const r = computeAxi(input());
        // 400 × 1,25 + 300 × 125/120 + 100 = 912,50.
        expect(row(r, "fci").restated.toFixed(2)).toBe("912.50");
    });

    it("con la valuación registrada, deja el fondo a la cotización de cierre y pasa la diferencia al resultado por tenencia; el RECPAM no cambia", () => {
        const plain = computeAxi(input());
        const r = computeAxi(input({ currentValueAccounts: CV }));
        expect(row(r, "fci")).toMatchObject({ treatment: "CURRENT_VALUE" });
        expect([row(r, "fci").restated.toFixed(2), row(r, "fci").adjustment.toFixed(2)]).toEqual(["800.00", "0.00"]);
        // El plazo fijo es monetario: no se toca.
        expect(row(r, "pf")).toMatchObject({ treatment: "MONETARY" });
        expect(row(r, "pf").restated.toFixed(2)).toBe("210.00");
        // Resultado por tenencia: −110 nominal + 112,50 de reexpresión del fondo.
        expect([row(r, "tenencia").restated.toFixed(2), row(r, "tenencia").adjustment.toFixed(2)]).toEqual(["2.50", "112.50"]);
        expect(r.recpam.residual.toFixed(2)).toBe(plain.recpam.residual.toFixed(2));
        const debit = r.entryLines.reduce((s, l) => s.add(l.debit), D(0)), credit = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(debit.equals(credit)).toBe(true);
    });

    it("las inversiones solas no activan el costo por diferencia de inventarios: el aviso de consumo sigue", () => {
        expect(computeAxi(input({ currentValueAccounts: CV })).issues.map((i) => i.code)).toContain("CONSUMPTION");
        const withInventory = computeAxi(input({ currentValueAccounts: [...CV, { accountId: "mercx", counterpartAccountId: "cmv" }] }));
        expect(withInventory.issues.map((i) => i.code)).not.toContain("CONSUMPTION");
    });
});
