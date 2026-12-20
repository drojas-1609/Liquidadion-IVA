import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { autoClassifyPeriodPurchases } from "@/lib/vat-export/auto-classification";

/** Concepto del crédito fiscal automático contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_concepto", CLIENT = "cli_concepto", OTHER = "cli_concepto_otro";
const PREV = "per_concepto_prev", CUR = "per_concepto_cur", OTHER_PER = "per_concepto_otro";
const PROFILE = "00000000-0000-4000-8000-0000000000c9";
const D = (v: string) => new Prisma.Decimal(v);
// CUIT sintéticos con dígito verificador válido.
const SUP_HIST = "20700000053", SUP_ACC = "20700000061", SUP_RULE = "20700000088", SUP_NONE = "20700000096";

function purchase(id: string, periodId: string, clientId: string, number: number, doc: string, over: Partial<Prisma.InvoiceCreateManyInput> = {}): Prisma.InvoiceCreateManyInput {
    const date = new Date(Date.UTC(2026, 9, number));
    return {
        id, periodId, organizationId: ORG, clientId, category: "PURCHASES", pointOfSale: 3, number, date,
        netAmount: D("100"), vatAmount: D("21"), totalAmount: D("121"), voucherCode: 1, voucherDate: date,
        counterpartyDocType: 80, counterpartyDocNumber: doc, counterpartyName: `PROVEEDOR SINTETICO ${number}`,
        taxedNetAmount: D("100"), totalVatAmount: D("21"), netWithoutVatBreakdownAmount: D("0"), directComputableVatCreditAmount: D("21"), voucherTotalAmount: D("121"),
        ...over,
    };
}

describe.skipIf(!raw)("Concepto del crédito fiscal automático en PostgreSQL", () => {
    let db: PrismaClient;
    async function cleanup() {
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "concepto.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA CONCEPTO" } });
        await db.client.createMany({ data: [
            { id: CLIENT, name: "CLIENTE SINTETICO CONCEPTO", cuit: "20700000118", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG },
            { id: OTHER, name: "OTRO CLIENTE SINTETICO", cuit: "20700000126", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG },
        ] });
        await db.period.createMany({ data: [
            { id: PREV, month: 9, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: CUR, month: 10, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: OTHER_PER, month: 10, year: 2026, clientId: OTHER, organizationId: ORG },
        ] });
        await db.chartAccount.createMany({ data: [
            { organizationId: ORG, clientId: CLIENT, code: "1.02.04.01", name: "Rodados", imputable: true, eeccEspGroup: "FIXED_ASSETS" },
            { organizationId: ORG, clientId: CLIENT, code: "5.01.02.01", name: "Alquileres", imputable: true, eeccExpenseNature: "RENT" },
        ] });
        await db.supplierPurchaseAccount.create({ data: { organizationId: ORG, clientId: CLIENT, supplierCuit: SUP_RULE, account: "5.01.02.01 Alquileres" } });
        await db.invoice.createMany({ data: [
            purchase("cc_prev", PREV, CLIENT, 1, SUP_HIST, { purchaseCreditConcept: "SERVICES" }),
            // Otro cliente: su historial no se usa.
            purchase("cc_other", OTHER_PER, OTHER, 2, SUP_NONE, { purchaseCreditConcept: "GOODS" }),
            purchase("cc_hist", CUR, CLIENT, 3, SUP_HIST),
            purchase("cc_acc", CUR, CLIENT, 4, SUP_ACC, { purchaseAccount: "1.02.04.01 Rodados" }),
            purchase("cc_rule", CUR, CLIENT, 5, SUP_RULE),
            purchase("cc_none", CUR, CLIENT, 6, SUP_NONE),
            purchase("cc_manual", CUR, CLIENT, 7, "20700000134", { purchaseCreditConcept: "GOODS" }),
        ] });
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("completa por proveedor, por cuenta del comprobante y por cuenta de la ficha; no toca lo manual ni usa otro cliente", async () => {
        const n = await db.$transaction((tx) => autoClassifyPeriodPurchases(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }));
        expect(n).toBe(3);
        const rows = await db.invoice.findMany({ where: { periodId: CUR }, orderBy: { number: "asc" }, select: { id: true, purchaseCreditConcept: true, updatedById: true } });
        expect(rows.map((r) => [r.id, r.purchaseCreditConcept])).toEqual([
            ["cc_hist", "SERVICES"], ["cc_acc", "CAPITAL_GOODS"], ["cc_rule", "LEASES"], ["cc_none", null], ["cc_manual", "GOODS"],
        ]);
        expect(rows.find((r) => r.id === "cc_hist")?.updatedById).toBe(PROFILE);
        expect(await db.$transaction((tx) => autoClassifyPeriodPurchases(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }))).toBe(0);
    });
});
