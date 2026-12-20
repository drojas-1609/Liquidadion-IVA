import { describe, it, expect } from "vitest";
import { AdjustmentInputError, adjustmentDraft, adjustmentSourceKey, parseAdjustmentInput, pendingAdjustmentsMessage } from "@/lib/eecc/adjustments";

const ok = { description: "Provisión de Ganancias omitida", lines: [{ accountId: "a1", debit: "1500,50", credit: "" }, { accountId: "a2", debit: "", credit: 1500.5, memo: "Impuesto a pagar" }] };

describe("EECC E7a · hoja de correcciones del auditor (lógica pura)", () => {
    it("normaliza importes y leyendas de un asiento que cuadra", () => {
        expect(parseAdjustmentInput(ok)).toEqual({
            description: "Provisión de Ganancias omitida",
            lines: [{ accountId: "a1", debit: "1500.50", credit: "0.00", memo: "" }, { accountId: "a2", debit: "0.00", credit: "1500.50", memo: "Impuesto a pagar" }],
        });
    });

    it("rechaza lo que no es un asiento válido", () => {
        const bad = (raw: unknown, field: string) => {
            try { parseAdjustmentInput(raw); } catch (e) { expect(e).toBeInstanceOf(AdjustmentInputError); expect((e as AdjustmentInputError).field).toBe(field); return; }
            throw new Error("debía fallar");
        };
        bad({ ...ok, description: "x" }, "description");
        bad({ ...ok, lines: [ok.lines[0]] }, "lines");
        bad({ ...ok, lines: [ok.lines[0], { accountId: "a2", debit: "", credit: "1000" }] }, "lines");
        bad({ ...ok, lines: [{ accountId: "a1", debit: "10", credit: "10" }, ok.lines[1]] }, "lines.0");
        bad({ ...ok, lines: [{ accountId: "a1", debit: "-10", credit: "" }, ok.lines[1]] }, "lines.0");
        bad({ ...ok, lines: [{ accountId: "", debit: "10", credit: "" }, ok.lines[1]] }, "lines.0");
    });

    it("arma el asiento al cierre con la clase propia y la leyenda por defecto", () => {
        const v = parseAdjustmentInput(ok);
        const d = adjustmentDraft({ number: 3, ...v }, "1995-03-31");
        expect([d.kind, d.date, d.description]).toEqual(["AUDIT_ADJUSTMENT", "1995-03-31", "Corrección del auditor N° 3: Provisión de Ganancias omitida"]);
        expect(d.lines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2), l.memo])).toEqual([["a1", "1500.50", "0.00", "Provisión de Ganancias omitida"], ["a2", "0.00", "1500.50", "Impuesto a pagar"]]);
        expect(adjustmentSourceKey("x")).toBe("AUD:x");
    });

    it("las propuestas pendientes bloquean; sin pendientes, nada", () => {
        expect(pendingAdjustmentsMessage(0)).toBeNull();
        expect(pendingAdjustmentsMessage(1)).toMatch(/1 corrección/);
        expect(pendingAdjustmentsMessage(2)).toMatch(/2 correcciones/);
    });
});
