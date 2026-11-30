import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { createFiscalYear, listFiscalYears, loadOpeningLines, saveOpening } from "@/lib/accounting/fiscal-years";
import { counterpartyBalances } from "@/lib/accounting/counterparty-balances";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

/**
 * Ejercicios contables y asiento de apertura contra un PostgreSQL 17 LOCAL Y
 * DESCARTABLE (scripts/pg-local-regression.sh), con datos SINTÉTICOS.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_fy_a", ORG_B = "org_fy_b", CLIENT_A = "cli_fy_a", CLIENT_B = "cli_fy_b";
const PROFILE = "00000000-0000-4000-8000-0000000000b5";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const line = (accountCode: string, debit: string, credit: string, cuit: string | null = null, name: string | null = null) => ({ accountCode, debit: D(debit), credit: D(credit), cuit, name });

describe.skipIf(!raw)("Ejercicios contables y apertura en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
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
        await db.profile.create({ data: { id: PROFILE, email: "ejercicios.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA EJ A" }, { id: ORG_B, name: "ORG SINTETICA EJ B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO EJ", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("crea un primer ejercicio irregular y rechaza uno superpuesto", async () => {
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Primer ejercicio irregular", startDate: "2026-05-07", endDate: "2026-07-31" }))).id;
        await expect(db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Otro", startDate: "2026-07-01", endDate: "2027-06-30" }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Largo", startDate: "2027-08-01", endDate: "2029-08-01" }))).rejects.toBeInstanceOf(ValidationError);
    });

    it("apertura histórica: no graba si no cuadra; graba con ficha nueva y la regraba con el mismo número", async () => {
        await expect(db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", [line("1.01.01.01", "100", "0"), line("3.01.01.01", "0", "90")]))).rejects.toBeInstanceOf(ValidationError);
        const lines = [line("1.01.01.01", "100000", "0"), line("2.01.01.01", "0", "60000", "30711111111", "PROVEEDOR SINTETICO"), line("2.01.01.01", "0", "10000"), line("3.01.01.01", "0", "30000")];
        const r = await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", lines));
        expect(r.createdFichas).toBe(1);
        const e = await db.journalEntry.findUniqueOrThrow({ where: { id: r.id }, select: { kind: true, ledger: true, fiscalYearId: true, date: true } });
        expect([e.kind, e.ledger, e.fiscalYearId, e.date.toISOString().slice(0, 10)]).toEqual(["OPENING", "HISTORIC", fyId, "2026-05-07"]);
        const again = await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", lines));
        expect([again.number, again.replaced, again.createdFichas]).toEqual([r.number, true, 0]);
        const loaded = await loadOpeningLines(db, scopeA, fyId, "HISTORIC");
        expect(loaded.find((l) => l.cuit === "30711111111")?.credit.toFixed(2)).toBe("60000.00");
    });

    it("rechaza cuentas de resultados en la apertura", async () => {
        await expect(db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", [line("5.03.01.04", "10", "0"), line("3.01.01.01", "0", "10")]))).rejects.toBeInstanceOf(ValidationError);
    });

    it("apertura ajustada: libro aparte, no entra en los saldos por ficha (históricos)", async () => {
        const r = await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", [line("1.01.01.01", "150000", "0"), line("2.01.01.01", "0", "90000", "30711111111", "PROVEEDOR SINTETICO"), line("3.01.01.01", "0", "60000")]));
        expect((await db.journalEntry.findUniqueOrThrow({ where: { id: r.id }, select: { ledger: true } })).ledger).toBe("ADJUSTED");
        const bal = await counterpartyBalances(db, { organizationId: ORG_A, clientId: CLIENT_A });
        expect(bal.map((b) => b.balance.toFixed(2))).toEqual(["-60000.00"]); // sólo la histórica
        const [fy] = await listFiscalYears(db, { organizationId: ORG_A, clientId: CLIENT_A });
        expect(Object.keys(fy.openings).sort()).toEqual(["ADJUSTED", "HISTORIC"]);
    });

    it("otra organización no ve ni graba el ejercicio", async () => {
        const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
        await expect(loadOpeningLines(db, scopeB, fyId, "HISTORIC")).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => saveOpening(tx, scopeB, fyId, "HISTORIC", [line("1.01.01.01", "1", "0"), line("3.01.01.01", "0", "1")]))).rejects.toBeInstanceOf(NotFoundError);
        expect(Z.toFixed(0)).toBe("0");
    });
});
