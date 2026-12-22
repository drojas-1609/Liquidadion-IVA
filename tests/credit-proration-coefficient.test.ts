import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { annualAdjustment, prorationCoefficient } from "@/lib/credit-proration-coefficient";

const D = (v: string) => new Prisma.Decimal(v);
const b = (voucherCode: number | null, taxed: string, ex = "0", wb = "0", count = 1) => ({ voucherCode, taxed: D(taxed), exemptAndNonTaxed: D(ex), withoutBreakdown: D(wb), count });

describe("coeficiente de prorrateo (art. 13)", () => {
    it("gravadas / (gravadas + exentas + no gravadas), con notas de crédito restando", () => {
        // Factura A 1000 gravado + 500 exento; NC A (3) 200 gravado.
        const r = prorationCoefficient([b(1, "1000", "500"), b(3, "200")]);
        expect(r.taxed.toFixed(2)).toBe("800.00");
        expect(r.total.toFixed(2)).toBe("1300.00");
        expect(r.coefficient?.toFixed(10)).toBe("0.6153846154");
    });
    it("con exportaciones o sin ventas no sugiere; avisa lo que queda afuera", () => {
        expect(prorationCoefficient([b(1, "100"), b(19, "50")]).coefficient).toBeNull();
        expect(prorationCoefficient([]).coefficient).toBeNull();
        const r = prorationCoefficient([b(6, "100", "0", "30"), b(null, "0", "0", "0", 2)]);
        expect(r.coefficient?.toString()).toBe("1");
        expect(r.notes).toHaveLength(2);
    });
    it("ajuste anual = coef. anual × base del año − lo computado cada mes", () => {
        const a = annualAdjustment(D("0.5"), [
            { label: "11/2026", base: D("1000"), coefficient: D("0.6") },
            { label: "12/2026", base: D("1000"), coefficient: D("0.5") },
        ]);
        expect([a.annualCredit?.toFixed(2), a.applied?.toFixed(2), a.adjustment?.toFixed(2)]).toEqual(["1000.00", "1100.00", "-100.00"]);
        expect(annualAdjustment(D("0.5"), [{ label: "11/2026", base: D("10"), coefficient: null }]).missing).toEqual(["11/2026"]);
    });
});
