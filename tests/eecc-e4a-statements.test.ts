import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { computeStatements, serializeStatements, type ComparativeFigures, type StmtAccount, type StmtInput } from "@/lib/eecc/statements";
import { mergeLigatures, readComparativePdf, stripRefs } from "@/lib/eecc/comparative-pdf";
import type { PdfRow } from "@/lib/bank-statements/pdf-rows";

/**
 * Etapa E4a — estados básicos: situación patrimonial, resultados, notas de
 * composición y de resultados financieros, comparativo reexpresado y lectura
 * del PDF del EECC anterior. Datos sintéticos.
 */
const acc = (id: string, code: string, name: string, extra: Partial<StmtAccount>): StmtAccount =>
    ({ id, code, name, imputable: true, espGroup: null, termClass: null, erGroup: null, expenseNature: null, ...extra });
const ACCOUNTS: StmtAccount[] = [
    acc("caja", "1.1.01", "Caja", { espGroup: "CASH_BANKS", termClass: "CURRENT" }),
    acc("banco", "1.1.02", "Banco cuenta corriente", { espGroup: "CASH_BANKS", termClass: "CURRENT" }),
    acc("rodados", "1.2.01", "Rodados", { espGroup: "FIXED_ASSETS", termClass: "NON_CURRENT" }),
    acc("iva", "2.1.01", "IVA a pagar", { espGroup: "TAX_PAYABLES", termClass: "CURRENT" }),
    acc("socios", "2.2.01", "Deudas con socios", { espGroup: "OTHER_PAYABLES", termClass: "NON_CURRENT" }),
    acc("capital", "3.1.01", "Capital suscripto", { espGroup: "EQ_CAPITAL" }),
    acc("rna", "3.3.01", "Resultados no asignados", { espGroup: "EQ_RETAINED" }),
    acc("ventas", "4.1.01", "Ventas", { espGroup: "RESULT", erGroup: "SALES" }),
    acc("cmv", "5.1.01", "Costo de ventas", { espGroup: "RESULT", erGroup: "COST" }),
    acc("sueldos", "5.2.01", "Sueldos administración", { espGroup: "RESULT", erGroup: "ADMIN" }),
    acc("intereses", "5.3.01", "Intereses pagados", { espGroup: "RESULT", erGroup: "FINANCING", expenseNature: "INTEREST" }),
    acc("recpam", "5.3.02", "RECPAM", { espGroup: "RESULT", erGroup: "FIN_HOLDING" }),
    acc("tenencia", "4.3.01", "Resultado por tenencia de inversiones", { espGroup: "RESULT", erGroup: "FIN_HOLDING" }),
    acc("ig", "5.9.01", "Impuesto a las ganancias", { espGroup: "RESULT", erGroup: "INCOME_TAX" }),
];
// Saldos deudores positivos; suman cero.
const BAL: [string, string][] = [
    ["caja", "400"], ["banco", "600"], ["rodados", "500"], ["iva", "-300"], ["socios", "-200"], ["capital", "-100"], ["rna", "-200"],
    ["ventas", "-2000"], ["cmv", "800"], ["sueldos", "300"], ["intereses", "50"], ["recpam", "120"], ["tenencia", "-20"], ["ig", "50"],
];
const PDF_COMP: ComparativeFigures = {
    source: "PDF", endDate: "2025-12-31", coefficient: D("1.5"),
    esp: [{ group: "CASH_BANKS", term: "CURRENT", amount: D("400") }, { group: "FIXED_ASSETS", term: "NON_CURRENT", amount: D("200") }, { group: "TAX_PAYABLES", term: "CURRENT", amount: D("100") }],
    equity: D("500"),
    er: [{ line: "SALES", amount: D("1000") }, { line: "COST", amount: D("-500") }, { line: "ADMIN", amount: D("-200") }, { line: "FIN_HOLDING", amount: D("-50") }, { line: "INCOME_TAX", amount: D("-50") }],
};
const input = (over: Partial<StmtInput> = {}): StmtInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-12-31" },
    accounts: ACCOUNTS,
    balances: BAL.map(([accountId, a]) => ({ accountId, amount: D(a) })),
    axi: { posted: true, stale: false, recpamAccountId: "recpam" },
    holdingAccountIds: ["tenencia"],
    comparative: PDF_COMP,
    comparativeRequired: true,
    ...over,
});
const s = (x: { toFixed(n: number): string } | null) => (x === null ? null : x.toFixed(2));

describe("E4a — estado de situación patrimonial y de resultados", () => {
    it("ubica cada saldo por sus atributos y cuadra activo = pasivo + patrimonio", () => {
        const r = computeStatements(input());
        expect(r.issues).toEqual([]);
        expect(r.blocked).toBe(false);
        expect(r.assets.current.rows.map((x) => [x.group, s(x.current)])).toEqual([["CASH_BANKS", "1000.00"]]);
        expect(r.assets.nonCurrent.rows.map((x) => [x.group, s(x.current)])).toEqual([["FIXED_ASSETS", "500.00"]]);
        expect(r.liabilities.current.rows.map((x) => [x.group, s(x.current)])).toEqual([["TAX_PAYABLES", "300.00"]]);
        expect(r.liabilities.nonCurrent.rows.map((x) => [x.group, s(x.current)])).toEqual([["OTHER_PAYABLES", "200.00"]]);
        expect(s(r.assets.total)).toBe("1500.00");
        expect(s(r.liabilities.total)).toBe("500.00");
        // Patrimonio = capital 100 + resultados no asignados 200 + resultado del ejercicio 700.
        expect(s(r.equity.current)).toBe("1000.00");
        expect(s(r.liabilitiesAndEquity.current)).toBe("1500.00");
        expect(r.controls.every((c) => c.ok)).toBe(true);
    });

    it("arma el estado de resultados con los renglones del CENCyA 27 (financiación dentro de RFyT)", () => {
        const r = computeStatements(input());
        expect(r.er.map((x) => [x.key, s(x.current)])).toEqual([
            ["SALES", "2000.00"], ["COST", "-800.00"], ["GROSS", "1200.00"], ["SELLING", "0.00"], ["ADMIN", "-300.00"],
            ["FIN_HOLDING", "-150.00"], ["PRE_TAX", "750.00"], ["INCOME_TAX", "-50.00"], ["RESULT", "700.00"],
        ]);
        expect(r.er.find((x) => x.key === "GROSS")!.label).toBe("Ganancia bruta");
        expect(r.er.find((x) => x.key === "COST")!.ref).toBe("Anexo III");
    });

    it("nota de resultados financieros: intereses, tenencia y RECPAM suman el renglón", () => {
        const r = computeStatements(input());
        expect(r.rfytNote.lines.map((l) => [l.component, s(l.current)])).toEqual([["INTEREST", "-50.00"], ["HOLDING", "20.00"], ["RECPAM", "-120.00"]]);
        expect(s(r.rfytNote.total)).toBe("-150.00");
        // El PDF anterior no trae el desglose: la nota lleva sólo el total anterior.
        expect(r.rfytNote.priorBreakdown).toBe(false);
        expect(r.rfytNote.lines.every((l) => l.prior === null)).toBe(true);
        expect(s(r.rfytNote.priorTotal)).toBe("-75.00");
    });

    it("nota de composición por cuenta, numerada, con referencia al anexo", () => {
        const r = computeStatements(input());
        const caja = r.compositionNotes.find((n) => n.group === "CASH_BANKS")!;
        expect(caja.number).toBe("4.1");
        expect(caja.lines.filter((l) => l.accountId).map((l) => [l.label, s(l.current)])).toEqual([["Caja", "400.00"], ["Banco cuenta corriente", "600.00"]]);
        const bu = r.assets.nonCurrent.rows[0];
        expect(bu.ref).toMatch(/^Nota 4\.\d+ y Anexo I$/);
    });
});

describe("E4a — comparativo", () => {
    it("reexpresa las cifras del PDF con el coeficiente y cuadra el comparativo", () => {
        const r = computeStatements(input());
        expect(r.assets.current.rows.map((x) => s(x.prior))).toEqual(["600.00"]);
        expect(s(r.assets.priorTotal)).toBe("900.00");
        expect(s(r.liabilities.priorTotal)).toBe("150.00");
        expect(s(r.equity.prior)).toBe("750.00");
        expect(s(r.equity.priorRounding)).toBe("0.00");
        expect(r.er.map((x) => [x.key, s(x.prior)])).toEqual([
            ["SALES", "1500.00"], ["COST", "-750.00"], ["GROSS", "750.00"], ["SELLING", "0.00"], ["ADMIN", "-300.00"],
            ["FIN_HOLDING", "-75.00"], ["PRE_TAX", "375.00"], ["INCOME_TAX", "-75.00"], ["RESULT", "300.00"],
        ]);
        const comp = r.compositionNotes.find((n) => n.group === "CASH_BANKS")!;
        expect(comp.lines.at(-1)!.label).toBe("Saldo al 31/12/2025 según EECC del ejercicio anterior");
        expect(r.controls.filter((c) => c.code === "X1").every((c) => c.ok)).toBe(true);
    });

    it("informa el redondeo de la reexpresión e imputa la diferencia al patrimonio anterior", () => {
        // 0,50 × 1,005 = 0,5025 → 0,50 (dos veces), pero 1,00 × 1,005 = 1,005 → 1,01: un centavo de diferencia.
        const comparative: ComparativeFigures = {
            source: "PDF", endDate: "2025-12-31", coefficient: D("1.005"), er: [], equity: D("1.00"),
            esp: [{ group: "CASH_BANKS", term: "CURRENT", amount: D("0.50") }, { group: "FIXED_ASSETS", term: "NON_CURRENT", amount: D("0.50") }],
        };
        const r = computeStatements(input({ comparative }));
        expect(r.issues.find((i) => i.code === "COMPARATIVE_ROUNDING")?.level).toBe("WARN");
        expect(s(r.equity.priorRounding)).toBe("-0.01");
        expect(s(r.equity.prior)).toBe("1.00");
        expect(r.controls.filter((c) => c.code === "X1").every((c) => c.ok)).toBe(true);
    });

    it("bloquea un comparativo que no cuadra más allá del redondeo", () => {
        const r = computeStatements(input({ comparative: { ...PDF_COMP, equity: D("400") } }));
        expect(r.issues.some((i) => i.code === "COMPARATIVE_UNBALANCED" && i.level === "BLOCK")).toBe(true);
        expect(r.blocked).toBe(true);
    });

    it("con el ejercicio anterior en la app, la composición compara por cuenta", () => {
        const app: ComparativeFigures = {
            ...PDF_COMP, source: "APP", coefficient: D("2"),
            composition: [{ group: "CASH_BANKS", term: "CURRENT", label: "Caja", amount: D("150") }, { group: "CASH_BANKS", term: "CURRENT", label: "Banco cuenta corriente", amount: D("250") }],
            rfyt: [{ component: "INTEREST", amount: D("-20") }, { component: "RECPAM", amount: D("-5") }],
        };
        const r = computeStatements(input({ comparative: app }));
        const caja = r.compositionNotes.find((n) => n.group === "CASH_BANKS")!;
        expect(caja.lines.map((l) => [l.label, s(l.current), s(l.prior)])).toEqual([["Caja", "400.00", "300.00"], ["Banco cuenta corriente", "600.00", "500.00"]]);
        expect(r.rfytNote.lines.map((l) => [l.component, s(l.prior)])).toEqual([["INTEREST", "-40.00"], ["HOLDING", "0.00"], ["RECPAM", "-10.00"]]);
    });

    it("sin comparativo: bloquea salvo en el primer ejercicio", () => {
        expect(computeStatements(input({ comparative: null })).issues.map((i) => i.code)).toContain("NO_COMPARATIVE");
        const first = computeStatements(input({ comparative: null, comparativeRequired: false }));
        expect(first.blocked).toBe(false);
        expect(first.assets.priorTotal).toBeNull();
        expect(first.er.every((x) => x.prior === null)).toBe(true);
    });
});

describe("E4a — información faltante y avisos", () => {
    it("bloquea saldos sin rubro, sin renglón de resultados o sin plazo", () => {
        const accounts = ACCOUNTS.map((a) =>
            a.id === "caja" ? { ...a, espGroup: null } : a.id === "sueldos" ? { ...a, erGroup: null } : a.id === "iva" ? { ...a, termClass: null } : a);
        const codes = computeStatements(input({ accounts })).issues.filter((i) => i.level === "BLOCK").map((i) => i.code);
        expect(codes).toEqual(expect.arrayContaining(["NO_ESP_GROUP", "NO_ER_GROUP", "NO_TERM_CLASS"]));
    });

    it("«según plazo» va a corriente con aviso; saldo contrario al rubro avisa", () => {
        const accounts = ACCOUNTS.map((a) => (a.id === "socios" ? { ...a, termClass: "BY_MATURITY" as const } : a));
        const balances = input().balances.map((b) => (b.accountId === "caja" ? { ...b, amount: D("-10") } : b.accountId === "banco" ? { ...b, amount: D("1010") } : b));
        const r = computeStatements(input({ accounts, balances }));
        expect(r.liabilities.current.rows.map((x) => x.group)).toContain("OTHER_PAYABLES");
        expect(r.issues.map((i) => [i.level, i.code])).toEqual(expect.arrayContaining([["WARN", "BY_MATURITY_AS_CURRENT"], ["WARN", "CONTRA_BALANCE"]]));
    });

    it("bloquea si el ajuste por inflación no está registrado o quedó desactualizado", () => {
        expect(computeStatements(input({ axi: { posted: false, stale: false, recpamAccountId: null } })).issues.map((i) => i.code)).toContain("AXI_NOT_POSTED");
        expect(computeStatements(input({ axi: { posted: true, stale: true, recpamAccountId: "recpam" } })).issues.map((i) => i.code)).toContain("AXI_STALE");
    });

    it("la versión serializable lleva importes con dos decimales", () => {
        const p = serializeStatements(computeStatements(input()));
        expect(p.assets.total).toBe("1500.00");
        expect(p.comparative?.coefficient).toBe("1.500000");
        expect(JSON.parse(JSON.stringify(p)).er[0].current).toBe("2000.00");
    });
});

// ——— Lectura del PDF del EECC anterior ———
const row = (page: number, y: number, cells: [number, string][]): PdfRow =>
    ({ page, y, cells: cells.map(([x, text]) => ({ x, text })), text: cells.map((c) => c[1]).join("  ") });

/** Formato a un panel: rubros a la izquierda, ejercicio y comparativo a la derecha. */
function onePanel(): PdfRow[] {
    let y = 0;
    const r = (cells: [number, string][], page = 3) => row(page, (y += 10), cells);
    return [
        // Índice: tiene los títulos pero no importes.
        row(1, 10, [[100, "ESTADO DE SITUACIÓN PATRIMONIAL"]]), row(1, 20, [[100, "ESTADO DE RESULTADOS"]]),
        r([[200, "ESTADO DE SITUACIÓN PATRIMONIAL"]]),
        r([[150, "Al 31/12/2025, comparativo con el 31/12/2024"]]),
        r([[330, "31/12/2025"], [450, "31/12/2024"]]),
        r([[340, "$"], [460, "$"]]),
        r([[60, "ACTIVO"]]),
        r([[60, "Activo corriente"]]),
        r([[60, "Caja y bancos (Nota 4.1)"], [340, "1.000,00"], [460, "800,00"]]),
        r([[60, "Créditos impositivos"]]),
        r([[60, "(Nota 4.2)"], [345, "250,50"], [460, "-"]]),
        r([[60, "Total del activo corriente"], [335, "1.250,50"], [460, "800,00"]]),
        r([[60, "Activo no corriente"]]),
        r([[60, "Bienes de uso (Nota 4.3 y Anexo I)"], [340, "500,00"], [460, "600,00"]]),
        r([[60, "Total del activo no corriente"], [340, "500,00"], [460, "600,00"]]),
        r([[60, "TOTAL DEL ACTIVO"], [335, "1.750,50"], [455, "1.400,00"]]),
        r([[60, "PASIVO"]]),
        r([[60, "Pasivo corriente"]]),
        r([[60, "Deudas"], [95, "fi"], [101, "scales (Nota 4.4)"], [345, "300,00"], [460, "200,00"]]),
        r([[60, "Total del pasivo corriente"], [345, "300,00"], [460, "200,00"]]),
        r([[60, "TOTAL DEL PASIVO"], [345, "300,00"], [460, "200,00"]]),
        r([[60, "PATRIMONIO NETO (según estado respectivo)"], [335, "1.450,50"], [455, "1.200,00"]]),
        r([[60, "TOTAL DEL PASIVO Y PATRIMONIO NETO"], [335, "1.750,50"], [455, "1.400,00"]]),
        r([[60, "Las notas 1 a 12 y anexos forman parte de estos estados"]]),
        r([[200, "ESTADO DE RESULTADOS"]], 4),
        r([[150, "Por el ejercicio finalizado el 31/12/2025, comparativo con el 31/12/2024"]], 4),
        r([[330, "31/12/2025"], [450, "31/12/2024"]], 4),
        r([[60, "Ingresos por servicios"], [335, "3.000,00"], [455, "2.000,00"]], 4),
        r([[60, "Costo de los servicios prestados (Anexo III)"], [335, "(1.000,00)"], [455, "(900,00)"]], 4),
        r([[60, "Ganancia bruta"], [335, "2.000,00"], [455, "1.100,00"]], 4),
        r([[60, "Gastos de administración (Anexo IV)"], [335, "(1.200,00)"], [455, "(700,00)"]], 4),
        r([[60, "Resultados"], [100, "fi"], [106, "nancieros y por tenencia, incluido el RECPAM"], [335, "(400,00)"], [455, "(100,00)"]], 4),
        r([[60, "Ganancia (pérdida) antes del impuesto a las ganancias"], [340, "400,00"], [455, "300,00"]], 4),
        r([[60, "Impuesto a las ganancias"], [340, "(149,50)"], [455, "(100,00)"]], 4),
        r([[60, "Ganancia (pérdida) del ejercicio"], [340, "250,50"], [455, "200,00"]], 4),
        r([[60, "Donaciones recibidas"], [340, "0,00"], [455, "-"]], 4),
    ];
}

describe("E4a — lectura del PDF del EECC anterior", () => {
    it("pega ligaduras y saca referencias a notas", () => {
        expect(mergeLigatures([{ x: 1, text: "Deudas" }, { x: 2, text: "fi" }, { x: 3, text: "scales" }]).map((c) => c.text)).toEqual(["Deudasfiscales"]);
        expect(stripRefs("Bienes de uso (Nota 4.3 y Anexo I)")).toBe("Bienes de uso");
    });

    it("lee el ESP y el ER de la primera columna, con rótulos partidos y totales que cuadran", () => {
        const r = readComparativePdf(onePanel());
        expect(r.endDate).toBe("2025-12-31");
        const items = r.lines.filter((l) => l.kind === "ITEM").map((l) => [l.statement, "group" in l ? `${l.group}/${l.term}` : "line" in l ? l.line : "", l.amount.toFixed(2)]);
        expect(items).toEqual([
            ["ESP", "CASH_BANKS/CURRENT", "1000.00"], ["ESP", "TAX_CREDITS/CURRENT", "250.50"], ["ESP", "FIXED_ASSETS/NON_CURRENT", "500.00"],
            ["ESP", "TAX_PAYABLES/CURRENT", "300.00"],
            ["ER", "SALES", "3000.00"], ["ER", "COST", "-1000.00"], ["ER", "ADMIN", "-1200.00"], ["ER", "FIN_HOLDING", "-400.00"], ["ER", "INCOME_TAX", "-149.50"],
        ]);
        expect(r.lines.find((l) => l.kind === "EQUITY")!.amount.toFixed(2)).toBe("1450.50");
        // Los totales impresos cuadran con lo leído: el único aviso es el renglón sin reconocer.
        expect(r.issues.map((i) => i.code)).toEqual(["UNREAD_LINES"]);
        expect(r.unread.map((u) => [u.statement, u.label])).toEqual([["ER", "Donaciones recibidas"]]);
    });

    it("lee el formato a dos paneles (activo a la izquierda, pasivo a la derecha)", () => {
        let y = 0;
        const r2 = (cells: [number, string][], page = 6) => row(page, (y += 10), cells);
        const rows: PdfRow[] = [
            r2([[300, "ESTADO DE SITUACIÓN PATRIMONIAL"]]),
            r2([[200, "Al 31/12/2025, comparativo con el"], [300, "Al 31/12/2025, comparativo con el 31/12/2024"]]),
            r2([[300, "31/12/2025"], [370, "31/12/2024"], [680, "31/12/2025"], [750, "31/12/2024"]]),
            r2([[60, "ACTIVO"], [430, "PASIVO"]]),
            r2([[60, "ACTIVO CORRIENTE"], [430, "PASIVO CORRIENTE"]]),
            r2([[60, "Caja y bancos"], [310, "900,00"], [380, "100,00"], [430, "Deudas fiscales"], [690, "400,00"], [760, "50,00"]]),
            r2([[60, "Total del activo corriente"], [310, "900,00"], [380, "100,00"], [430, "Total del pasivo corriente"], [690, "400,00"], [760, "50,00"]]),
            r2([[60, "ACTIVO NO CORRIENTE"], [430, "PASIVO NO CORRIENTE"]]),
            r2([[430, "Deudas con socios"], [690, "100,00"], [800, "-"]]),
            r2([[60, "Bienes de uso"], [310, "300,00"], [380, "200,00"]]),
            r2([[430, "Total del pasivo no corriente"], [690, "100,00"], [800, "-"]]),
            r2([[60, "Total del activo"], [310, "1.200,00"], [380, "300,00"], [430, "Total del pasivo"], [690, "500,00"], [760, "50,00"]]),
            r2([[430, "PATRIMONIO NETO"], [490, "(según estado correspondiente)"], [690, "700,00"], [760, "250,00"]]),
            r2([[430, "Total del pasivo y patrimonio neto"], [690, "1.200,00"], [760, "300,00"]]),
            r2([[200, "ESTADO DE RESULTADOS"]], 7),
            r2([[330, "31/12/2025"], [450, "31/12/2024"]], 7),
            r2([[60, "Ingresos por ventas"], [335, "100,00"], [455, "90,00"]], 7),
            r2([[60, "Otro renglón"], [335, "1,00"], [455, "1,00"]], 7),
        ];
        const r = readComparativePdf(rows);
        expect(r.endDate).toBe("2025-12-31");
        const esp = r.lines.filter((l) => l.statement === "ESP" && l.kind === "ITEM").map((l) => ["group" in l ? `${l.group}/${l.term}` : "", l.amount.toFixed(2)]);
        expect(esp).toEqual([["CASH_BANKS/CURRENT", "900.00"], ["FIXED_ASSETS/NON_CURRENT", "300.00"], ["TAX_PAYABLES/CURRENT", "400.00"], ["OTHER_PAYABLES/NON_CURRENT", "100.00"]]);
        expect(r.issues.filter((i) => i.code === "TOTAL_MISMATCH")).toEqual([]);
    });

    it("sin páginas con importes informa el error (PDF escaneado o de otro tipo)", () => {
        const r = readComparativePdf([row(1, 10, [[100, "ESTADO DE SITUACIÓN PATRIMONIAL"]])]);
        expect(r.issues.filter((i) => i.level === "ERROR").map((i) => i.code)).toEqual(["NO_ESP_PAGE", "NO_ER_PAGE"]);
        expect(r.lines).toEqual([]);
    });
});
