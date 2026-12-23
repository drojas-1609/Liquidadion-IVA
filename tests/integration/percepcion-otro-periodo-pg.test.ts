import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: "otroperiodo.sintetico@example.invalid", authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { POST as CARRY } from "@/app/api/periods/[id]/carry-perception/route";
import { PATCH as DECIDE } from "@/app/api/periods/[id]/iibb-import/route";
import { DELETE as REMOVE } from "@/app/api/taxes/[id]/route";
import { reconcileInvoicePerceptions, releaseInvoicePerceptions } from "@/lib/invoice-perceptions";
import { buildF5680 } from "@/lib/iibb-export/f5680";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { computeLiquidation } from "@/lib/liquidation-calc";

/** Percepción de IIBB computada en un período posterior, contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const RUN = Date.now().toString(36);
const ORG = `orgop${RUN}`, CLIENT = `cliop${RUN}`, NOV = `novop${RUN}`, DEC = `decop${RUN}`, OTHER = `othop${RUN}`, OTHER_DEC = `odeop${RUN}`;
const PROFILE = crypto.randomUUID();
const D = (v: string) => new Prisma.Decimal(v);
const AGENT = "20700000053";
const json = (method: string, body: unknown) => new Request("http://localhost/x", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!raw)("«Computar en otro período» en PostgreSQL", () => {
    let db: PrismaClient;
    const source = (n: number) => db.taxRecord.findFirstOrThrow({ where: { periodId: NOV, invoiceId: `inv${n}${RUN}` } });
    const carry = async (n: number, target = DEC) => {
        const r = await source(n);
        return CARRY(json("POST", { record: r.id, version: r.updatedAt.toISOString() }), ctx(target));
    };
    const decide = async (id: string, periodId: string, review: string) => {
        const r = await db.taxRecord.findUniqueOrThrow({ where: { id } });
        return DECIDE(json("PATCH", { record: id, version: r.updatedAt.toISOString(), review, evidence: "Motivo sintético" }), ctx(periodId));
    };
    const perceptions = async (periodId: string) => {
        const input = await loadPeriodLiquidationInput(db, { organizationId: ORG, periodId });
        return computeLiquidation(input!).iibb.retentions.toFixed(2);
    };
    const reconcile = (periodId: string) => db.$transaction((tx) => reconcileInvoicePerceptions(tx, { organizationId: ORG, periodId, clientId: CLIENT, profileId: PROFILE }));

    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        H.db.current = db;
        H.sub = PROFILE;
        await db.profile.create({ data: { id: PROFILE, email: `otroperiodo.${RUN}@example.invalid` } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA OTRO PERIODO" } });
        await db.membership.create({ data: { organizationId: ORG, profileId: PROFILE, role: "OWNER" } });
        await db.client.createMany({ data: [
            { id: CLIENT, name: "CLIENTE SINTETICO", cuit: "20700000118", condition: "Responsable Inscripto", organizationId: ORG, iibbRegistration: "LOCAL" },
            { id: OTHER, name: "OTRO SINTETICO", cuit: "20700000126", condition: "Responsable Inscripto", organizationId: ORG },
        ] });
        await db.clientJurisdiction.create({ data: { organizationId: ORG, clientId: CLIENT, jurisdictionCode: "920", isHeadquarters: true } });
        await db.period.createMany({ data: [
            { id: NOV, month: 11, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: DEC, month: 12, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: OTHER_DEC, month: 12, year: 2026, clientId: OTHER, organizationId: ORG },
        ] });
        await db.invoice.createMany({ data: ([[1, 1, "30"], [2, 3, "5"]] as const).map(([n, voucherCode, perc]) => {
            const date = new Date(Date.UTC(2026, 10, 10 + n));
            return {
                id: `inv${n}${RUN}`, periodId: NOV, organizationId: ORG, clientId: CLIENT, category: "PURCHASES" as const, pointOfSale: 6, number: 100 + n, date, voucherDate: date, voucherCode,
                netAmount: D("1000"), vatAmount: D("210"), totalAmount: D("1210").plus(perc), counterpartyDocType: 80, counterpartyDocNumber: AGENT, counterpartyName: "PROVEEDOR SINTETICO",
                taxedNetAmount: D("1000"), totalVatAmount: D("210"), netWithoutVatBreakdownAmount: D("0"), directComputableVatCreditAmount: D("210"), voucherTotalAmount: D("1210").plus(perc), iibbPerceptionAmount: D(perc),
            };
        }) });
        await reconcile(NOV);
    }, 60_000);
    afterAll(async () => { await db?.$disconnect(); });

    it("exige excluirla antes, y no acepta otro cliente ni un período que no sea posterior", async () => {
        expect(await perceptions(NOV)).toBe("25.00");
        expect((await carry(1)).status).toBe(422);
        for (const n of [1, 2]) expect((await decide((await source(n)).id, NOV, "REJECTED")).status).toBe(200);
        expect(await perceptions(NOV)).toBe("0.00");
        expect((await carry(1, OTHER_DEC)).status).toBe(404);
        expect((await carry(1, NOV)).status).toBe(422);
    });

    it("con el período de origen cerrado, computa la factura y la nota de crédito en el destino, con sus datos originales", async () => {
        await db.period.update({ where: { id: NOV }, data: { status: "CLOSED", closedAt: new Date(), closedById: PROFILE } });
        expect((await carry(1)).status).toBe(201);
        expect((await carry(2)).status).toBe(201);
        expect(await perceptions(DEC)).toBe("25.00");
        const rows = await db.taxRecord.findMany({ where: { periodId: DEC }, orderBy: { date: "asc" }, include: { invoice: true } });
        expect(rows.map((r) => [r.amount.toFixed(2), r.review, r.invoiceId, r.jurisdictionCode, r.voucherKind, r.voucherLetter, r.pointOfSale, r.voucherNumber, r.agentCuit])).toEqual([
            ["30.00", "APPROVED", null, "920", "F", "A", "6", "101", AGENT], ["-5.00", "APPROVED", null, "920", "C", "A", "6", "102", AGENT],
        ]);
        const file = buildF5680("percepciones", rows);
        expect(file.problems).toEqual([]);
        expect(file.lines[0]).toContain("11/11/2026");
        // Los comprobantes no se movieron y conciliar el destino no cambia nada.
        expect(await db.invoice.count({ where: { periodId: NOV } })).toBe(2);
        await reconcile(DEC);
        expect(await perceptions(DEC)).toBe("25.00");
    });

    it("no se computa dos veces: ni repetida, ni volviendo a computar, cambiar o liberar la original", async () => {
        expect((await carry(1)).status).toBe(409);
        await db.period.update({ where: { id: NOV }, data: { status: "OPEN", closedAt: null, closedById: null } });
        const original = await source(1);
        expect((await decide(original.id, NOV, "APPROVED")).status).toBe(409);
        await expect(db.$transaction((tx) => releaseInvoicePerceptions(tx, { organizationId: ORG, invoiceId: `inv1${RUN}`, profileId: PROFILE }, { unlinkReported: true }))).rejects.toThrow(/12\/2026/);
        await db.invoice.update({ where: { id: `inv1${RUN}` }, data: { iibbPerceptionAmount: D("31") } });
        await expect(reconcile(NOV)).rejects.toThrow(/12\/2026/);
        await db.invoice.update({ where: { id: `inv1${RUN}` }, data: { iibbPerceptionAmount: D("30") } });
        // La copia conserva el vínculo aunque se revise de nuevo.
        const copy = await db.taxRecord.findFirstOrThrow({ where: { periodId: DEC, voucherNumber: "101" } });
        expect((await decide(copy.id, DEC, "APPROVED")).status).toBe(200);
        expect((await carry(1)).status).toBe(409);
    });

    it("eliminada la copia, la original se puede volver a usar", async () => {
        const copy = await db.taxRecord.findFirstOrThrow({ where: { periodId: DEC, voucherNumber: "101" } });
        const res = await REMOVE(new Request(`http://localhost/x?expectedUpdatedAt=${encodeURIComponent(copy.updatedAt.toISOString())}`, { method: "DELETE" }), ctx(copy.id));
        expect(res.status).toBe(204);
        expect((await decide((await source(1)).id, NOV, "APPROVED")).status).toBe(200);
        expect(await perceptions(NOV)).toBe("30.00");
    });
});
