import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { bulkAssign, listMovementGroups } from "@/lib/bank-statements/bulk";
import { confirmStatement } from "@/lib/bank-statements/service";
import type { ParsedStatement } from "@/lib/bank-statements/parse";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

/** Imputar en lote contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con un extracto SINTÉTICO. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_bulk_a", ORG_B = "org_bulk_b", CLIENT_A = "cli_bulk_a", CLIENT_B = "cli_bulk_b";
const PROFILE = "00000000-0000-4000-8000-0000000000b6";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const D = (v: string) => new Prisma.Decimal(v);

function statement(): ParsedStatement {
    const movs: [string, string, string][] = [
        ["2026-10-02", "DEBITO NETFLIX COM 1111111", "-10.00"],
        ["2026-10-09", "DEBITO NETFLIX COM 2222222", "-10.00"],
        ["2026-10-16", "DEBITO NETFLIX COM 3333333", "-10.00"],
        ["2026-10-20", "Transferencia enviada Comercio Sintetico", "-50.00"],
        ["2026-10-21", "Transferencia enviada Comercio Sintetico", "-70.00"],
    ];
    let bal = D("1000.00");
    const movements = movs.map(([date, description, amount], i) => { bal = bal.plus(D(amount)); return { seq: i + 1, date, description, reference: String(9000 + i), amount: D(amount), balance: bal, page: 1 }; });
    return { format: "BNA", kind: "BANK", institution: "Banco de la Nación Argentina", accountRef: "0110000000000000000001", holderCuit: "20700000010", dateFrom: "2026-10-02", dateTo: "2026-10-21", opening: D("1000.00"), closing: bal, inflows: D("0"), outflows: D("-150.00"), movements, errors: [], warnings: [] };
}

describe.skipIf(!raw)("Imputar en lote en PostgreSQL", () => {
    let db: PrismaClient;
    let faId = "";
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "lote.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA LOTE A" }, { id: ORG_B, name: "ORG SINTETICA LOTE B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO LOTE", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        const r = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "b".repeat(64), parsed: statement() }, { newAccount: { label: "BNA sintético", chartAccountCode: "1.01.02.01" } }));
        faId = r.financialAccountId;
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("agrupa por texto (sin números largos) y dirección", async () => {
        const groups = await listMovementGroups(db, scopeA, faId, "2026-10");
        expect(groups.map((g) => [g.direction, g.count, g.total, g.suggestion?.count ?? 0])).toEqual([["OUT", 3, "-30.00", 0], ["OUT", 2, "-120.00", 2]]);
    });

    it("confirma la sugerencia de un grupo", async () => {
        const g = (await listMovementGroups(db, scopeA, faId, "2026-10")).find((x) => x.count === 2)!;
        const r = await db.$transaction((tx) => bulkAssign(tx, scopeA, { action: "CONFIRM", financialAccountId: faId, ym: "2026-10", key: g.key }));
        expect(r.updated).toBe(2);
    });

    it("imputa el grupo entero con «Recordar»: crea la regla y no quedan para revisar", async () => {
        const g = (await listMovementGroups(db, scopeA, faId, "2026-10"))[0];
        const r = await db.$transaction((tx) => bulkAssign(tx, scopeA, { action: "ASSIGN", financialAccountId: faId, ym: "2026-10", key: g.key, target: "ACCOUNT", accountCode: "5.03.01.05", remember: true }));
        expect(r.updated).toBe(3);
        expect(await db.movementRule.count({ where: { clientId: CLIENT_A, accountCode: "5.03.01.05" } })).toBe(1);
        expect(await db.bankMovement.count({ where: { financialAccountId: faId, status: { not: "CONFIRMED" } } })).toBe(0);
        expect(await listMovementGroups(db, scopeA, faId, "2026-10")).toEqual([]);
        await expect(db.$transaction((tx) => bulkAssign(tx, scopeA, { action: "CONFIRM", financialAccountId: faId, ym: "2026-10", key: g.key }))).rejects.toBeInstanceOf(ValidationError);
    });

    it("otra organización no ve ni toca los grupos", async () => {
        const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
        await expect(listMovementGroups(db, scopeB, faId, "2026-10")).rejects.toBeInstanceOf(NotFoundError);
    });
});
