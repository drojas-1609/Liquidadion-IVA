import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { effectiveVatPrevious, vatCarry, vatUnloaded } from "@/lib/closed-balances";

// Arrastre de los saldos a favor de IVA del cierre del mes anterior. Datos sintéticos.
const D = (v: string) => new Prisma.Decimal(v);
const summary = { liquidation: { iva: { technicalBalanceInFavor: "129234.21", freeBalanceInFavor: "15410.65" } } };
function db(prior: { status: string; summary?: unknown } | null) {
    const calls: unknown[] = [];
    return {
        calls,
        period: {
            findFirst: async (args: unknown) => {
                calls.push(args);
                return prior && { status: prior.status, liquidationVersions: prior.summary ? [{ summary: prior.summary }] : [] };
            },
        },
    } as unknown as Parameters<typeof vatCarry>[0] & { calls: unknown[] };
}
const scope = { organizationId: "org", clientId: "c", year: 2026, month: 1, status: "OPEN" };
const loaded = { creditProrationMode: "NONE" as const, globalCoefficient: null, turivaIncluded: false, previousTechnicalBalance: D("10"), previousTechnicalBalanceReference: "DJ", previousFreeBalance: D("0"), previousFreeBalanceReference: null };

describe("arrastre de saldos de IVA", () => {
    it("sin carga, el período abierto usa los saldos del cierre de diciembre del año anterior", async () => {
        const d = db({ status: "CLOSED", summary });
        const r = await effectiveVatPrevious(d, scope, null);
        expect(r?.previousTechnicalBalance.toFixed(2)).toBe("129234.21");
        expect(r?.previousFreeBalance.toFixed(2)).toBe("15410.65");
        expect(r?.previousTechnicalBalanceReference).toBe("Arrastre del período 12/2025 cerrado");
        expect(r?.creditProrationMode).toBe("NONE");
        expect((d.calls[0] as { where: unknown }).where).toEqual({ organizationId: "org", clientId: "c", year: 2025, month: 12 });
    });

    it("lo cargado por el estudio no se pisa", async () => {
        expect(await effectiveVatPrevious(db({ status: "CLOSED", summary }), scope, loaded)).toBe(loaded);
    });

    it("un cero con referencia es una carga explícita", () => {
        expect(vatUnloaded({ ...loaded, previousTechnicalBalance: D("0") })).toBe(false);
        expect(vatUnloaded({ ...loaded, previousTechnicalBalance: D("0"), previousTechnicalBalanceReference: null })).toBe(true);
    });

    it("mes anterior abierto o inexistente: no se arrastra nada", async () => {
        expect(await effectiveVatPrevious(db({ status: "OPEN" }), scope, null)).toBeNull();
        expect(await vatCarry(db({ status: "OPEN" }), scope)).toEqual({ status: "OPEN", label: "12/2025" });
        expect(await vatCarry(db(null), scope)).toBeNull();
    });

    it("un período cerrado conserva lo que se liquidó", async () => {
        const d = db({ status: "CLOSED", summary });
        expect(await effectiveVatPrevious(d, { ...scope, status: "CLOSED" }, null)).toBeNull();
        expect(d.calls).toHaveLength(0);
    });

    it("cierre sin saldos a favor: arrastra ceros con referencia", async () => {
        const r = await effectiveVatPrevious(db({ status: "CLOSED", summary: { liquidation: { iva: { technicalBalanceInFavor: "0.00", freeBalanceInFavor: "0.00" } } } }), scope, null);
        expect(r?.previousTechnicalBalance.isZero()).toBe(true);
        expect(r?.previousFreeBalanceReference).toBe("Arrastre del período 12/2025 cerrado");
    });
});
