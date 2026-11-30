import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { confirmCardStatement, generateCardMonthEntry, installmentKeys } from "@/lib/card-statements/service";
import { cardPaymentControl, recordCardFx } from "@/lib/card-statements/payments";
import { confirmStatement, generateMonthEntry } from "@/lib/bank-statements/service";
import type { ParsedCardStatement, CardItem } from "@/lib/card-statements/parse";
import type { ParsedStatement } from "@/lib/bank-statements/parse";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

/**
 * Tarjetas de crédito (Pagos y conciliación, fase 3) contra un PostgreSQL 17
 * LOCAL Y DESCARTABLE (scripts/pg-local-regression.sh), con resúmenes
 * SINTÉTICOS ya leídos (el lector se prueba en tests/card-statements).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}

const ORG_A = "org_card_a", ORG_B = "org_card_b", CLIENT_A = "cli_card_a", CLIENT_B = "cli_card_b";
const PROFILE = "00000000-0000-4000-8000-0000000000b4";
const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };

let seq = 0;
const item = (date: string, description: string, ars: string, over: Partial<CardItem> = {}): CardItem => ({ seq: ++seq, date, description, coupon: null, installment: null, ars: D(ars), usd: Z, kind: "PURCHASE", page: 1, ...over });
function card(close: string, previous: [string, string], payments: [string, string], items: CardItem[], rate: string | null): ParsedCardStatement {
    const ars = items.reduce((s, i) => s.plus(i.ars), D(previous[0]).plus(D(payments[0])));
    const usd = items.reduce((s, i) => s.plus(i.usd), D(previous[1]).plus(D(payments[1])));
    return { format: "CARD_GALICIA", institution: "Banco Galicia", brand: "VISA", accountRef: "0488000001", closeDate: close, dueDate: null, previous: { ars: D(previous[0]), usd: D(previous[1]) }, payments: { ars: D(payments[0]), usd: D(payments[1]) }, total: { ars, usd }, exchangeRate: rate ? D(rate) : null, items, errors: [], warnings: [] };
}
const FERRE = { coupon: "008039", installment: { n: 3, of: 6 }, kind: "INSTALLMENT" as const };
const OCT = card("2026-10-29", ["1000.00", "0.00"], ["-1000.00", "0.00"], [
    item("2026-10-05", "COMERCIO SINTETICO UNO", "500.00"),
    item("2026-08-11", "FERRETERIA SINTETICA SRL", "100.00", FERRE),
    item("2026-10-10", "SERVICIO DIGITAL USD 10,00", "0.00", { usd: D("10.00") }),
    item("2026-10-29", "IVA RG 4240 21%( 100,00)", "21.00", { kind: "TAX" }),
], null);
const NOV = card("2026-11-29", ["621.00", "10.00"], ["-621.00", "-10.00"], [
    item("2026-08-11", "FERRETERIA SINTETICA SRL", "100.00", { ...FERRE, installment: { n: 4, of: 6 } }),
], null);

describe.skipIf(!raw)("Tarjetas de crédito en PostgreSQL", () => {
    let db: PrismaClient;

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
        await db.profile.create({ data: { id: PROFILE, email: "tarjetas.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA TARJETAS A" }, { id: ORG_B, name: "ORG SINTETICA TARJETAS B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO TARJETAS", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        // Plan modelo SIN «cuotas a vencer» (como uno aplicado antes de la fase 3): se crea al generar.
        const plan = chartModelAccounts("SERVICES").filter((a) => a.role !== "CARD_INSTALLMENTS");
        await db.chartAccount.createMany({ data: plan.map((a) => ({ organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        await db.clientCounterparty.create({ data: { id: "cp_card_ferre", organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: "30711111111", name: "FERRETERIA SINTETICA SRL", category: "PURCHASES" } });
    }, 60_000);

    afterAll(async () => {
        if (!db) return;
        await cleanup();
        await db.$disconnect();
    });

    const linesOf = (entryId: string) => db.journalLine.findMany({ where: { entryId }, select: { debit: true, credit: true, counterpartyId: true, account: { select: { code: true, role: true } } } });
    const net = (ls: Awaited<ReturnType<typeof linesOf>>, code: string) => ls.filter((l) => l.account.code === code).reduce((s, l) => s.plus(l.debit).minus(l.credit), Z).toFixed(2);

    it("con dólares exige el tipo de cambio; luego crea la tarjeta e imputa cada ítem", async () => {
        await expect(db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "1".repeat(64), parsed: OCT }, { newAccount: { label: "Visa sintética", chartAccountCode: "2.01.01.03" } }))).rejects.toBeInstanceOf(ValidationError);
        const r = await db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "1".repeat(64), parsed: OCT }, { newAccount: { label: "Visa sintética", chartAccountCode: "2.01.01.03" }, exchangeRate: "1.550,00" }));
        expect([r.inserted, r.replayed]).toEqual([4, false]);
        const st = await db.bankStatement.findUniqueOrThrow({ where: { id: r.statementId }, select: { exchangeRate: true, usdClosing: true, financialAccount: { select: { kind: true, format: true } } } });
        expect([st.exchangeRate?.toFixed(2), st.usdClosing?.toFixed(2), st.financialAccount.kind]).toEqual(["1550.00", "10.00", "CARD"]);
        const movs = await db.bankMovement.findMany({ where: { statementId: r.statementId }, orderBy: { seq: "asc" }, select: { amount: true, usdAmount: true, status: true, target: true, accountCode: true, counterpartyId: true, itemKind: true, installmentNo: true, installmentKey: true } });
        expect(movs.map((m) => [m.amount.toFixed(2), m.usdAmount?.toFixed(2) ?? null, m.status, m.accountCode, m.itemKind, m.installmentNo])).toEqual([
            ["-500.00", null, "SUGGESTED", "2.01.01.01", "PURCHASE", null], // sin ficha → Proveedores para revisar
            ["-100.00", null, "SUGGESTED", "2.01.01.01", "INSTALLMENT", 3], // nombre de la ficha
            ["0.00", "-10.00", "SUGGESTED", "2.01.01.01", "PURCHASE", null],
            ["-21.00", null, "CONFIRMED", "1.04.01.02", "TAX", null], // percepción de IVA
        ]);
        expect(movs[1]).toMatchObject({ target: "COUNTERPARTY", counterpartyId: "cp_card_ferre" });
    });

    it("el mismo archivo no se duplica; otra descarga del mismo resumen tampoco", async () => {
        expect((await db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "1".repeat(64), parsed: OCT }, { exchangeRate: "1550" }))).replayed).toBe(true);
        const again = await db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "2".repeat(64), parsed: OCT }, { exchangeRate: "1550" }));
        expect([again.inserted, again.skipped]).toEqual([0, 4]);
    });

    it("asiento de octubre: cuotas por el total al inicio, dólares al TC y crea «cuotas a vencer»", async () => {
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "CARD" }, select: { id: true } });
        const e = await db.$transaction((tx) => generateCardMonthEntry(tx, scopeA, fa.id, 2026, 10));
        const ls = await linesOf(e.id);
        expect(net(ls, "2.01.01.03")).toBe("-16121.00"); // 500 + 100 + 10×1550 + 21
        expect(net(ls, "2.01.01.04")).toBe("-300.00"); // cuotas 4, 5 y 6
        expect(ls.find((l) => l.counterpartyId === "cp_card_ferre")?.debit.toFixed(2)).toBe("400.00"); // cuotas 3 a 6
        expect(net(ls, "2.01.01.01")).toBe("16400.00"); // 500 + 15.500 (sin ficha) + 400 (ficha)
        expect(net(ls, "1.04.01.02")).toBe("21.00");
        const again = await db.$transaction((tx) => generateCardMonthEntry(tx, scopeA, fa.id, 2026, 10));
        expect([again.number, again.replaced]).toEqual([e.number, true]);
        expect(await db.chartAccount.count({ where: { clientId: CLIENT_A, role: "CARD_INSTALLMENTS", code: "2.01.01.04" } })).toBe(1);
    });

    it("noviembre: la cuota siguiente cancela «cuotas a vencer»", async () => {
        await db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "3".repeat(64), parsed: NOV }, {}));
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "CARD" }, select: { id: true } });
        const e = await db.$transaction((tx) => generateCardMonthEntry(tx, scopeA, fa.id, 2026, 11));
        const ls = await linesOf(e.id);
        expect([net(ls, "2.01.01.04"), net(ls, "2.01.01.03"), ls.length]).toEqual(["100.00", "-100.00", 2]);
    });

    it("el pago de la tarjeta desde el banco cancela la deuda de octubre", async () => {
        const mov = (amount: string, bal: string) => ({ seq: 1, date: "2026-11-10", description: "PAGO TARJETA VISA", reference: "9001", amount: D(amount), balance: D(bal), page: 1 });
        const bank: ParsedStatement = { format: "GALICIA", kind: "BANK", institution: "Banco Galicia", accountRef: "0070000000000000000001", holderCuit: "20700000010", dateFrom: "2026-11-10", dateTo: "2026-11-10", opening: D("20000.00"), closing: D("3879.00"), inflows: Z, outflows: D("-16121.00"), movements: [mov("-16121.00", "3879.00")], errors: [], warnings: [] };
        const r = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "4".repeat(64), parsed: bank }, { newAccount: { label: "Galicia sintético", chartAccountCode: "1.01.02.01" } }));
        const m = await db.bankMovement.findFirstOrThrow({ where: { statementId: r.statementId }, select: { status: true, accountCode: true } });
        expect(m).toEqual({ status: "CONFIRMED", accountCode: "2.01.01.03" });
        const e = await db.$transaction((tx) => generateMonthEntry(tx, scopeA, r.financialAccountId, 2026, 11));
        const all = await db.journalLine.findMany({ where: { organizationId: ORG_A, account: { code: "2.01.01.03" }, entry: { clientId: CLIENT_A } }, select: { debit: true, credit: true } });
        expect(all.reduce((s, l) => s.plus(l.debit).minus(l.credit), Z).toFixed(2)).toBe("-100.00"); // sólo queda la cuota de noviembre
        expect(e.number).toBeGreaterThan(0);
    });

    it("control de pago: el débito del banco paga el resumen de octubre (sin diferencia de cambio)", async () => {
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "CARD" }, select: { id: true } });
        const rows = (await cardPaymentControl(db, { organizationId: ORG_A, clientId: CLIENT_A })).get(fa.id) ?? [];
        const oct = rows.find((r) => r.statement.closeDate === "2026-10-29")!;
        expect(oct.status.kind).toBe("PAID");
        expect(oct.status.kind === "PAID" && oct.status.fxDiff.toFixed(2)).toBe("0.00"); // 621 + U$S 10 × 1550 = 16.121
        expect(rows.find((r) => r.statement.closeDate === "2026-11-29")!.status.kind).toBe("NONE");
        await expect(db.$transaction((tx) => recordCardFx(tx, scopeA, oct.statement.id))).rejects.toBeInstanceOf(ValidationError);
    });

    it("un resumen anterior cargado después avisa qué asientos regenerar; compras iguales en un resumen son planes distintos", async () => {
        const SEP = card("2026-09-29", ["0.00", "0.00"], ["0.00", "0.00"], [
            item("2026-08-11", "FERRETERIA SINTETICA SRL", "100.00", { ...FERRE, installment: { n: 2, of: 6 } }),
            item("2026-09-01", "KIOSCO SINTETICO", "50.00", { installment: { n: 1, of: 3 }, kind: "INSTALLMENT" }),
            item("2026-09-01", "KIOSCO SINTETICO", "50.00", { installment: { n: 1, of: 3 }, kind: "INSTALLMENT" }),
        ], null);
        expect(new Set(installmentKeys(SEP.items)).size).toBe(3);
        const r = await db.$transaction((tx) => confirmCardStatement(tx, scopeA, { sha: "5".repeat(64), parsed: SEP }, {}));
        expect(r.staleMonths).toEqual(["2026-10", "2026-11"]);
        // Al regenerar octubre, la cuota 3 ya no es la primera: va contra cuotas a vencer.
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "CARD" }, select: { id: true } });
        const oct = await db.$transaction((tx) => generateCardMonthEntry(tx, scopeA, fa.id, 2026, 10));
        expect(net(await linesOf(oct.id), "2.01.01.04")).toBe("100.00");
        const sep = await db.$transaction((tx) => generateCardMonthEntry(tx, scopeA, fa.id, 2026, 9));
        expect(net(await linesOf(sep.id), "2.01.01.04")).toBe("-600.00"); // ferretería 4×100 + kioscos 2×(2×50)
    });

    it("otra organización no genera el asiento de la tarjeta", async () => {
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "CARD" }, select: { id: true } });
        await expect(db.$transaction((tx) => generateCardMonthEntry(tx, { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE }, fa.id, 2026, 10))).rejects.toBeInstanceOf(NotFoundError);
    });
});
