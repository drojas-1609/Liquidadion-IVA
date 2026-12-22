import { describe, it, expect } from "vitest";
import { D } from "@/lib/decimal";
import { computeRelatedParties, serializeRelatedParties, type RpInput } from "@/lib/eecc/related-parties";

// Datos sintéticos: ninguna persona ni cifra real.
const FY = { startDate: "2026-01-01", endDate: "2026-12-31" };
const indices = new Map([["2025-12", D(100)], ["2026-03", D(110)], ["2026-06", D(125)], ["2026-12", D(150)]]);
const partners = [
    { id: "p1", fullName: "Socia Sintética Uno", cuit: "27000000001", relatedParty: true },
    { id: "p2", fullName: "Socio Sintético Dos", cuit: "20000000002", relatedParty: true },
];
const accounts = [
    { id: "loan1", code: "2.1.4.01", name: "Préstamo socia 1", espGroup: "LOANS" as const, relatedParty: true, partnerId: "p1" },
    { id: "rec2", code: "1.1.3.05", name: "Cuenta particular socio 2", espGroup: "OTHER_RECEIVABLES" as const, relatedParty: true, partnerId: "p2" },
    { id: "bank", code: "1.1.1.01", name: "Banco", espGroup: "CASH_BANKS" as const, relatedParty: false, partnerId: null },
];
const entry = (id: string, date: string, accountId: string, amount: number) => ({
    id, number: Number(id.replace(/\D/g, "")) || 1, date, description: "sintético",
    lines: [{ accountId, amount: D(amount) }, { accountId: "bank", amount: D(-amount) }],
});

function base(over: Partial<RpInput> = {}): RpInput {
    return {
        fiscalYear: FY, accounts, partners,
        // Préstamo de la socia 1: apertura 1.000 acreedor; recibe 500 en marzo, devuelve 200 en junio → cierre 1.300 acreedor.
        // Socio 2: le otorgan 300 en marzo → cierre 300 deudor.
        opening: new Map([["loan1", D(-1000)]]),
        closing: new Map([["loan1", D(-1300)], ["rec2", D(300)]]),
        priorCoefficient: D("1.5"), hasPrior: true, indices,
        entries: [entry("e1", "2026-03-10", "loan1", -500), entry("e2", "2026-06-15", "loan1", 200), entry("e3", "2026-03-20", "rec2", 300)],
        loans: [], contributions: [],
        ...over,
    };
}

describe("Anexo V — partes relacionadas (E4c)", () => {
    it("saldos por persona, anterior reexpresado y transacciones en moneda de cierre; X11 cumple", () => {
        const r = computeRelatedParties(base());
        expect(r.blocked).toBe(false);
        expect(r.persons.map((p) => p.fullName)).toEqual(["Socia Sintética Uno", "Socio Sintético Dos"]);
        const [uno, dos] = r.persons;
        expect(uno.accounts[0]).toMatchObject({ side: "PAYABLE", groupLabel: "Préstamos" });
        expect(uno.accounts[0].current.toFixed(2)).toBe("1300.00");
        expect(uno.accounts[0].prior!.toFixed(2)).toBe("1500.00"); // 1.000 × 1,5
        // 500 × 150/110 = 681,82 recibidos; 200 × 150/125 = 240 devueltos.
        expect(uno.transactions.map((t) => [t.kind, t.amount.toFixed(2)])).toEqual([["RECEIVED", "681.82"], ["REPAID", "240.00"]]);
        expect(dos.transactions.map((t) => [t.kind, t.amount.toFixed(2)])).toEqual([["GRANTED", "409.09"]]);
        expect(r.totals.payables.toFixed(2)).toBe("1300.00");
        expect(r.totals.receivables.toFixed(2)).toBe("300.00");
        expect(r.totals.priorPayables!.toFixed(2)).toBe("1500.00");
        expect(r.controls.map((c) => [c.code, c.ok])).toEqual([["X11", true], ["X11", true]]);
    });

    it("una cuenta de parte relacionada sin socio vinculado bloquea y X11 muestra la diferencia", () => {
        const r = computeRelatedParties(base({ accounts: accounts.map((a) => (a.id === "rec2" ? { ...a, partnerId: null } : a)) }));
        expect(r.blocked).toBe(true);
        expect(r.issues.find((i) => i.code === "RP_UNLINKED")?.accountId).toBe("rec2");
        expect(r.controls[0].ok).toBe(false);
        expect(r.controls[0].difference.toFixed(2)).toBe("-300.00");
    });

    it("cruza los préstamos de la ficha con el libro (mismo día e importe en una cuenta del socio)", () => {
        const ok = computeRelatedParties(base({ loans: [{ partnerId: "p1", date: "2026-03-10", amount: D(500), direction: "RECEIVED" }] }));
        expect(ok.issues.some((i) => i.code === "RP_LOAN_NOT_BOOKED")).toBe(false);
        const off = computeRelatedParties(base({ loans: [{ partnerId: "p1", date: "2026-03-11", amount: D(500), direction: "RECEIVED" }] }));
        expect(off.issues.find((i) => i.code === "RP_LOAN_NOT_BOOKED")?.level).toBe("WARN");
        expect(off.blocked).toBe(false);
    });

    it("suma los aportes irrevocables del ejercicio reexpresados", () => {
        const r = computeRelatedParties(base({ contributions: [{ partnerId: "p2", date: "2026-06-01", amount: D(1000) }, { partnerId: "p2", date: "2025-06-01", amount: D(999) }] }));
        const dos = r.persons.find((p) => p.partnerId === "p2")!;
        expect(dos.transactions.find((t) => t.kind === "CONTRIBUTION")!.amount.toFixed(2)).toBe("1200.00");
    });

    it("primer ejercicio: sin columna anterior", () => {
        const r = computeRelatedParties(base({ hasPrior: false, priorCoefficient: null, opening: new Map() }));
        expect(r.totals.priorPayables).toBeNull();
        expect(r.persons[0].accounts[0].prior).toBeNull();
        expect(serializeRelatedParties(r).totals.priorReceivables).toBeNull();
    });

    it("sin índice del mes de un movimiento bloquea por información faltante", () => {
        const r = computeRelatedParties(base({ indices: new Map([["2026-12", D(150)], ["2026-06", D(125)]]) }));
        expect(r.issues.find((i) => i.code === "INDEX_MISSING")?.message).toMatch(/2026-03/);
        expect(r.blocked).toBe(true);
    });

    it("avisa si el socio vinculado no figura como parte relacionada en su ficha", () => {
        const r = computeRelatedParties(base({ partners: partners.map((p) => (p.id === "p2" ? { ...p, relatedParty: false } : p)) }));
        expect(r.issues.find((i) => i.code === "RP_PARTNER_NOT_RELATED")?.level).toBe("WARN");
    });
});
