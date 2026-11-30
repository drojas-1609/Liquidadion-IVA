import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { reconciliationReport } from "@/lib/bank-statements/reconciliation-report";
import { confirmStatement, generateMonthEntry } from "@/lib/bank-statements/service";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import type { ParsedStatement } from "@/lib/bank-statements/parse";
import { chartModelAccounts } from "@/lib/accounting/chart-models";

/** Reporte de conciliación contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_recon_a", CLIENT = "cli_recon_a", PROFILE = "00000000-0000-4000-8000-0000000000b7";
const scope = { organizationId: ORG, clientId: CLIENT, profileId: PROFILE };
const D = (v: string) => new Prisma.Decimal(v);

function statement(): ParsedStatement {
    const movs: [string, string, string][] = [["2026-10-03", "Rendimientos", "5.00"], ["2026-10-10", "COMISION MANTENIMIENTO CUENTA", "-15.00"]];
    let bal = D("1000.00");
    const movements = movs.map(([date, description, amount], i) => { bal = bal.plus(D(amount)); return { seq: i + 1, date, description, reference: String(7000 + i), amount: D(amount), balance: bal, page: 1 }; });
    return { format: "BNA", kind: "BANK", institution: "Banco de la Nación Argentina", accountRef: "0110000000000000000077", holderCuit: "20700000010", dateFrom: "2026-10-03", dateTo: "2026-10-10", opening: D("1000.00"), closing: bal, inflows: D("5.00"), outflows: D("-15.00"), movements, errors: [], warnings: [] };
}

describe.skipIf(!raw)("Reporte de conciliación en PostgreSQL", () => {
    let db: PrismaClient;
    let faId = "";
    async function cleanup() {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "reporte.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA REPORTE" } });
        await db.client.create({ data: { id: CLIENT, name: "CLIENTE SINTETICO REPORTE", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG } });
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG, clientId: CLIENT, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        faId = (await db.$transaction((tx) => confirmStatement(tx, scope, { sha: "c".repeat(64), parsed: statement() }, { newAccount: { label: "BNA sintético", chartAccountCode: "1.01.02.01" } }))).financialAccountId;
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("sin apertura ni asiento del mes: diferencia por el saldo inicial y el asiento faltante", async () => {
        const [row] = await reconciliationReport(db, scope, "2026-10");
        expect([row.chartAccountCode, row.statementBalance?.toFixed(2), row.ledgerBalance.toFixed(2), row.difference?.toFixed(2)]).toEqual(["1.01.02.01", "990.00", "0.00", "990.00"]);
        expect(row.hints.join(" ")).toMatch(/asiento del mes/);
        expect(row.hints.join(" ")).toMatch(/apertura/);
    });

    it("con apertura y asiento del mes, el saldo contable coincide con el extracto", async () => {
        const fy = await db.$transaction((tx) => createFiscalYear(tx, scope, { name: "Ejercicio 2026", startDate: "2026-01-01", endDate: "2026-12-31" }));
        await db.$transaction((tx) => saveOpening(tx, scope, fy.id, "HISTORIC", [
            { accountCode: "1.01.02.01", debit: D("1000.00"), credit: D("0"), cuit: null, name: null },
            { accountCode: "3.01.01.01", debit: D("0"), credit: D("1000.00"), cuit: null, name: null },
        ]));
        await db.$transaction((tx) => generateMonthEntry(tx, scope, faId, 2026, 10));
        const [row] = await reconciliationReport(db, scope, "2026-10");
        expect([row.statementBalance?.toFixed(2), row.ledgerBalance.toFixed(2), row.difference?.toFixed(2)]).toEqual(["990.00", "990.00", "0.00"]);
        expect(row.accounts[0].entryNumber).not.toBeNull();
    });

    it("con apertura que no incluye la cuenta, lo avisa", async () => {
        const fy = await db.fiscalYear.findFirstOrThrow({ where: { clientId: CLIENT }, select: { id: true } });
        await db.$transaction((tx) => saveOpening(tx, scope, fy.id, "HISTORIC", [
            { accountCode: "1.01.01.01", debit: D("1000.00"), credit: D("0"), cuit: null, name: null },
            { accountCode: "3.01.01.01", debit: D("0"), credit: D("1000.00"), cuit: null, name: null },
        ]));
        const [row] = await reconciliationReport(db, scope, "2026-10");
        expect(row.difference?.toFixed(2)).toBe("1000.00");
        expect(row.hints.join(" ")).toMatch(/no tiene saldo inicial para esta cuenta/);
    });
});
