import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { buildBookEntry } from "@/lib/accounting/journal-books-service";
import { counterpartyBalances } from "@/lib/accounting/counterparty-balances";
import { assignMovement, confirmStatement, generateMonthEntry } from "@/lib/bank-statements/service";
import type { ParsedStatement } from "@/lib/bank-statements/parse";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { computeLiquidation } from "@/lib/liquidation-calc";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { NotFoundError } from "@/lib/auth/errors";

/**
 * Libro de compras y de ventas por ficha (fase 2 de conciliación) contra un
 * PostgreSQL 17 LOCAL Y DESCARTABLE (scripts/pg-local-regression.sh), con
 * comprobantes SINTÉTICOS: el IVA del asiento coincide con la liquidación,
 * regenerar conserva el número, y un pago conciliado en la fase 1 cancela el
 * saldo del proveedor en el mayor por ficha.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}

const ORG_A = "org_books_a", ORG_B = "org_books_b";
const CLIENT_A = "cli_books_a", CLIENT_B = "cli_books_b";
const PERIOD = "per_books_oct";
const PROFILE = "00000000-0000-4000-8000-0000000000b2";
const D = (v: string) => new Prisma.Decimal(v);
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const PROV_CUIT = "30711111111", CLI_CUIT = "20111111112";

type Inv = Prisma.InvoiceCreateManyInput;
function invoice(id: string, category: "PURCHASES" | "SALES", code: number, number: number, doc: string, name: string, net: string, vat: string, extra: Partial<Inv> = {}): Inv {
    const total = D(net).plus(D(vat)).plus(D((extra.iibbPerceptionAmount as string | undefined) ?? "0")).toFixed(2);
    const date = new Date(Date.UTC(2026, 9, 10 + number));
    return {
        id, periodId: PERIOD, organizationId: ORG_A, clientId: CLIENT_A, category, pointOfSale: 7, number, date,
        netAmount: D(net), vatAmount: D(vat), totalAmount: D(total),
        voucherCode: code, voucherDate: date, counterpartyDocType: 80, counterpartyDocNumber: doc, counterpartyName: name,
        taxedNetAmount: D(net), totalVatAmount: D(vat), netWithoutVatBreakdownAmount: D("0"), voucherTotalAmount: D(total),
        directComputableVatCreditAmount: category === "PURCHASES" ? D(vat) : D("0"),
        grossIncomeTaxBaseAmount: category === "SALES" ? D(net) : null,
        ...extra,
    };
}

function statement(movs: [string, string, string, string][], opening: string): ParsedStatement {
    let bal = D(opening);
    const movements = movs.map(([date, description, amount, reference], i) => {
        bal = bal.plus(D(amount));
        return { seq: i + 1, date, description, reference, amount: D(amount), balance: bal, page: 1 };
    });
    const inflows = movements.filter((m) => m.amount.isPositive()).reduce((s, m) => s.plus(m.amount), D("0"));
    const outflows = movements.filter((m) => m.amount.isNegative()).reduce((s, m) => s.plus(m.amount), D("0"));
    return { format: "MERCADOPAGO", kind: "WALLET", institution: "Mercado Pago", accountRef: "0000003100000000000009", holderCuit: "20700000010", dateFrom: movements[0].date, dateTo: movements.at(-1)!.date, opening: D(opening), closing: bal, inflows, outflows, movements, errors: [], warnings: [] };
}

describe.skipIf(!raw)("Libro de compras y ventas por ficha en PostgreSQL", () => {
    let db: PrismaClient;
    let purchasesNumber = 0;

    /** Borra sólo las filas sintéticas de esta prueba (también los restos de una corrida interrumpida). */
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.invoiceVatLine.deleteMany({ where: { organizationId: org } });
            await db.invoice.deleteMany({ where: { organizationId: org } });
            await db.period.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }

    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "libros.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA LIBROS A" }, { id: ORG_B, name: "ORG SINTETICA LIBROS B" }] });
        await db.client.createMany({
            data: [
                { id: CLIENT_A, name: "CLIENTE SINTETICO LIBROS", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
                { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
            ],
        });
        const plan = chartModelAccounts("SERVICES");
        await db.chartAccount.createMany({ data: plan.map((a) => ({ organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        await db.clientCounterparty.createMany({
            data: [
                { id: "cp_books_prov", organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: PROV_CUIT, name: "PROVEEDOR SINTETICO SRL", category: "PURCHASES" },
                { id: "cp_books_cli", organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: CLI_CUIT, name: "CLIENTE FINAL SINTETICO", category: "SALES" },
            ],
        });
        await db.period.create({ data: { id: PERIOD, month: 10, year: 2026, clientId: CLIENT_A, organizationId: ORG_A } });
        await db.invoice.createMany({
            data: [
                invoice("inv_books_1", "PURCHASES", 1, 1, PROV_CUIT, "PROVEEDOR SINTETICO SRL", "1000.00", "210.00", { purchaseAccount: "5.03.01.09 Tasas municipales" }),
                invoice("inv_books_2", "PURCHASES", 3, 2, PROV_CUIT, "PROVEEDOR SINTETICO SRL", "100.00", "21.00"), // nota de crédito: resta
                invoice("inv_books_3", "PURCHASES", 1, 3, "30722222220", "OTRO PROVEEDOR SIN FICHA", "500.00", "105.00"),
                // Modelada a medias (sin neto sin discriminar): la liquidación y el libro la toman como heredada.
                invoice("inv_books_5", "PURCHASES", 1, 5, PROV_CUIT, "PROVEEDOR SINTETICO SRL", "200.00", "42.00", { netWithoutVatBreakdownAmount: null }),
                invoice("inv_books_4", "SALES", 1, 4, CLI_CUIT, "CLIENTE FINAL SINTETICO", "2000.00", "420.00", { iibbPerceptionAmount: D("30.00") }),
            ],
        });
        await db.invoiceVatLine.createMany({
            data: [
                { organizationId: ORG_A, invoiceId: "inv_books_1", vatRateCode: 5, netAmount: D("1000.00"), vatAmount: D("210.00"), creditAllocation: "DIRECT_COMPUTABLE", computableVatAmount: D("210.00") },
                { organizationId: ORG_A, invoiceId: "inv_books_2", vatRateCode: 5, netAmount: D("100.00"), vatAmount: D("21.00"), creditAllocation: "DIRECT_COMPUTABLE", computableVatAmount: D("21.00") },
                { organizationId: ORG_A, invoiceId: "inv_books_3", vatRateCode: 5, netAmount: D("500.00"), vatAmount: D("105.00"), creditAllocation: "DIRECT_COMPUTABLE", computableVatAmount: D("105.00") },
                { organizationId: ORG_A, invoiceId: "inv_books_4", vatRateCode: 5, netAmount: D("2000.00"), vatAmount: D("420.00"), creditAllocation: "NOT_APPLICABLE" },
            ],
        });
    }, 60_000);

    afterAll(async () => {
        if (!db) return;
        await cleanup();
        await db.$disconnect();
    });

    const linesOf = (entryId: string) => db.journalLine.findMany({ where: { entryId }, select: { debit: true, credit: true, counterpartyId: true, account: { select: { code: true, role: true } } } });

    it("libro de compras: cuadra, IVA crédito = liquidación, Proveedores por ficha; regenerar conserva el número", async () => {
        const r = await db.$transaction((tx) => buildBookEntry(tx, scopeA, PERIOD, "PURCHASES_BOOK", { save: true }));
        expect(r.saved).not.toBeNull();
        const entry = await db.journalEntry.findUniqueOrThrow({ where: { id: r.saved!.id }, select: { kind: true, sourceKey: true, periodId: true, date: true } });
        expect(entry).toMatchObject({ kind: "PURCHASES_BOOK", sourceKey: `BOOK:PURCHASES:${PERIOD}`, periodId: PERIOD });
        expect(entry.date.toISOString().slice(0, 10)).toBe("2026-10-31");

        const lines = await linesOf(r.saved!.id);
        const debit = lines.reduce((s, l) => s.plus(l.debit), D("0"));
        const credit = lines.reduce((s, l) => s.plus(l.credit), D("0"));
        expect(debit.equals(credit)).toBe(true);

        const liq = computeLiquidation((await loadPeriodLiquidationInput(db, { organizationId: ORG_A, periodId: PERIOD }))!);
        const vatCredit = lines.filter((l) => l.account.role === "VAT_CREDIT").reduce((s, l) => s.plus(l.debit).minus(l.credit), D("0"));
        expect(vatCredit.toFixed(2)).toBe(new Prisma.Decimal(liq.iva.creditPurchases).toFixed(2));
        expect(vatCredit.toFixed(2)).toBe("336.00"); // 210 − 21 + 105 + 42

        const prov = lines.find((l) => l.counterpartyId === "cp_books_prov");
        expect(prov?.credit.toFixed(2)).toBe("1331.00"); // 1210 − 121 + 242
        expect(lines.find((l) => l.counterpartyId === null && l.account.role === "SUPPLIERS")?.credit.toFixed(2)).toBe("605.00"); // sin ficha: línea general
        expect(lines.find((l) => l.account.code === "5.03.01.09")?.debit.toFixed(2)).toBe("1000.00"); // cuenta del comprobante
        expect(r.warnings.some((w) => w.includes("sin ficha"))).toBe(true);
        purchasesNumber = r.saved!.number;

        const again = await db.$transaction((tx) => buildBookEntry(tx, scopeA, PERIOD, "PURCHASES_BOOK", { save: true }));
        expect([again.saved!.number, again.saved!.replaced]).toEqual([purchasesNumber, true]);
        expect(await db.journalEntry.count({ where: { clientId: CLIENT_A, kind: "PURCHASES_BOOK" } })).toBe(1);
    });

    it("libro de ventas: IVA débito = liquidación y percepciones a «Retenciones y percepciones a depositar»", async () => {
        const r = await db.$transaction((tx) => buildBookEntry(tx, scopeA, PERIOD, "SALES_BOOK", { save: true }));
        expect(r.saved!.number).not.toBe(purchasesNumber);
        const lines = await linesOf(r.saved!.id);
        const liq = computeLiquidation((await loadPeriodLiquidationInput(db, { organizationId: ORG_A, periodId: PERIOD }))!);
        const vatDebit = lines.filter((l) => l.account.role === "VAT_DEBIT").reduce((s, l) => s.plus(l.credit).minus(l.debit), D("0"));
        expect(vatDebit.toFixed(2)).toBe(new Prisma.Decimal(liq.iva.debit).toFixed(2));
        expect(lines.find((l) => l.counterpartyId === "cp_books_cli")?.debit.toFixed(2)).toBe("2450.00");
        expect(lines.find((l) => l.account.code === "2.04.03.02")?.credit.toFixed(2)).toBe("30.00");
    });

    it("un pago conciliado en la fase 1 cancela el saldo del proveedor en el mayor por ficha", async () => {
        const before = await counterpartyBalances(db, { organizationId: ORG_A, clientId: CLIENT_A });
        expect(before.find((b) => b.counterpartyId === "cp_books_prov")?.balance.toFixed(2)).toBe("-1331.00");
        expect(before.find((b) => b.counterpartyId === "cp_books_cli")?.balance.toFixed(2)).toBe("2450.00");

        const st = statement([["2026-10-28", "Transferencia enviada Proveedor Sintetico SRL", "-1331.00", "9001"]], "5000.00");
        const c = await db.$transaction((tx) => confirmStatement(tx, scopeA, { sha: "c".repeat(64), parsed: st }, { newAccount: { label: "Billetera sintética", chartAccountCode: "1.01.05.01" } }));
        const mov = await db.bankMovement.findFirstOrThrow({ where: { statementId: c.statementId }, select: { id: true } });
        await db.$transaction((tx) => assignMovement(tx, scopeA, mov.id, { target: "COUNTERPARTY", counterpartyId: "cp_books_prov", remember: false }));
        const fa = await db.financialAccount.findFirstOrThrow({ where: { clientId: CLIENT_A }, select: { id: true } });
        await db.$transaction((tx) => generateMonthEntry(tx, scopeA, fa.id, 2026, 10));

        const after = await counterpartyBalances(db, { organizationId: ORG_A, clientId: CLIENT_A });
        const prov = after.find((b) => b.counterpartyId === "cp_books_prov");
        expect(prov?.accountCode).toBe("2.01.01.01");
        expect(prov?.balance.toFixed(2)).toBe("0.00");
        // Con fecha de corte anterior al pago, el saldo sigue adeudado.
        const cut = await counterpartyBalances(db, { organizationId: ORG_A, clientId: CLIENT_A }, { until: new Date("2026-10-27T00:00:00.000Z") });
        expect(cut.find((b) => b.counterpartyId === "cp_books_prov")).toBeUndefined(); // el libro se fecha el 31/10
    });

    it("la base rechaza un tipo de asiento desconocido y otra organización no genera el libro", async () => {
        const e = await db.journalEntry.findFirstOrThrow({ where: { clientId: CLIENT_A, kind: "PURCHASES_BOOK" }, select: { id: true } });
        await expect(db.$executeRawUnsafe(`UPDATE "JournalEntry" SET kind = 'OTRO' WHERE id = $1`, e.id)).rejects.toThrow(/JournalEntry_kind_check/);
        const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
        await expect(db.$transaction((tx) => buildBookEntry(tx, scopeB, PERIOD, "PURCHASES_BOOK", { save: true }))).rejects.toBeInstanceOf(NotFoundError);
    });
});
