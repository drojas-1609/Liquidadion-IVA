import { describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import { vatReductionEvidence, vatReductionPercent } from "@/lib/vat-reduction";
import { computeLiquidation } from "@/lib/liquidation-calc";
import { effectiveVatReduction } from "@/lib/closed-balances";
import { serializeLiquidation } from "@/lib/serializers";

const D = (v: string) => new Prisma.Decimal(v);
const row = (category: "SALES" | "PURCHASES", vat: string) => ({ category, netAmount: D("0"), vatAmount: D(vat), totalAmount: D(vat) });
const iva = (debit: string, credit: string, percent: number, previous = "0") => computeLiquidation({
    client: { defaultIibbRate: D("0") }, invoices: [row("SALES", debit), row("PURCHASES", credit)], taxRecords: [], vatReductionPercent: percent,
    vatSettings: { creditProrationMode: "NONE", globalCoefficient: null, previousTechnicalBalance: D(previous) },
});
const amounts = (r: ReturnType<typeof iva>) => [r.iva.technicalReduction, r.iva.technicalBalanceArca, r.iva.technicalBalanceInFavor].map((d) => d.toFixed(2));

describe("reducción del saldo técnico de IVA (Ley 27.618, art. 12)", () => {
    it("50, 30 y 10 % en los tres años; antes, después o sin dato, nada", () => {
        expect([2025, 2026, 2027, 2028, 2029].map((y) => vatReductionPercent(2026, y))).toEqual([0, 50, 30, 10, 0]);
        expect(vatReductionPercent(null, 2026)).toBe(0);
    });

    it("se calcula sobre débito − crédito, antes del saldo anterior, y redondea al centavo", () => {
        expect(amounts(iva("1000.00", "400.00", 50))).toEqual(["300.00", "300.00", "0.00"]);
        // ARCA: saldo a favor = anterior − (débito − crédito) + reducción.
        expect(amounts(iva("1000.49", "900.00", 50, "500.00"))).toEqual(["50.25", "0.00", "449.76"]);
    });

    it("con crédito mayor o igual al débito no reduce", () => {
        expect(amounts(iva("400.00", "1000.00", 50))).toEqual(["0.00", "0.00", "600.00"]);
        expect(amounts(iva("400.00", "400.00", 50))).toEqual(["0.00", "0.00", "0.00"]);
    });

    it("sin beneficio, el resultado guardado no cambia de forma", () => {
        expect(serializeLiquidation(iva("1000.00", "400.00", 0)).iva).not.toHaveProperty("technicalReduction");
        expect(serializeLiquidation(iva("1000.00", "400.00", 30)).iva).toMatchObject({ technicalReductionPercent: 30, technicalReduction: "180.00" });
    });

    it("un período abierto usa la ficha; uno cerrado conserva lo que se liquidó al cerrar", async () => {
        const db = (summary: unknown) => ({ period: { findFirst: async () => ({ liquidationVersions: [{ summary }] }) } }) as unknown as PrismaClient;
        const scope = { organizationId: "o", periodId: "p", year: 2026 };
        expect(await effectiveVatReduction(db(null), { ...scope, status: "OPEN" }, 2026)).toBe(50);
        expect(await effectiveVatReduction(db({ liquidation: { iva: {} } }), { ...scope, status: "CLOSED" }, 2026)).toBe(0);
        expect(await effectiveVatReduction(db({ liquidation: { iva: { technicalReductionPercent: 50 } } }), { ...scope, status: "CLOSED" }, null)).toBe(50);
    });

    describe("lo que informa ARCA", () => {
        const person = (o: { code?: string; vat?: string; self?: string }) => ({
            taxes: [
                ...(o.vat ? [{ id: "30", description: "IVA", status: "AC", period: o.vat }] : []),
                ...(o.self ? [{ id: "308", description: "APORTES SEG.SOCIAL AUTONOMOS", status: "AC", period: o.self }] : []),
            ],
            characterizations: o.code ? [{ id: o.code, description: "SINTETICA", period: "20250610", requestedOn: null }] : [],
        });
        it("con la caracterización 519 sugiere el año siguiente al alta en IVA", () => {
            expect(vatReductionEvidence(person({ code: "519", vat: "202506", self: "202506" }))).toEqual({
                characterized: true, characterizedSince: "06/2025", vatSince: "06/2025", selfEmployedSince: "06/2025", conflict: false, characterizations: ["519 SINTETICA"], suggestedYear: 2026,
            });
        });
        it("sin 519 orienta por la fecha de alta, sin darlo por otorgado; sin alta en IVA o con altas de años distintos no sugiere", () => {
            expect(vatReductionEvidence(person({ code: "518", vat: "202506" }))).toMatchObject({ characterized: false, characterizations: ["518 SINTETICA"], suggestedYear: 2026 });
            expect(vatReductionEvidence(person({ vat: "201005" })).suggestedYear).toBeNull();
            expect(vatReductionEvidence(person({ code: "519", self: "202506" })).suggestedYear).toBeNull();
            expect(vatReductionEvidence(person({ code: "519", vat: "202506", self: "201901" }))).toMatchObject({ conflict: true, suggestedYear: null });
        });
    });
});
