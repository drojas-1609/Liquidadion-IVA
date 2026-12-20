import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { NotFoundError } from "@/lib/auth/errors";
import { inventoryBookPdf, loadInventoryBook } from "@/lib/eecc/inventory-book-service";

/** EECC · etapa E7b (libro Inventarios y Balances) contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_book_a", ORG_B = "org_book_b", CLIENT_A = "cli_book_a", CLIENT_B = "cli_book_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e8";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });

describe.skipIf(!raw)("EECC E7b · libro Inventarios y Balances en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
    const id: Record<string, string> = {};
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
        await db.profile.create({ data: { id: PROFILE, email: "book.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA BOOK A" }, { id: ORG_B, name: "ORG SINTETICA BOOK B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO BOOK", cuit: "20700000053", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000061", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const [code, name, esp] of [["1.01.01.01", "Caja", "CASH_BANKS"], ["1.01.03.01", "Deudores por ventas", "TRADE_RECEIVABLES"], ["3.01.01.01", "Capital social", "EQ_CAPITAL"], ["4.01.01.01", "Ventas", "RESULT"], ["1.01.09.01", "Cuenta sin saldo", "OTHER_RECEIVABLES"]]) {
            id[code] = (await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code, name, imputable: true, eeccEspGroup: esp }, select: { id: true } })).id;
        }
        id.cp = (await db.clientCounterparty.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, docType: 80, docNumber: "20700000088", name: "CLIENTE SINTETICO UNO" }, select: { id: true } })).id;
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1995", startDate: "1995-01-01", endDate: "1995-12-31" }))).id;
        const opening = [ol("1.01.01.01", "1000", "0"), ol("3.01.01.01", "0", "1000")];
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", opening));
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", opening));
        // Venta a crédito: 700 con ficha y 100 sin ficha.
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "SALES_BOOK", date: "1995-06-10", description: "venta sintética",
            lines: [
                { accountId: id["1.01.03.01"], debit: D(700), credit: D(0), memo: "", counterpartyId: id.cp },
                { accountId: id["1.01.03.01"], debit: D(100), credit: D(0), memo: "" },
                { accountId: id["4.01.01.01"], debit: D(0), credit: D(800), memo: "" },
            ],
        }, { periodId: null, sourceKey: null }));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("saldos por cuenta sin las que están en cero; créditos abiertos por ficha y el resto sin ficha", async () => {
        const b = await db.$transaction((tx) => loadInventoryBook(tx, scopeA, fyId));
        expect(b.issued).toBe(false);
        expect(b.accounts.map((a) => [a.code, a.amount])).toEqual([["1.01.01.01", "1000.00"], ["1.01.03.01", "800.00"], ["3.01.01.01", "-1000.00"], ["4.01.01.01", "-800.00"]]);
        expect(b.counterparties).toEqual([
            { account: "1.01.03.01 Deudores por ventas", counterparty: "CLIENTE SINTETICO UNO (20700000088)", amount: "700.00" },
            { account: "1.01.03.01 Deudores por ventas", counterparty: "Sin ficha de contraparte", amount: "100.00" },
        ]);
        expect([b.fixedAssets, b.inventory, b.investments]).toEqual([[], [], []]);
        await expect(db.$transaction((tx) => loadInventoryBook(tx, { organizationId: ORG_B, clientId: CLIENT_B }, fyId))).rejects.toBeInstanceOf(NotFoundError);
    });

    it("arma el PDF en borrador con los folios pedidos", async () => {
        const r = await inventoryBookPdf(db, scopeA, fyId, 7);
        expect([r.issued, r.endDate]).toEqual([false, "1995-12-31"]);
        expect(Buffer.from(r.pdf.subarray(0, 5)).toString()).toBe("%PDF-");
    });
});
