import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { axiCanonical, computeAxi, parseTolerance, serializeAxi, suggestRecpamAccount, type AxiAccount, type AxiInput, type AxiLine } from "@/lib/eecc/axi";

/**
 * Etapa E2b — motor del ajuste por inflación (método integral, RT 54 ¶176–198).
 * Caso calculado a mano: ejercicio irregular 01/01–31/03/2026, índices
 * 12/2025 = 100, 01 = 110, 02 = 120, 03 = 125 (coeficientes 1,25; 125/110; 125/120; 1).
 */
const acc = (id: string, code: string, name: string, espGroup: AxiAccount["espGroup"], extra: Partial<AxiAccount> = {}): AxiAccount =>
    ({ id, code, name, imputable: true, espGroup, monetary: null, erGroup: null, expenseNature: null, ...extra });
const ACCOUNTS: AxiAccount[] = [
    acc("caja", "1.1.01", "Caja", "CASH_BANKS", { monetary: true }),
    acc("rodados", "1.2.01", "Rodados", "FIXED_ASSETS", { monetary: false }),
    acc("capital", "3.1.01", "Capital social", "EQ_CAPITAL"),
    acc("ajcap", "3.1.02", "Ajuste de capital", "EQ_CAPITAL_ADJ"),
    acc("reserva", "3.2.01", "Reserva legal", "EQ_LEGAL_RESERVE"),
    acc("rna", "3.3.01", "Resultados no asignados", "EQ_RETAINED"),
    acc("ventas", "4.1.01", "Ventas", "RESULT", { erGroup: "SALES" }),
    acc("recpam", "4.9.01", "RECPAM", "RESULT", { erGroup: "FIN_HOLDING" }),
    acc("gastos", "5.1.01", "Gastos de administración", "RESULT", { erGroup: "ADMIN" }),
];
const INDICES = new Map([["2025-12", D(100)], ["2026-01", D(110)], ["2026-02", D(120)], ["2026-03", D(125)]]);
const ln = (entryId: string, date: string, accountId: string, amount: number): AxiLine => ({ entryId, date, accountId, amount: D(amount) });
const base = (over: Partial<AxiInput> = {}): AxiInput => ({
    fiscalYear: { startDate: "2026-01-01", endDate: "2026-03-31" },
    accounts: ACCOUNTS,
    adjustedOpening: [{ accountId: "caja", amount: D(1000) }, { accountId: "rodados", amount: D(2000) }, { accountId: "capital", amount: D(-1500) }, { accountId: "ajcap", amount: D(-500) }, { accountId: "rna", amount: D(-1000) }],
    historicOpening: [{ accountId: "caja", amount: D(1000) }, { accountId: "rodados", amount: D(1800) }, { accountId: "capital", amount: D(-1500) }, { accountId: "rna", amount: D(-1300) }],
    openingStatus: "PRESENT",
    lines: [ln("v1", "2026-01-15", "caja", 1100), ln("v1", "2026-01-15", "ventas", -1100), ln("g1", "2026-02-10", "gastos", 240), ln("g1", "2026-02-10", "caja", -240)],
    indices: INDICES, recpamAccountId: "recpam", tolerance: D(1),
    ...over,
});
const row = (r: ReturnType<typeof computeAxi>, id: string) => r.rows.find((x) => x.accountId === id)!;
const entry = (r: ReturnType<typeof computeAxi>) => r.entryLines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2)]);

describe("EECC E2b · motor del AXI (método integral)", () => {
    it("caso a mano: reexpresa no monetarias, deja las monetarias y el RECPAM residual coincide con el de partidas monetarias", () => {
        const r = computeAxi(base());
        expect(r.blocked).toBe(false);
        expect(r.issues).toEqual([]);
        expect([r.openingMonth, r.closeMonth, r.annualCoefficient!.toFixed(4), r.inflationPct!.toFixed(2)]).toEqual(["2025-12", "2026-03", "1.2500", "25.00"]);
        expect(row(r, "caja")).toMatchObject({ treatment: "MONETARY" });
        expect(row(r, "caja").adjustment.toFixed(2)).toBe("0.00");
        expect(row(r, "rodados").restated.toFixed(2)).toBe("2500.00");
        expect(row(r, "capital").adjustment.toFixed(2)).toBe("-375.00");
        expect(row(r, "capital").adjustmentAccountId).toBe("ajcap");
        expect(row(r, "ventas").restated.toFixed(2)).toBe("-1250.00");
        expect(row(r, "gastos").restated.toFixed(2)).toBe("250.00");
        expect(r.recpam.residual.toFixed(2)).toBe("390.00");
        expect(r.recpam.byMonetaryItems.toFixed(2)).toBe("390.00");
        expect(r.recpam.withinTolerance).toBe(true);
        // Capital y su ajuste van juntos a «Ajuste de capital» (especificación 7.5); el asiento cuadra.
        expect(entry(r)).toEqual([["rodados", "500.00", "0.00"], ["ajcap", "0.00", "500.00"], ["rna", "0.00", "250.00"], ["ventas", "0.00", "150.00"], ["gastos", "10.00", "0.00"], ["recpam", "390.00", "0.00"]]);
        const debit = r.entryLines.reduce((s, l) => s.add(l.debit), D(0)), credit = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(debit.equals(credit)).toBe(true);
    });

    it("¶193: un asiento sólo entre cuentas del PN se reexpresa desde el cierre anterior", () => {
        const r = computeAxi(base({ lines: [...base().lines, ln("rl", "2026-03-20", "rna", 100), ln("rl", "2026-03-20", "reserva", -100)] }));
        expect(row(r, "reserva").months).toEqual([expect.objectContaining({ month: "2025-12", qualitative: true })]);
        expect(row(r, "reserva").restated.toFixed(2)).toBe("-125.00");
        expect(row(r, "rna").restated.toFixed(2)).toBe("-1125.00");
        expect(r.issues.map((i) => i.code)).not.toContain("CAPITALIZATION");
        const cap = computeAxi(base({ lines: [...base().lines, ln("k", "2026-03-20", "rna", 100), ln("k", "2026-03-20", "capital", -100)] }));
        expect(cap.issues.map((i) => i.code)).toContain("CAPITALIZATION");
    });

    it("bloquea sin índice, sin atributos, sin cuenta de ajuste de capital, sin cuenta de RECPAM o sin apertura ajustada", () => {
        expect(computeAxi(base({ indices: new Map([...INDICES].filter(([m]) => m !== "2026-02")) })).issues).toContainEqual(expect.objectContaining({ level: "BLOCK", code: "INDEX_MISSING" }));
        const noFlag = ACCOUNTS.map((a) => (a.id === "rodados" ? { ...a, monetary: null } : a));
        expect(computeAxi(base({ accounts: noFlag })).issues).toContainEqual(expect.objectContaining({ code: "MONETARY", accountId: "rodados" }));
        const noGroup = ACCOUNTS.map((a) => (a.id === "gastos" ? { ...a, espGroup: null } : a));
        expect(computeAxi(base({ accounts: noGroup })).issues).toContainEqual(expect.objectContaining({ code: "ATTRIBUTES", accountId: "gastos" }));
        expect(computeAxi(base({ accounts: ACCOUNTS.filter((a) => a.id !== "ajcap"), adjustedOpening: base().adjustedOpening.filter((o) => o.accountId !== "ajcap").concat([{ accountId: "rna", amount: D(-500) }]) })).issues)
            .toContainEqual(expect.objectContaining({ code: "ADJ_ACCOUNT" }));
        expect(computeAxi(base({ recpamAccountId: null })).blocked).toBe(true);
        expect(computeAxi(base({ recpamAccountId: "caja" })).issues).toContainEqual(expect.objectContaining({ code: "RECPAM_ACCOUNT" }));
        const missing = computeAxi(base({ openingStatus: "MISSING" }));
        expect(missing.blocked).toBe(true);
        expect(missing.issues[0].code).toBe("OPENING_MISSING");
        // Sin bloqueos no hay huecos: el asiento se puede contabilizar.
        expect(computeAxi(base()).blocked).toBe(false);
    });

    it("control del RECPAM: una monetaria con saldo inicial distinto entre libros genera diferencia; la tolerancia del ejercicio decide", () => {
        const hist = base().historicOpening.map((o) => (o.accountId === "caja" ? { ...o, amount: D(900) } : o));
        const r = computeAxi(base({ historicOpening: hist }));
        expect(r.issues).toContainEqual(expect.objectContaining({ level: "WARN", code: "MONETARY_OPENING", accountId: "caja" }));
        expect(r.recpam.byMonetaryItems.toFixed(2)).toBe("365.00");
        expect(r.recpam.difference.toFixed(2)).toBe("25.00");
        expect(r.recpam.withinTolerance).toBe(false);
        expect(r.issues).toContainEqual(expect.objectContaining({ code: "RECPAM_DIFFERENCE" }));
        expect(computeAxi(base({ historicOpening: hist, tolerance: D(30) })).recpam.withinTolerance).toBe(true);
    });

    it("redondeo por cuenta al centavo; la diferencia de redondeo queda dentro de $1", () => {
        const r = computeAxi(base({ lines: [ln("v", "2026-01-10", "caja", 1000), ln("v", "2026-01-10", "ventas", -1000)] }));
        expect(row(r, "ventas").restated.toFixed(2)).toBe("-1136.36");
        expect(r.recpam.difference.lte(D("0.01"))).toBe(true);
    });

    it("ignora movimientos fuera del ejercicio y avisa los costos y amortizaciones (fecha de los bienes consumidos, E3)", () => {
        const r = computeAxi(base({ lines: [...base().lines, ln("x", "2026-04-02", "gastos", 999), ln("x", "2026-04-02", "caja", -999)] }));
        expect(row(r, "gastos").nominal.toFixed(2)).toBe("240.00");
        const cost = ACCOUNTS.map((a) => (a.id === "gastos" ? { ...a, erGroup: "COST" as const } : a));
        expect(computeAxi(base({ accounts: cost })).issues).toContainEqual(expect.objectContaining({ level: "WARN", code: "CONSUMPTION", accountId: "gastos" }));
    });

    it("primer ejercicio sin apertura: sin índice del cierre anterior no bloquea", () => {
        const r = computeAxi(base({ adjustedOpening: [], historicOpening: [], openingStatus: "NONE", indices: new Map([...INDICES].filter(([m]) => m !== "2025-12")) }));
        expect(r.blocked).toBe(false);
        expect(r.recpam.residual.toFixed(2)).toBe(r.recpam.byMonetaryItems.toFixed(2));
    });

    it("huella: cambia con los importes, no con los ids de asiento del mismo mes; el papel se serializa", () => {
        const a = base(), b = base({ lines: base().lines.map((l) => ({ ...l, entryId: `${l.entryId}-otro` })) }), c = base({ lines: [ln("v1", "2026-01-15", "caja", 1200), ln("v1", "2026-01-15", "ventas", -1200)] });
        expect(axiCanonical(a, computeAxi(a))).toBe(axiCanonical(b, computeAxi(b)));
        expect(axiCanonical(a, computeAxi(a))).not.toBe(axiCanonical(c, computeAxi(c)));
        const p = serializeAxi(computeAxi(a));
        expect(p.recpam.residual).toBe("390.00");
        expect(p.coefficients.map((x) => x.coefficient)).toEqual(["1.250000", "1.136364", "1.041667", "1.000000"]);
        expect(JSON.parse(JSON.stringify(p))).toEqual(p);
    });

    it("cuenta del RECPAM sugerida y tolerancia", () => {
        expect(suggestRecpamAccount(ACCOUNTS)).toBe("recpam");
        expect(suggestRecpamAccount([...ACCOUNTS, acc("r2", "4.9.02", "Resultado por exposición al cambio del poder adquisitivo", "RESULT")])).toBeNull();
        expect(["1", "1,5", "0.25", "1000"].map((x) => parseTolerance(x)?.toFixed(2))).toEqual(["1.00", "1.50", "0.25", "1000.00"]);
        expect(["-1", "1.234", "abc", "", null].map(parseTolerance)).toEqual([null, null, null, null, null]);
    });
});
