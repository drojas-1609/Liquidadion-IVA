import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createFiscalYear } from "@/lib/accounting/fiscal-years";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { acceptAdjustment, deleteAdjustment, loadAdjustments, proposeAdjustment, rejectAdjustment, reopenAdjustment } from "@/lib/eecc/adjustments-service";

/** EECC · etapa E7a (correcciones del auditor) contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_adj_a", ORG_B = "org_adj_b", CLIENT_A = "cli_adj_a", CLIENT_B = "cli_adj_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e7";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };

describe.skipIf(!raw)("EECC E7a · correcciones del auditor en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
    const acc: Record<string, string> = {};
    const body = (amount: string) => ({ description: "Provisión omitida", lines: [{ accountId: acc.gasto, debit: amount, credit: "" }, { accountId: acc.deuda, debit: "", credit: amount }] });
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "adj.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA ADJ A" }, { id: ORG_B, name: "ORG SINTETICA ADJ B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO ADJ", cuit: "20700000053", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000061", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        acc.gasto = (await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: "5.02.01.01", name: "Impuesto a las ganancias", imputable: true }, select: { id: true } })).id;
        acc.deuda = (await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: "2.01.03.01", name: "Impuesto a pagar", imputable: true }, select: { id: true } })).id;
        acc.other = (await db.chartAccount.create({ data: { organizationId: ORG_B, clientId: CLIENT_B, code: "2.01.03.01", name: "Otra org", imputable: true }, select: { id: true } })).id;
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1995", startDate: "1995-01-01", endDate: "1995-03-31" }))).id;
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("propone, acepta (asiento al cierre), reabre (borra el asiento) y rechaza con motivo", async () => {
        const p = await db.$transaction((tx) => proposeAdjustment(tx, scopeA, fyId, body("1000")));
        expect(p.number).toBe(1);
        expect((await db.$transaction((tx) => loadAdjustments(tx, scopeA, fyId))).pending).toBe(1);

        const a = await db.$transaction((tx) => acceptAdjustment(tx, scopeA, fyId, p.id));
        const entry = await db.journalEntry.findFirst({ where: { organizationId: ORG_A, sourceKey: `AUD:${p.id}` }, include: { lines: true } });
        expect([entry?.number, entry?.kind, entry?.date.toISOString().slice(0, 10), entry?.fiscalYearId]).toEqual([a.entryNumber, "AUDIT_ADJUSTMENT", "1995-03-31", fyId]);
        expect(entry?.lines.map((l) => [l.debit.toFixed(2), l.credit.toFixed(2)]).sort()).toEqual([["0.00", "1000.00"], ["1000.00", "0.00"]]);
        await expect(db.$transaction((tx) => acceptAdjustment(tx, scopeA, fyId, p.id))).rejects.toBeInstanceOf(ConflictError);

        await db.$transaction((tx) => reopenAdjustment(tx, scopeA, fyId, p.id));
        expect(await db.journalEntry.count({ where: { organizationId: ORG_A, sourceKey: `AUD:${p.id}` } })).toBe(0);

        await expect(db.$transaction((tx) => rejectAdjustment(tx, scopeA, fyId, p.id, ""))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => rejectAdjustment(tx, scopeA, fyId, p.id, "No es significativa"));
        const v = await db.$transaction((tx) => loadAdjustments(tx, scopeA, fyId));
        expect([v.pending, v.items[0].status, v.items[0].decisionNote]).toEqual([0, "REJECTED", "No es significativa"]);
        await expect(db.$transaction((tx) => deleteAdjustment(tx, scopeA, fyId, p.id))).rejects.toBeInstanceOf(ConflictError);
        expect(await db.auditLog.count({ where: { organizationId: ORG_A, action: { startsWith: "eecc.adjustment_" } } })).toBe(4);
    });

    it("cuentas de otra organización y ejercicios ajenos no pasan", async () => {
        await expect(db.$transaction((tx) => proposeAdjustment(tx, scopeA, fyId, { description: "Cruce", lines: [{ accountId: acc.gasto, debit: "1", credit: "" }, { accountId: acc.other, debit: "", credit: "1" }] }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => loadAdjustments(tx, { organizationId: ORG_B, clientId: CLIENT_B }, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => proposeAdjustment(tx, scopeB, fyId, body("1")))).rejects.toBeInstanceOf(NotFoundError);
    });

    it("con el ejercicio emitido no se cargan correcciones", async () => {
        await db.fiscalYear.update({ where: { id: fyId }, data: { eeccIssuedAt: new Date() } });
        try {
            await expect(db.$transaction((tx) => proposeAdjustment(tx, scopeA, fyId, body("5")))).rejects.toBeInstanceOf(ConflictError);
            expect((await db.$transaction((tx) => loadAdjustments(tx, scopeA, fyId))).fiscalYear.editable).toBe(false);
        } finally { await db.fiscalYear.update({ where: { id: fyId }, data: { eeccIssuedAt: null } }); }
    });
});
