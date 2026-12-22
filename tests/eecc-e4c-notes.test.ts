import { describe, it, expect } from "vitest";
import { D, ZERO } from "@/lib/decimal";
import { computeNotes, missingIn, noteBodyInput, NOTES_MODEL, type NotesInput } from "@/lib/eecc/notes";

// Datos sintéticos: ninguna persona ni cifra real.
function base(over: Partial<NotesInput> = {}): NotesInput {
    return {
        fiscalYear: { number: 2, startDate: "2026-01-01", endDate: "2026-12-31", entitySize: "SMALL" },
        indices: new Map([["2025-12", D(100)], ["2026-06", D(125)], ["2026-12", D(150)]]),
        groups: new Set(["CASH_BANKS", "TRADE_RECEIVABLES", "TRADE_PAYABLES"]),
        totals: { currentAssets: D(1000), currentLiabilities: D(400), equity: D(600), result: D(100) },
        comparativeCoefficient: D("1.5"),
        efeSynthetic: true,
        equityClosing: { capital: D(100), contributions: ZERO, retained: D(500) },
        equityMoves: { legalReserve: ZERO, openingModified: ZERO },
        relatedParties: [],
        contributions: [],
        capitalEvents: [{ kind: "CONSTITUTION", date: "2020-01-10", shareClass: "acciones ordinarias", quantity: D(100), nominalValue: D(1), subscribedAmount: D(100), paidInAmount: D(100) }],
        texts: [],
        ...over,
    };
}
const keys = (r: ReturnType<typeof computeNotes>) => r.notes.map((n) => `${n.number}:${n.key}`);

describe("notas a los estados contables (E4c-3)", () => {
    it("numeración fija de las cinco primeras y sólo las notas que corresponden", () => {
        const r = computeNotes(base());
        expect(keys(r)).toEqual(["1:BASES", "2:GOING_CONCERN", "3:CRITERIA", "4:COMPOSITION", "5:RFYT", "6:CAPITAL", "7:SUBSEQUENT"]);
        expect(r.model).toEqual(NOTES_MODEL);
        expect(r.notes.find((n) => n.key === "COMPOSITION")!.body).toBeNull();
    });

    it("nota 1: índices FACPCE, simplificaciones EP y comparativo", () => {
        const b = computeNotes(base()).notes[0].body!;
        expect(b).toContain("pasó de 100,00 (diciembre de 2025) a 150,00 (diciembre de 2026), una variación del 50,00%");
        expect(b).toContain("1.4 Simplificaciones utilizadas por la entidad pequeña");
        expect(b).toContain("párr. 666");
        expect(b).toContain("coeficiente 1,500000");
        const first = computeNotes(base({ fiscalYear: { number: 1, startDate: "2026-01-01", endDate: "2026-12-31", entitySize: "MEDIUM" } })).notes[0].body!;
        expect(first).not.toContain("1.4 Simplificaciones");
        expect(first).toContain("primer ejercicio económico");
        expect(computeNotes(base({ indices: new Map() })).notes[0].missing.some((m) => m.includes("índice FACPCE de diciembre de 2025"))).toBe(true);
    });

    it("empresa en funcionamiento: texto neutro o hechos con importes y referencia a la nota de aportes", () => {
        const ok = computeNotes(base()).notes[1].body!;
        expect(ok).toContain("sobre la base de empresa en funcionamiento");
        const r = computeNotes(base({
            totals: { currentAssets: D(100), currentLiabilities: D(900), equity: D(50), result: D(-300) },
            equityClosing: { capital: D(100), contributions: D(750), retained: D(-800) },
            contributions: [{ partner: "Socia Sintética Uno", integratedOn: "2026-06-15", amount: D(500), agreementOn: null, conversionTerms: null }],
        }));
        const gc = r.notes[1].body!;
        expect(gc).toContain("una pérdida del ejercicio de $300,00");
        expect(gc).toContain("un pasivo corriente de $900,00, superior a su activo corriente de $100,00");
        expect(gc).toContain("aportes irrevocables de los socios por $750,00 en moneda de cierre (Nota 6)");
        expect(keys(r)).toContain("6:CONTRIBUTIONS");
        expect(keys(r)).toContain("9:DISTRIBUTION");
    });

    it("aportes: reexpresión por fecha de integración y acuerdo del párr. 504", () => {
        const r = computeNotes(base({
            equityClosing: { capital: D(100), contributions: D(600), retained: D(500) },
            contributions: [
                { partner: "Socia Sintética Uno", integratedOn: "2026-06-15", amount: D(300), agreementOn: "2026-06-10", conversionTerms: "Capitalizar en la próxima reunión de socios" },
                { partner: "Socio Sintético Dos", integratedOn: "2026-06-15", amount: D(100), agreementOn: "2026-06-10", conversionTerms: "Capitalizar en la próxima reunión de socios" },
            ],
        }));
        const c = r.notes.find((n) => n.key === "CONTRIBUTIONS")!.body!;
        expect(c).toContain("El 15/06/2026 Socia Sintética Uno y Socio Sintético Dos integraron aportes irrevocables por $400,00 nominales ($480,00 en moneda de cierre).");
        expect(c).toContain("Mediante acuerdo escrito del 10/06/2026");
        expect(c).toContain("Por cumplir las condiciones del párrafo 504");
        expect(r.notes[0].body).toContain("coeficiente 1,200000");
    });

    it("partes relacionadas, capital, reserva legal y AREA", () => {
        const r = computeNotes(base({
            relatedParties: [{ fullName: "Socia Sintética Uno", cuit: "27000000001", receivables: ZERO, payables: D(250) }],
            equityMoves: { legalReserve: D(20), openingModified: D(-35) },
        }));
        expect(r.notes.find((n) => n.key === "RELATED_PARTIES")!.body).toContain("con Socia Sintética Uno (CUIT 27000000001), una deuda de $250,00");
        const cap = r.notes.find((n) => n.key === "CAPITAL")!.body!;
        expect(cap).toContain("El capital suscripto e integrado es de $100,00, representado por 100 acciones ordinarias de valor nominal $1,00 cada una.");
        expect(cap).toContain("$20,00 en moneda de cierre a la reserva legal");
        expect(r.notes.find((n) => n.key === "AREA")!.body).toContain("disminuyeron en $35,00");
    });

    it("texto ajustado: reemplaza al modelo, marca la versión y las advertencias", () => {
        const r = computeNotes(base({ texts: [
            { noteKey: "SUBSEQUENT", templateVersion: "0.9", body: "No existen hechos posteriores." },
            { noteKey: "AREA", templateVersion: NOTES_MODEL.version, body: "Texto viejo" },
        ] }));
        const s = r.notes.find((n) => n.key === "SUBSEQUENT")!;
        expect(s).toMatchObject({ body: "No existen hechos posteriores.", edited: true, outdated: true, missing: [] });
        expect(s.model).toContain("INFORMACIÓN FALTANTE");
        expect(r.issues.map((i) => i.code)).toEqual(["NOTES_MISSING", "NOTE_OUTDATED", "NOTE_NOT_APPLICABLE"]);
        expect(r.issues.every((i) => i.level === "WARN")).toBe(true);
    });

    it("validación del texto y lectura de faltantes", () => {
        expect(noteBodyInput(null)).toEqual({ ok: true, value: null });
        expect(noteBodyInput("  a\r\nb  ")).toEqual({ ok: true, value: "a\nb" });
        expect(noteBodyInput("   ").ok).toBe(false);
        expect(noteBodyInput("x\u0007").ok).toBe(false);
        expect(noteBodyInput("x".repeat(20001)).ok).toBe(false);
        expect(missingIn("a [INFORMACIÓN FALTANTE: uno] b [INFORMACIÓN FALTANTE: dos]")).toEqual(["uno", "dos"]);
    });
});
