import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { matchPayment, type PaymentCandidate } from "@/lib/card-statements/payments";

const D = (v: string) => new Prisma.Decimal(v);
const st = (ars: string, usd = "0", rate: string | null = null) => ({ id: "s", closeDate: "2026-10-29", dueDate: "2026-11-11", totalArs: D(ars), totalUsd: D(usd), rate: rate ? D(rate) : null });
const p = (id: string, date: string, amount: string): PaymentCandidate => ({ id, date, amount: D(amount), label: "Banco" });

describe("matchPayment", () => {
    it("pago exacto en pesos", () => {
        const r = matchPayment(st("1000.00"), [p("a", "2026-11-10", "1000.00"), p("b", "2026-11-10", "50.00")]);
        expect(r.kind === "PAID" && [r.payments.map((x) => x.id), r.fxDiff.toFixed(2)]).toEqual([["a"], "0.00"]);
    });
    it("pesos y dólares en un pago a otro tipo de cambio: diferencia de cambio", () => {
        // 1000 + U$S 10 al TC del resumen 1500 = 16.000; se pagó 16.200 (TC 1520).
        const r = matchPayment(st("1000.00", "10.00", "1500"), [p("a", "2026-11-11", "16200.00")]);
        expect(r.kind === "PAID" && [r.fxDiff.toFixed(2), r.impliedRate?.toFixed(2)]).toEqual(["200.00", "1520.00"]);
    });
    it("dos pagos: pesos exactos y dólares aparte", () => {
        const r = matchPayment(st("1000.00", "10.00", "1500"), [p("a", "2026-11-05", "1000.00"), p("b", "2026-11-06", "14800.00")]);
        expect(r.kind === "PAID" && [r.payments.map((x) => x.id), r.fxDiff.toFixed(2)]).toEqual([["a", "b"], "-200.00"]);
    });
    it("fuera de la ventana o sin pagos: sin pago; pagos que no coinciden: revisar", () => {
        expect(matchPayment(st("1000.00"), [p("a", "2026-12-30", "1000.00")]).kind).toBe("NONE");
        expect(matchPayment(st("1000.00"), [p("a", "2026-11-10", "400.00")]).kind).toBe("DIFFERENT");
        expect(matchPayment(st("0.00"), []).kind).toBe("NOTHING_DUE");
    });
});
