import { describe, expect, it } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { computeStatements, type StmtAccount, type StmtInput } from "@/lib/eecc/statements";
import { computeEquityStatement, serializeEquityStatement, type EepnAccount, type EepnInput } from "@/lib/eecc/equity-statement";
import { computeAnnexes, serializeAnnexes, type AnnexAccount, type AnnexInput } from "@/lib/eecc/annexes";

/**
 * Etapa E6b — estados de una entidad sin fines de lucro (CENCyA 28): estado de
 * recursos y gastos, evolución del patrimonio neto (o estado combinado) y
 * Anexos VII, VIII y IX. Datos sintéticos.
 */
const acc = (id: string, code: string, name: string, extra: Partial<StmtAccount>): StmtAccount =>
    ({ id, code, name, imputable: true, espGroup: null, termClass: null, erGroup: null, expenseNature: null, ...extra });
const ACCOUNTS: StmtAccount[] = [
    acc("caja", "1.1.01", "Caja", { espGroup: "CASH_BANKS", termClass: "CURRENT" }),
    acc("sna", "3.3.01", "Superávits no asignados", { espGroup: "EQ_RETAINED" }),
    acc("cuotas", "4.1.01", "Cuotas sociales", { espGroup: "RESULT", erGroup: "SALES", resourceType: "GENERAL" }),
    acc("donaciones", "4.1.02", "Donaciones para el comedor", { espGroup: "RESULT", erGroup: "SALES", resourceType: "SPECIFIC" }),
    acc("subsidio", "4.1.03", "Subsidio municipal", { espGroup: "RESULT", erGroup: "SALES", resourceType: "SUBSIDY" }),
    acc("sueldosgen", "5.1.01", "Sueldos de actividades generales", { espGroup: "RESULT", erGroup: "ORDINARY", expenseNature: "SALARIES", expenseDestination: "GENERAL" }),
    acc("comedor", "5.1.02", "Gastos del comedor", { espGroup: "RESULT", erGroup: "ORDINARY", expenseNature: "SALARIES", expenseDestination: "SPECIFIC" }),
    acc("sueldosadm", "5.2.01", "Sueldos de administración", { espGroup: "RESULT", erGroup: "ADMIN", expenseNature: "SALARIES" }),
    acc("amort", "5.2.02", "Depreciaciones", { espGroup: "RESULT", erGroup: "ADMIN", expenseNature: "DEPRECIATION" }),
    acc("recpam", "5.3.01", "RECPAM", { espGroup: "RESULT", erGroup: "FIN_HOLDING" }),
];
// Saldos deudores positivos; suman cero. Recursos 2.200, gastos 1.500: superávit 700.
const BAL: [string, string][] = [
    ["caja", "1000"], ["sna", "-300"], ["cuotas", "-1500"], ["donaciones", "-500"], ["subsidio", "-200"],
    ["sueldosgen", "900"], ["comedor", "300"], ["sueldosadm", "200"], ["amort", "100"], ["recpam", "0"],
];
const input = (over: Partial<StmtInput> = {}): StmtInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-12-31" },
    accounts: ACCOUNTS,
    balances: BAL.map(([accountId, a]) => ({ accountId, amount: D(a) })),
    axi: { posted: true, stale: false, recpamAccountId: "recpam" },
    holdingAccountIds: [],
    comparative: null,
    comparativeRequired: false,
    nonProfit: true,
    ...over,
});
const s = (x: { toFixed(n: number): string } | null) => (x === null ? null : x.toFixed(2));

describe("E6b — estado de recursos y gastos (CENCyA 28)", () => {
    it("recursos por tipo, gastos ordinarios por destino y depreciaciones en su renglón; sólo se exponen los renglones con importe", () => {
        const r = computeStatements(input());
        expect(r.model).toBe("ESFL");
        expect(r.blocked).toBe(false);
        expect(r.er.map((x) => [x.key, s(x.current)])).toEqual([
            ["RES_GENERAL", "1500.00"], ["RES_SPECIFIC", "500.00"], ["RES_SUBSIDY", "200.00"],
            ["ORD_GENERAL", "-900.00"], ["ORD_SPECIFIC", "-300.00"], ["GROSS", "1000.00"],
            ["ADMIN", "-200.00"], ["DEPRECIATION", "-100.00"], ["PRE_TAX", "700.00"], ["RESULT", "700.00"],
        ]);
        expect(r.er.find((x) => x.key === "GROSS")!.label).toBe("Superávit (déficit) bruto");
        expect(r.er.find((x) => x.key === "RESULT")!.label).toBe("Superávit (déficit) del ejercicio");
        expect(r.er.find((x) => x.key === "RES_GENERAL")!.ref).toBe("Anexo IX");
        expect(r.er.find((x) => x.key === "ORD_SPECIFIC")!.ref).toBe("Anexo VIII");
        // El patrimonio incluye el superávit del ejercicio y cuadra con el activo.
        expect(s(r.equity.current)).toBe("1000.00");
        expect(r.controls.every((c) => c.ok)).toBe(true);
    });

    it("una cuenta de recursos sin tipo, o de gastos ordinarios sin destino, es información faltante", () => {
        const accounts = ACCOUNTS.map((a) => (a.id === "cuotas" ? { ...a, resourceType: null } : a.id === "comedor" ? { ...a, expenseDestination: null } : a));
        const r = computeStatements(input({ accounts }));
        expect(r.blocked).toBe(true);
        expect(r.issues.filter((i) => i.accountId).map((i) => [i.code, i.accountId])).toEqual([
            ["NO_RESOURCE_TYPE", "cuotas"], ["NO_EXPENSE_DESTINATION", "comedor"],
        ]);
    });

    it("con fines de lucro el mismo plan arma el estado de resultados de siempre", () => {
        const r = computeStatements(input({ nonProfit: false }));
        expect(r.model).toBe("FL");
        expect(r.er.map((x) => x.key)).toEqual(["SALES", "COST", "GROSS", "SELLING", "ADMIN", "FIN_HOLDING", "PRE_TAX", "INCOME_TAX", "RESULT"]);
        // ORDINARY no es del modelo: sus saldos se suman a los gastos operativos para no perderlos.
        expect(s(r.er.find((x) => x.key === "SELLING")!.current)).toBe("-1200.00");
        expect(s(r.result.current)).toBe("700.00");
    });

    it("un comparativo con renglones del otro modelo bloquea en vez de perder el importe", () => {
        const r = computeStatements(input({
            comparativeRequired: true,
            comparative: { source: "PDF", endDate: "2025-12-31", coefficient: D(1), esp: [], equity: ZERO, er: [{ line: "SALES", amount: D(100) }] },
        }));
        expect(r.issues.map((i) => i.code)).toContain("COMPARATIVE_MODEL");
        expect(r.blocked).toBe(true);
    });
});

const EACC: EepnAccount[] = [
    { id: "caja", code: "1.1", name: "Caja", espGroup: "CASH_BANKS" },
    { id: "fondo", code: "3.1", name: "Fondo para la sede", espGroup: "EQ_SPECIFIC_FUNDS" },
    { id: "sna", code: "3.4", name: "Superávits no asignados", espGroup: "EQ_RETAINED" },
    { id: "cuotas", code: "4.1", name: "Cuotas", espGroup: "RESULT" },
];
function eepn(extra: Partial<EepnInput> = {}): EepnInput {
    return {
        fiscalYear: { startDate: "2026-01-01", endDate: "2026-12-31" },
        accounts: EACC,
        openingAdjusted: new Map([["sna", D(-200)]]),
        closing: new Map([["sna", D(-200)]]),
        result: D(50),
        indices: new Map([["2025-12", D(100)], ["2026-12", D(100)]]),
        entries: [],
        choices: new Map(),
        axiPosted: true,
        prior: null,
        esfl: { mode: null },
        ...extra,
    };
}

describe("E6b — evolución del patrimonio neto o estado combinado", () => {
    it("sin capital ni aportes arma el estado combinado: una sola columna de superávits", () => {
        const r = computeEquityStatement(eepn());
        expect(r.model).toBe("ESFL");
        expect(r.combined).toBe(true);
        expect(r.issues.filter((i) => i.level === "BLOCK")).toEqual([]);
        expect(r.rows.find((x) => x.key === "RESULT")!.label).toBe("Superávit (déficit) del ejercicio");
        const paper = serializeEquityStatement(r);
        expect(paper.columns.map((c) => [c.key, c.label])).toEqual([["RETAINED", "Superávits (déficits) no asignados"]]);
        expect(paper.rows.find((x) => x.key === "CLOSING")!.total).toBe("250.00");
    });

    it("eligiendo estados separados se presenta el EEPN con las columnas del modelo CENCyA 28", () => {
        const r = computeEquityStatement(eepn({ esfl: { mode: "SEPARATE" } }));
        expect(r.combined).toBe(false);
        const keys = serializeEquityStatement(r).columns.map((c) => c.key);
        expect(keys).toContain("SPECIFIC_FUNDS");
        expect(keys).toContain("SPECIFIC_RESERVE");
        expect(keys).not.toContain("LEGAL_RESERVE");
    });

    it("un fondo para fines específicos impide el combinado: si se lo eligió, bloquea; si no, arma el EEPN", () => {
        const withFund = { openingAdjusted: new Map([["fondo", D(-100)], ["sna", D(-200)]]), closing: new Map([["fondo", D(-100)], ["sna", D(-200)]]) };
        const auto = computeEquityStatement(eepn(withFund));
        expect(auto.combined).toBe(false);
        expect(auto.rows.find((x) => x.key === "CLOSING")!.cells.SPECIFIC_FUNDS.toFixed(2)).toBe("100.00");
        const forced = computeEquityStatement(eepn({ ...withFund, esfl: { mode: "COMBINED" } }));
        expect(forced.issues.map((i) => i.code)).toContain("EEPN_COMBINED_NOT_ALLOWED");
        expect(forced.blocked).toBe(true);
    });

    it("con fines de lucro las columnas del EEPN no cambian", () => {
        const r = computeEquityStatement(eepn({ esfl: null, accounts: EACC.filter((a) => a.id !== "fondo") }));
        expect(r.model).toBe("FL");
        expect(serializeEquityStatement(r).columns.map((c) => c.key)).toEqual(["CAPITAL", "CAPITAL_ADJ", "CONTRIBUTIONS", "CONTRIBUTIONS_ADJ", "LEGAL_RESERVE", "OTHER_RESERVES", "RETAINED"]);
    });
});

const AN: AnnexAccount[] = [
    { id: "cuotas", code: "4.1", name: "Cuotas sociales", espGroup: "RESULT", erGroup: "SALES", expenseFunction: null, expenseNature: null, resourceType: "GENERAL" },
    { id: "subsidio", code: "4.2", name: "Subsidio municipal", espGroup: "RESULT", erGroup: "SALES", expenseFunction: null, expenseNature: null, resourceType: "SUBSIDY" },
    { id: "sueldosgen", code: "5.1", name: "Sueldos generales", espGroup: "RESULT", erGroup: "ORDINARY", expenseFunction: null, expenseNature: "SALARIES" },
    { id: "sueldosadm", code: "5.2", name: "Sueldos administración", espGroup: "RESULT", erGroup: "ADMIN", expenseFunction: null, expenseNature: "SALARIES" },
    { id: "amort", code: "5.3", name: "Depreciaciones", espGroup: "RESULT", erGroup: "ADMIN", expenseFunction: null, expenseNature: "DEPRECIATION" },
];
const fig = (o: Partial<Record<string, number>>) => Object.fromEntries(["costStart", "additions", "disposals", "costEnd", "accumStart", "accumDisposals", "depreciation", "accumEnd", "netEnd", "netStart"].map((k) => [k, D(o[k] ?? 0)])) as never;
const amt = (n: number) => ({ current: D(n), prior: null });
function annexes(extra: Partial<AnnexInput> = {}): AnnexInput {
    return {
        accounts: AN,
        balances: new Map([["cuotas", D(-1500)], ["subsidio", D(-200)], ["sueldosgen", D(900)], ["sueldosadm", D(200)], ["amort", D(100)]]),
        fixedAssets: { status: "POSTED", stale: false, rows: [{ annex: "I", category: "Muebles", figures: fig({ costStart: 500, costEnd: 500, depreciation: 100, accumEnd: 100, netEnd: 400, netStart: 500 }) }] },
        inventory: { status: "NONE", stale: false, cmvAccountId: null, openingRestated: ZERO },
        investments: { status: "NONE", stale: false, items: [], restatedCost: new Map() },
        statements: {
            esp: { FIXED_ASSETS: amt(400), INTANGIBLES: amt(0), INVENTORIES: amt(0), INVESTMENTS: amt(0) },
            er: { COST: amt(0), SELLING: amt(0), ADMIN: amt(-200) },
            esfl: { ordinary: amt(-900), depreciation: amt(-100), resources: { GENERAL: amt(1500), SPECIFIC: amt(0), SUNDRY: amt(0), SUBSIDY: amt(200) } },
        },
        prior: null,
        nonProfit: true,
        ...extra,
    };
}

describe("E6b — Anexos VII, VIII y IX", () => {
    it("renumera los anexos, arma el VIII por renglón del estado y el IX de recursos; todos los controles cierran", () => {
        const r = computeAnnexes(annexes());
        expect(r.model).toBe("ESFL");
        expect(r.fixedAssets.map((a) => a.title)).toEqual(["Anexo III — Bienes de uso"]);
        expect(r.annex4.rows.map((x) => [x.nature, x.cells.ORDINARY.toFixed(2), x.cells.ADMIN.toFixed(2)])).toEqual([
            ["DEPRECIATION", "0.00", "100.00"], ["SALARIES", "900.00", "200.00"],
        ]);
        expect(r.annex9!.rows.map((x) => [x.label, x.cells.GENERAL.toFixed(2), x.cells.SUBSIDY.toFixed(2)])).toEqual([
            ["Cuotas sociales", "1500.00", "0.00"], ["Subsidio municipal", "0.00", "200.00"],
        ]);
        expect(r.controls.filter((c) => !c.ok)).toEqual([]);
        expect(r.controls.map((c) => c.label)).toContain("Amortizaciones de los Anexos III y V = amortizaciones del Anexo VIII");
        const paper = serializeAnnexes(r);
        expect(paper.annex4.title).toBe("Anexo VIII — Gastos ordinarios");
        expect(paper.annex4.columns.map((c) => c.key)).toEqual(["COST", "ORDINARY", "ADMIN", "SELLING"]);
        expect(paper.annex9!.total).toBe("1700.00");
    });

    it("si el Anexo IX no coincide con los recursos del estado, el control lo marca", () => {
        const base = annexes();
        const r = computeAnnexes({ ...base, statements: { ...base.statements, esfl: { ...base.statements.esfl!, resources: { ...base.statements.esfl!.resources, GENERAL: amt(1400) } } } });
        expect(r.controls.filter((c) => !c.ok).map((c) => c.code)).toEqual(["X13"]);
        expect(r.blocked).toBe(true);
    });

    it("con fines de lucro no hay Anexo IX y las columnas del IV no cambian", () => {
        const r = computeAnnexes(annexes({ nonProfit: false, accounts: AN.filter((a) => a.erGroup !== "ORDINARY"), balances: new Map([["sueldosadm", D(200)], ["amort", D(100)]]) }));
        expect(r.annex9).toBeNull();
        expect(serializeAnnexes(r).annex4.columns.map((c) => c.key)).toEqual(["COST", "SELLING", "ADMIN"]);
    });
});
