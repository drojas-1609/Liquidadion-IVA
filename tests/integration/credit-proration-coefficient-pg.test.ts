import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { loadProrationSuggestion } from "@/lib/credit-proration-coefficient";

/** Coeficiente de prorrateo contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_cp_coef", CLIENT = "cli_cp_coef";
const D = (v: string) => new Prisma.Decimal(v);

describe.skipIf(!raw)("coeficiente de prorrateo en PostgreSQL", () => {
    let db: PrismaClient;
    const p: Record<string, string> = {};
    let n = 0;
    async function cleanup() {
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.periodVatSettings.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.fiscalYear.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
    }
    const sale = (periodId: string, voucherCode: number, taxed: string, exempt: string) => db.invoice.create({ data: {
        organizationId: ORG, periodId, category: "SALES", pointOfSale: 1, number: ++n, voucherCode,
        netAmount: D(taxed).plus(exempt), vatAmount: D("0"), totalAmount: D(taxed).plus(exempt), taxedNetAmount: D(taxed), exemptAmount: D(exempt), nonTaxedAmount: D("0"),
    } });
    const purchase = async (periodId: string, voucherCode: number, vat: string) => {
        const inv = await db.invoice.create({ data: { organizationId: ORG, periodId, category: "PURCHASES", pointOfSale: 1, number: ++n, voucherCode, netAmount: D("0"), vatAmount: D(vat), totalAmount: D(vat) } });
        await db.invoiceVatLine.create({ data: { organizationId: ORG, invoiceId: inv.id, vatRateCode: 5, netAmount: D("0"), vatAmount: D(vat), creditAllocation: "GLOBAL_PRORATION" } });
    };
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA COEF" } });
        await db.client.create({ data: { id: CLIENT, name: "CLIENTE SINTETICO COEF", cuit: "20700000053", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG } });
        await db.fiscalYear.create({ data: { organizationId: ORG, clientId: CLIENT, name: "Ejercicio sintético", startDate: new Date("2026-05-01"), endDate: new Date("2026-06-30") } });
        for (const [k, y, m, coef] of [["abr", 2026, 4, "0.9"], ["may", 2026, 5, "0.6"], ["jun", 2026, 6, "0.5"]] as const) {
            p[k] = (await db.period.create({ data: { organizationId: ORG, clientId: CLIENT, year: y, month: m } })).id;
            await db.periodVatSettings.create({ data: { organizationId: ORG, periodId: p[k], creditProrationMode: "GLOBAL", globalCoefficient: D(coef), globalCoefficientStatus: "PROVISIONAL" } });
        }
        await sale(p.abr, 1, "9999", "0"); // fuera del ejercicio: no cuenta
        await sale(p.may, 1, "1000", "500");
        await sale(p.jun, 3, "200", "0");
        await purchase(p.may, 1, "1000");
        await purchase(p.jun, 1, "1000");
        await purchase(p.jun, 3, "300"); // NC: fuera de la base del ajuste
    });
    afterAll(async () => { await cleanup(); await db.$disconnect(); });

    it("acumula desde el inicio del ejercicio y, en el último mes, informa el ajuste anual", async () => {
        const may = await loadProrationSuggestion(db, { organizationId: ORG, periodId: p.may });
        expect([may?.coefficient?.toFixed(4), may?.from, may?.lastMonth, may?.annual]).toEqual(["0.6667", "05/2026", false, null]);
        const jun = await loadProrationSuggestion(db, { organizationId: ORG, periodId: p.jun });
        expect(jun?.coefficient?.toFixed(10)).toBe("0.6153846154");
        // 0,6153846154 × 2000 = 1230,77; computado 600 + 500 = 1100.
        expect([jun?.annual?.annualCredit?.toFixed(2), jun?.annual?.applied?.toFixed(2), jun?.annual?.adjustment?.toFixed(2)]).toEqual(["1230.77", "1100.00", "130.77"]);
    });
});
