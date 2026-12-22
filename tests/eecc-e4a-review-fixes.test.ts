import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { computeStatements, type ComparativeFigures, type StmtAccount, type StmtInput } from "@/lib/eecc/statements";
import { readComparativePdf, storedFromReading, parseStoredLines } from "@/lib/eecc/comparative-pdf";
import { priorYearInput, usesStoredComparative } from "@/lib/eecc/statements-service";
import type { PdfRow } from "@/lib/bank-statements/pdf-rows";

/**
 * Correcciones de la revisión de la PR #108 (EECC E4a). Datos sintéticos.
 */
const acc = (id: string, code: string, name: string, extra: Partial<StmtAccount>): StmtAccount =>
    ({ id, code, name, imputable: true, espGroup: null, termClass: null, erGroup: null, expenseNature: null, ...extra });
const ACCOUNTS: StmtAccount[] = [
    acc("banco1", "1.1.01", "Banco cuenta corriente", { espGroup: "CASH_BANKS", termClass: "CURRENT" }),
    acc("banco2", "1.1.02", "Banco cuenta corriente", { espGroup: "CASH_BANKS", termClass: "CURRENT" }),
    acc("capital", "3.1.01", "Capital suscripto", { espGroup: "EQ_CAPITAL" }),
    acc("rna", "3.3.01", "Resultados no asignados", { espGroup: "EQ_RETAINED" }),
    acc("ventas", "4.1.01", "Ventas", { espGroup: "RESULT", erGroup: "SALES" }),
];
const input = (over: Partial<StmtInput> = {}): StmtInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-12-31" },
    accounts: ACCOUNTS,
    balances: [["banco1", "400"], ["banco2", "600"], ["capital", "-100"], ["rna", "-200"], ["ventas", "-700"]].map(([accountId, a]) => ({ accountId, amount: D(a) })),
    axi: { posted: true, stale: false, recpamAccountId: null },
    holdingAccountIds: [],
    comparative: null,
    comparativeRequired: true,
    ...over,
});

describe("#108 — ejercicio anterior registrado en la app", () => {
    it("al anterior no se le exige su propio comparativo (no bloquea al ejercicio siguiente)", () => {
        const prior = input({ comparativeRequired: true });
        expect(computeStatements(prior).issues.map((i) => i.code)).toContain("NO_COMPARATIVE");
        const r = computeStatements(priorYearInput(prior));
        expect(r.issues.map((i) => i.code)).not.toContain("NO_COMPARATIVE");
        expect(r.blocked).toBe(false);
    });
});

describe("#108 — notas de composición con cuentas del mismo nombre", () => {
    it("no junta dos cuentas que se llaman igual y la nota cuadra con el rubro", () => {
        const comparative: ComparativeFigures = {
            source: "APP", endDate: "2025-12-31", coefficient: D("1"),
            esp: [{ group: "CASH_BANKS", term: "CURRENT", amount: D("500") }],
            equity: D("500"), er: [{ line: "SALES", amount: D("500") }],
            composition: [
                { group: "CASH_BANKS", term: "CURRENT", accountId: "banco1", label: "Banco cuenta corriente", amount: D("200") },
                { group: "CASH_BANKS", term: "CURRENT", accountId: "banco2", label: "Banco cuenta corriente", amount: D("300") },
            ],
        };
        const r = computeStatements(input({ comparative }));
        const note = r.compositionNotes.find((n) => n.group === "CASH_BANKS")!;
        expect(note.lines.map((l) => [l.accountId, l.current.toFixed(2), l.prior?.toFixed(2)])).toEqual([
            ["banco1", "400.00", "200.00"], ["banco2", "600.00", "300.00"],
        ]);
        expect(note.lines.reduce((t, l) => t.add(l.current), D(0)).toFixed(2)).toBe(note.total.toFixed(2));
        expect(r.controls.filter((c) => c.code === "X2").every((c) => c.ok)).toBe(true);
    });
});

describe("#108 — comparativo confirmado y primer ejercicio", () => {
    it("no se usa cuando el ejercicio es el primero", () => {
        expect(usesStoredComparative({ status: "CONFIRMED" }, 1)).toBe(false);
        expect(usesStoredComparative({ status: "CONFIRMED" }, 2)).toBe(true);
        expect(usesStoredComparative({ status: "CONFIRMED" }, null)).toBe(true);
        expect(usesStoredComparative({ status: "DRAFT" }, 2)).toBe(false);
        expect(usesStoredComparative(null, 2)).toBe(false);
    });
});

// ——— Lectura del PDF ———
const row = (page: number, y: number, cells: [number, string][]): PdfRow =>
    ({ page, y, cells: cells.map(([x, text]) => ({ x, text })), text: cells.map((c) => c[1]).join("  ") });

function withIndexPage(): PdfRow[] {
    let y = 0;
    const r = (cells: [number, string][], page: number) => row(page, (y += 10), cells);
    return [
        // Índice con números de página: no tiene importes.
        r([[60, "ÍNDICE"]], 1),
        r([[60, "Estado de situación patrimonial"], [500, "3"]], 1),
        r([[60, "Estado de resultados"], [500, "4"]], 1),
        r([[60, "Estado de evolución del patrimonio neto"], [500, "5"]], 1),
        r([[60, "Notas a los estados contables"], [500, "7"]], 1),
        r([[200, "ESTADO DE SITUACIÓN PATRIMONIAL"]], 3),
        r([[330, "31/12/2025"], [450, "31/12/2024"]], 3),
        r([[60, "Activo corriente"]], 3),
        // Columna de referencia a nota («4») antes de los importes.
        r([[60, "Caja y bancos"], [280, "4"], [340, "1.000,00"], [460, "800,00"]], 3),
        r([[60, "Total del activo corriente"], [340, "1.000,00"], [460, "800,00"]], 3),
        r([[60, "PATRIMONIO NETO"], [340, "1.000,00"], [460, "800,00"]], 3),
        r([[200, "ESTADO DE RESULTADOS"]], 4),
        r([[330, "31/12/2025"], [450, "31/12/2024"]], 4),
        r([[60, "Ventas"], [280, "6"], [335, "3.000,00"], [455, "2.000,00"]], 4),
        r([[60, "Ingresos financieros"], [335, "120,00"], [455, "80,00"]], 4),
        r([[60, "Gastos de administración"], [335, "(2.120,00)"], [455, "(1.280,00)"]], 4),
        r([[60, "Ganancia del ejercicio"], [335, "1.000,00"], [455, "800,00"]], 4),
    ];
}

describe("#108 — lectura del PDF del EECC anterior", () => {
    it("salta el índice y no toma referencias a notas como importes", () => {
        const r = readComparativePdf(withIndexPage());
        expect(r.issues.filter((i) => i.level === "ERROR")).toEqual([]);
        const cash = r.lines.find((l) => l.statement === "ESP" && l.kind === "ITEM")!;
        expect([cash.page, cash.amount.toFixed(2)]).toEqual([3, "1000.00"]);
        const sales = r.lines.find((l) => l.statement === "ER" && l.kind === "ITEM" && l.line === "SALES")!;
        expect([sales.page, sales.amount.toFixed(2)]).toEqual([4, "3000.00"]);
    });

    it("clasifica «Ingresos financieros» como resultados financieros, no como ventas", () => {
        const r = readComparativePdf(withIndexPage());
        const er = r.lines.filter((l) => l.statement === "ER" && l.kind === "ITEM").map((l) => ["line" in l ? l.line : "", l.amount.toFixed(2)]);
        expect(er).toContainEqual(["FIN_HOLDING", "120.00"]);
        expect(er.filter(([line]) => line === "SALES")).toEqual([["SALES", "3000.00"]]);
    });

    it("un renglón sin rótulo recibe uno provisorio y se puede guardar", () => {
        const rows = [
            ...withIndexPage(),
            row(4, 999, [[335, "5,00"], [455, "-"]]),
        ];
        const stored = storedFromReading(readComparativePdf(rows));
        const blank = stored.find((l) => l.amount === "5.00")!;
        expect(blank.label).toBe("Renglón sin rótulo (pág. 4)");
        expect(parseStoredLines(stored)).not.toBeNull();
    });
});
