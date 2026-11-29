import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { assignMovement, confirmStatement, generateMonthEntry } from "@/lib/bank-statements/service";
import type { ParsedStatement } from "@/lib/bank-statements/parse";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

/**
 * Pagos y conciliación contra un PostgreSQL 17 LOCAL Y DESCARTABLE
 * (scripts/pg-local-regression.sh), con extractos SINTÉTICOS ya leídos (el
 * lector de PDF se prueba aparte en tests/bank-statements/parse.test.ts).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}

const ORG_A = "org_bank_a", ORG_B = "org_bank_b";
const CLIENT_A = "cli_bank_a", CLIENT_B = "cli_bank_b";
const PROFILE = "00000000-0000-4000-8000-0000000000b1";
const D = (v: string) => new Prisma.Decimal(v);
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };

function statement(movs: [string, string, string, string | null][], opening: string, cvu = "0000003100000000000001"): ParsedStatement {
    let bal = D(opening);
    const movements = movs.map(([date, description, amount, reference], i) => {
        bal = bal.plus(D(amount));
        return { seq: i + 1, date, description, reference, amount: D(amount), balance: bal, page: 1 };
    });
    const inflows = movements.filter((m) => m.amount.isPositive()).reduce((s, m) => s.plus(m.amount), D("0"));
    const outflows = movements.filter((m) => m.amount.isNegative()).reduce((s, m) => s.plus(m.amount), D("0"));
    return { format: "MERCADOPAGO", kind: "WALLET", institution: "Mercado Pago", accountRef: cvu, holderCuit: "20700000010", dateFrom: movements[0]?.date ?? null, dateTo: movements.at(-1)?.date ?? null, opening: D(opening), closing: bal, inflows, outflows, movements, errors: [], warnings: [] };
}

const OCT = statement([
    ["2026-10-01", "Transferencia recibida Juan Desconocido", "1000.00", "1001"],
    ["2026-10-02", "Transferencia enviada Hotel Sintetico SRL", "-400.00", "1002"],
    ["2026-10-03", "Rendimientos", "5.00", "1003"],
    ["2026-10-04", "DEBITO POR DEUDA 123456789", "-50.00", "1004"],
    ["2026-10-05", "Transferencia enviada Hotel Sintetico SRL", "-100.00", "1005"],
], "200.00");

describe.skipIf(!raw)("Pagos y conciliación en PostgreSQL", () => {
    let db: PrismaClient;

    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await db.profile.create({ data: { id: PROFILE, email: "bancos.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA BANCOS A" }, { id: ORG_B, name: "ORG SINTETICA BANCOS B" }] });
        await db.client.createMany({
            data: [
                { id: CLIENT_A, name: "CLIENTE SINTETICO BANCOS", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
                { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
            ],
        });
        // Plan modelo de servicios SIN las cuentas nuevas (1.01.07.01 y 1.01.08.01), como un plan aplicado antes del módulo.
        const plan = chartModelAccounts("SERVICES").filter((a) => a.role !== "INTERNAL_TRANSFER" && a.role !== "SUSPENSE");
        await db.chartAccount.createMany({ data: plan.map((a) => ({ organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        await db.clientCounterparty.create({ data: { id: "cp_hotel", organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: "30711111111", name: "HOTEL SINTETICO SRL", category: "PURCHASES" } });
    }, 60_000);

    afterAll(async () => {
        if (!db) return;
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
        await db.$disconnect();
    });

    it("primer extracto: exige crear la cuenta; luego imputa y graba", async () => {
        await expect(db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "a".repeat(64), parsed: OCT }, {}))).rejects.toBeInstanceOf(ValidationError);
        const r = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "a".repeat(64), parsed: OCT }, { newAccount: { label: "Mercado Pago sintético", chartAccountCode: "1.01.05.01" } }));
        expect([r.inserted, r.skipped, r.replayed]).toEqual([5, 0, false]);
        const movs = await db.bankMovement.findMany({ where: { statementId: r.statementId }, orderBy: { seq: "asc" }, select: { status: true, target: true, counterpartyId: true, accountCode: true, matchSource: true } });
        expect(movs.map((m) => [m.status, m.accountCode, m.matchSource])).toEqual([
            ["CONFIRMED", "1.03.01.01", "DEFAULT"], // cobro sin ficha → Deudores por ventas
            ["SUGGESTED", "2.01.01.01", "NAME"], // nombre de la ficha → sugerencia con su contrapartida
            ["CONFIRMED", "4.02.01.06", "DEFAULT"], // rendimientos
            ["PENDING", null, null], // no reconocido
            ["SUGGESTED", "2.01.01.01", "NAME"],
        ]);
        expect(movs[1]).toMatchObject({ target: "COUNTERPARTY", counterpartyId: "cp_hotel" });
    });

    it("el mismo archivo no se duplica y un extracto superpuesto omite lo ya cargado", async () => {
        const again = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "a".repeat(64), parsed: OCT }, {}));
        expect(again.replayed).toBe(true);
        const overlap = statement([
            ["2026-10-04", "DEBITO POR DEUDA 123456789", "-50.00", "1004"],
            ["2026-10-05", "Transferencia enviada Hotel Sintetico SRL", "-100.00", "1005"],
            ["2026-10-06", "Transferencia recibida Otro Cliente", "300.00", "1006"],
        ], "805.00");
        const r = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "b".repeat(64), parsed: overlap }, {}));
        expect([r.inserted, r.skipped]).toEqual([1, 2]);
        expect(await db.bankMovement.count({ where: { clientId: CLIENT_A } })).toBe(6);
    });

    it("«Recordar» crea la regla y reimputa los movimientos no confirmados", async () => {
        const pending = await db.bankMovement.findFirstOrThrow({ where: { clientId: CLIENT_A, status: "PENDING" }, select: { id: true } });
        const r = await db.$transaction((tx) => assignMovement(tx, scopeA, pending.id, { target: "ACCOUNT", accountCode: "5.04.01.03", remember: true }));
        expect(r.rematched).toBe(0);
        expect(await db.movementRule.count({ where: { clientId: CLIENT_A } })).toBe(1);
        expect(await db.bankMovement.findUniqueOrThrow({ where: { id: pending.id }, select: { status: true, accountCode: true, matchSource: true } })).toEqual({ status: "CONFIRMED", accountCode: "5.04.01.03", matchSource: "RULE" });
        // Confirmar con «Recordar» una transferencia al hotel confirma la otra igual.
        const hotel = await db.bankMovement.findFirstOrThrow({ where: { clientId: CLIENT_A, counterpartyId: "cp_hotel", status: "SUGGESTED" }, select: { id: true } });
        const r2 = await db.$transaction((tx) => assignMovement(tx, scopeA, hotel.id, { target: "COUNTERPARTY", counterpartyId: "cp_hotel", remember: true }));
        expect(r2.rematched).toBe(1);
        expect(await db.bankMovement.count({ where: { clientId: CLIENT_A, counterpartyId: "cp_hotel", status: "CONFIRMED" } })).toBe(2);
    });

    it("asiento del mes: neto al banco, contrapartidas por cuenta y ficha; crea las cuentas nuevas; regenera con el mismo número", async () => {
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A }, select: { id: true } });
        const e1 = await db.$transaction((tx) => generateMonthEntry(tx, scopeA, fa.id, 2026, 10));
        const lines = await db.journalLine.findMany({ where: { entryId: e1.id }, select: { debit: true, credit: true, counterpartyId: true, account: { select: { code: true } } }, orderBy: { position: "asc" } });
        const debit = lines.reduce((s, l) => s.plus(l.debit), D("0"));
        const credit = lines.reduce((s, l) => s.plus(l.credit), D("0"));
        expect(debit.equals(credit)).toBe(true);
        expect(lines[0]).toMatchObject({ account: { code: "1.01.05.01" } });
        expect(lines[0].debit.toFixed(2)).toBe("755.00"); // 1000 − 400 + 5 − 50 − 100 + 300
        expect(lines.find((l) => l.counterpartyId === "cp_hotel")?.debit.toFixed(2)).toBe("500.00");
        expect(await db.chartAccount.count({ where: { clientId: CLIENT_A, role: { in: ["INTERNAL_TRANSFER", "SUSPENSE"] } } })).toBe(2);
        const e2 = await db.$transaction((tx) => generateMonthEntry(tx, scopeA, fa.id, 2026, 10));
        expect([e2.number, e2.replaced]).toEqual([e1.number, true]);
    });

    it("otra organización no ve ni toca los movimientos", async () => {
        const mov = await db.bankMovement.findFirstOrThrow({ where: { clientId: CLIENT_A }, select: { id: true } });
        const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
        await expect(db.$transaction((tx) => assignMovement(tx, scopeB, mov.id, { target: "OWN_TRANSFER", remember: false }))).rejects.toBeInstanceOf(NotFoundError);
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A }, select: { id: true } });
        await expect(db.$transaction((tx) => generateMonthEntry(tx, scopeB, fa.id, 2026, 10))).rejects.toBeInstanceOf(NotFoundError);
    });
});
