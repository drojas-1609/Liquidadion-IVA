import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { PUT } from "@/app/api/clients/[id]/vat-reduction/route";
import { computeLiquidation } from "@/lib/liquidation-calc";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { loadPeriodExportData } from "@/lib/vat-export/load";
import { cuit } from "../helpers/libro-iva-synth";

/** Reducción del saldo técnico de IVA (Ley 27.618, art. 12): ficha, cálculo y cierre contra PostgreSQL LOCAL. Datos sintéticos. */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw && !["127.0.0.1", "localhost"].includes(new URL(raw).hostname)) throw Error("sólo PostgreSQL local");
const ORG = "org_red", OTHER = "org_red_b", CLIENT = "c_red", PERIOD = "p_red";
const OWNER = "44f44f44-0000-4000-8000-0000000000a1", ACCOUNTANT = "44f44f44-0000-4000-8000-0000000000a2", FOREIGN = "44f44f44-0000-4000-8000-0000000000b1";
const D = (v: string) => new Prisma.Decimal(v);
const YEAR = new Date().getUTCFullYear();

describe.skipIf(!raw)("reducción del saldo técnico de IVA (PostgreSQL)", () => {
    let db: PrismaClient;
    const put = async (as: string, firstYear: unknown) => {
        H.sub = as;
        return (await PUT(new Request("http://localhost/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstYear }) }), { params: Promise.resolve({ id: CLIENT }) })).status;
    };
    /** Las dos cargas (pantallas y paquete) tienen que dar lo mismo. */
    const reduction = async () => {
        const scope = { organizationId: ORG, periodId: PERIOD };
        const results = [computeLiquidation((await loadPeriodLiquidationInput(db, scope))!), computeLiquidation((await loadPeriodExportData(db, scope))!.calc)];
        const values = results.map((r) => `${r.iva.technicalReductionPercent}:${r.iva.technicalReduction.toFixed(2)}:${r.iva.technicalBalanceArca.toFixed(2)}`);
        expect(values[1]).toBe(values[0]);
        return values[0];
    };

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        await db.organization.createMany({ data: [{ id: ORG, name: "Estudio sintético" }, { id: OTHER, name: "Otro estudio" }] });
        await db.client.create({ data: { id: CLIENT, organizationId: ORG, name: "CLIENTE SINTETICO", cuit: cuit("2070000009"), condition: "Responsable Inscripto" } });
        for (const [id, organizationId, role] of [[OWNER, ORG, "OWNER"], [ACCOUNTANT, ORG, "ACCOUNTANT"], [FOREIGN, OTHER, "OWNER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId, role, clientScope: "ALL" } });
        }
        await db.period.create({ data: { id: PERIOD, clientId: CLIENT, organizationId: ORG, month: 3, year: YEAR } });
        const row = { periodId: PERIOD, organizationId: ORG, clientId: CLIENT, type: "FACTURA A", pointOfSale: 9, date: new Date(Date.UTC(YEAR, 2, 10)) };
        await db.invoice.createMany({ data: [
            { ...row, category: "SALES", number: 1, netAmount: D("4761.90"), vatAmount: D("1000.00"), totalAmount: D("5761.90") },
            { ...row, category: "PURCHASES", number: 2, netAmount: D("2857.14"), vatAmount: D("600.00"), totalAmount: D("3457.14") },
        ] });
    });
    afterAll(async () => { await db?.$disconnect(); });

    it("exige rol, organización y un año válido", async () => {
        expect([await put(ACCOUNTANT, YEAR), await put(FOREIGN, YEAR)]).toEqual([403, 404]);
        for (const wrong of [2021, YEAR + 2, 2026.5, "2026", undefined]) expect(await put(OWNER, wrong)).toBe(422);
        await db.client.update({ where: { id: CLIENT }, data: { condition: "Monotributista" } });
        expect(await put(OWNER, YEAR)).toBe(422);
        await db.client.update({ where: { id: CLIENT }, data: { condition: "Responsable Inscripto" } });
        await expect(db.client.update({ where: { id: CLIENT }, data: { vatReductionFirstYear: 2021 } })).rejects.toThrow();
    });

    it("la ficha cambia el período abierto, queda auditada y no altera la versión del formulario", async () => {
        expect(await reduction()).toBe("0:0.00:400.00");
        const before = (await db.client.findUniqueOrThrow({ where: { id: CLIENT } })).updatedAt;
        expect(await put(OWNER, YEAR)).toBe(200);
        expect(await reduction()).toBe("50:200.00:200.00");
        expect((await db.client.findUniqueOrThrow({ where: { id: CLIENT } })).updatedAt).toEqual(before);
        expect((await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG, action: "client.vat_reduction" } })).metadata).toEqual({ firstYear: YEAR });
        expect(await put(OWNER, YEAR - 1)).toBe(200);
        expect(await reduction()).toBe("30:120.00:280.00");
    });

    it("un período cerrado conserva el porcentaje con que se cerró", async () => {
        const close = (iva: object) => db.periodLiquidationVersion.create({ data: {
            organizationId: ORG, periodId: PERIOD, version: 1, closedAt: new Date(), closedById: OWNER, engineVersion: "prueba", contentHash: "a".repeat(64), summary: { liquidation: { iva } },
        } });
        const version = await close({ technicalReductionPercent: 30 });
        await db.period.update({ where: { id: PERIOD }, data: { status: "CLOSED", closedAt: new Date(), closedById: OWNER } });
        expect(await put(OWNER, null)).toBe(200);
        expect(await reduction()).toBe("30:120.00:280.00");
        // Cerrado antes de que existiera el dato: sigue sin reducción.
        await db.periodLiquidationVersion.update({ where: { id: version.id }, data: { summary: { liquidation: { iva: {} } } } });
        expect(await put(OWNER, YEAR)).toBe(200);
        expect(await reduction()).toBe("0:0.00:400.00");
    });
});
