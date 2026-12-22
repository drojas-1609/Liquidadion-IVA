import { describe, expect, it } from "vitest";
import { buildIibbPositionInput, iibbPositionChangedFields } from "@/lib/iibb-position-input";

describe("PUT iibb-position: entrada", () => {
    it("acepta los renglones de la DDJJ y la DDJJ presentada; vacíos = 0 / null", () => {
        const r = buildIibbPositionInput({ previousBalance: "754164.22", paymentsOnAccount: "", filedVerifier: " 983689 ", filedDate: "2026-11-18", filedBalanceDgr: "55696.60" });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.data.previousBalance.toFixed(2)).toBe("754164.22");
        expect(r.data.paymentsOnAccount.toFixed(2)).toBe("0.00");
        expect(r.data.filedVerifier).toBe("983689");
        expect(r.data.filedDate?.toISOString().slice(0, 10)).toBe("2026-11-18");
        expect(r.data.filedTaxAmount).toBeNull();
    });

    it("rechaza negativos, campos desconocidos y fechas inválidas, con el campo", () => {
        expect(buildIibbPositionInput({ previousBalance: "-1" })).toMatchObject({ ok: false, field: "previousBalance" });
        expect(buildIibbPositionInput({ foo: 1 })).toMatchObject({ ok: false, field: "foo" });
        expect(buildIibbPositionInput({ filedDate: "2026-02-30" })).toMatchObject({ ok: false, field: "filedDate" });
    });

    it("observación de la DDJJ presentada: admite saltos de línea, recorta y limita a 1000", () => {
        const r = buildIibbPositionInput({ filedNote: "  No se incluyeron dos FC T del 30/11.\r\nNo se rectifica.  " });
        expect(r.ok && r.data.filedNote).toBe("No se incluyeron dos FC T del 30/11.\nNo se rectifica.");
        expect(buildIibbPositionInput({ filedNote: "x".repeat(1001) })).toMatchObject({ ok: false, field: "filedNote" });
        expect(buildIibbPositionInput({ filedNote: "a\u0007b" })).toMatchObject({ ok: false, field: "filedNote" });
        const a = buildIibbPositionInput({ filedNote: "uno" }), b = buildIibbPositionInput({ filedNote: "dos" });
        if (!a.ok || !b.ok) throw new Error();
        expect(iibbPositionChangedFields(a.data, b.data)).toEqual(["filedNote"]);
    });

    it("sin cambios respecto de lo guardado: no hay campos modificados", () => {
        const a = buildIibbPositionInput({ previousBalance: "10" });
        if (!a.ok) throw new Error();
        expect(iibbPositionChangedFields(a.data, a.data)).toEqual([]);
        const empty = buildIibbPositionInput({});
        if (!empty.ok) throw new Error();
        expect(iibbPositionChangedFields(null, empty.data)).toEqual([]);
        expect(iibbPositionChangedFields(null, a.data)).toEqual(["previousBalance"]);
    });
});
