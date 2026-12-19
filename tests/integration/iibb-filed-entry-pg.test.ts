import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { buildPeriodEntry } from "@/lib/accounting/journal-service";
import { FiledIibbMismatchError } from "@/lib/accounting/journal";
import { computeLiquidation } from "@/lib/liquidation-calc";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";

/**
 * Asiento de IIBB del período sobre la DDJJ presentada, contra un PostgreSQL 17
 * LOCAL Y DESCARTABLE, con datos SINTÉTICOS: si la DDJJ presentada está cargada,
 * el impuesto y el saldo salen de ella aunque difieran del cálculo; si las
 * deducciones del período no son las presentadas, el asiento no se genera.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}

const ORG = "org_iibb_filed", CLIENT = "cli_iibb_filed", PERIOD = "per_iibb_filed";
const D = (v: string) => new Prisma.Decimal(v);
const scope = { organizationId: ORG, periodId: PERIOD };
const nov = { month: 11, year: 2026 };
const lines = (e: { lines: { role?: string; debit: Prisma.Decimal; credit: Prisma.Decimal; memo: string }[] }) =>
    e.lines.map((l) => `${l.role}:${l.debit.toFixed(2)}/${l.credit.toFixed(2)}`);

describe.skipIf(!raw)("Asiento de IIBB sobre la DDJJ presentada (PostgreSQL)", () => {
    let db: PrismaClient;
    let calcTax: Prisma.Decimal;

    async function cleanup() {
        await db.periodIibbPosition.deleteMany({ where: { organizationId: ORG } });
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.clientActivityRate.deleteMany({ where: { organizationId: ORG } });
        await db.clientActivity.deleteMany({ where: { organizationId: ORG } });
        await db.clientJurisdiction.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
    }

    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA DDJJ IIBB" } });
        await db.client.create({ data: { id: CLIENT, name: "CLIENTE SINTETICO DDJJ", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG, iibbRegistration: "LOCAL", iibbPrincipalActivityCode: "620100" } });
        // Contribuyente local de Santa Cruz con una actividad NAES al 3 %.
        await db.clientJurisdiction.create({ data: { organizationId: ORG, clientId: CLIENT, jurisdictionCode: "920", isHeadquarters: true } });
        const act = await db.clientActivity.create({ data: { organizationId: ORG, clientId: CLIENT, nomenclator: "NAES", code: "620100", description: "SERVICIOS SINTETICOS" } });
        await db.clientActivityRate.create({ data: { organizationId: ORG, clientId: CLIENT, activityId: act.id, jurisdictionCode: "920", rate: D("3") } });
        await db.period.create({ data: { id: PERIOD, month: 11, year: 2026, clientId: CLIENT, organizationId: ORG } });
        const date = new Date(Date.UTC(2026, 10, 30));
        await db.invoice.createMany({
            data: ["10000.00", "2000.00"].map((net, i) => ({
                id: `inv_iibb_filed_${i}`, periodId: PERIOD, organizationId: ORG, clientId: CLIENT, category: "SALES", pointOfSale: 4, number: 1361 + i, date,
                netAmount: D(net), vatAmount: D("0"), totalAmount: D(net), voucherCode: 11, voucherDate: date,
                counterpartyDocType: 80, counterpartyDocNumber: "20111111112", counterpartyName: "CLIENTE FINAL SINTETICO",
                taxedNetAmount: D(net), totalVatAmount: D("0"), netWithoutVatBreakdownAmount: D("0"), voucherTotalAmount: D(net),
                directComputableVatCreditAmount: D("0"), grossIncomeTaxBaseAmount: D(net),
            })),
        });
        await db.periodIibbPosition.create({ data: { organizationId: ORG, periodId: PERIOD, previousBalance: D("50.00") } });
        const input = await loadPeriodLiquidationInput(db, scope);
        const liq = computeLiquidation(input!);
        expect(liq.iibb.pending).toBeFalsy();
        calcTax = liq.iibb.tax;
    }, 60_000);

    afterAll(async () => {
        if (!db) return;
        await cleanup();
        await db.$disconnect();
    });

    it("sin DDJJ presentada: asiento sobre el cálculo", async () => {
        const e = await buildPeriodEntry(db, scope, "IIBB_POSITION", nov);
        expect(calcTax.gt(0)).toBe(true);
        expect(e!.description).toBe("DDJJ de Ingresos Brutos 11/2026");
        expect(lines(e!)[0]).toBe(`IIBB_EXPENSE:${calcTax.toFixed(2)}/0.00`);
    });

    it("con la DDJJ presentada: impuesto y saldo presentados, aunque difieran del cálculo", async () => {
        // Se presentó sin la segunda factura: el impuesto declarado es menor.
        const filedTax = calcTax.mul(10000).div(12000).toDecimalPlaces(2);
        await db.periodIibbPosition.update({
            where: { periodId_organizationId: { periodId: PERIOD, organizationId: ORG } },
            data: { filedTaxAmount: filedTax, filedDeductionsAmount: D("50.00"), filedBalanceDgr: filedTax.minus(50), filedNote: "No se incluyó la FC 4-1362; no se rectifica." },
        });
        const e = await buildPeriodEntry(db, scope, "IIBB_POSITION", nov);
        expect(e!.description).toBe("DDJJ de Ingresos Brutos 11/2026 (según DDJJ presentada)");
        expect(lines(e!)).toEqual([
            `IIBB_EXPENSE:${filedTax.toFixed(2)}/0.00`,
            "IIBB_BALANCE:0.00/50.00",
            `IIBB_PAYABLE:0.00/${filedTax.minus(50).toFixed(2)}`,
        ]);
    });

    it("deducciones del período distintas de las presentadas: no genera el asiento", async () => {
        await db.periodIibbPosition.update({
            where: { periodId_organizationId: { periodId: PERIOD, organizationId: ORG } },
            data: { filedDeductionsAmount: D("40.00") },
        });
        await expect(buildPeriodEntry(db, scope, "IIBB_POSITION", nov)).rejects.toBeInstanceOf(FiledIibbMismatchError);
    });
});
