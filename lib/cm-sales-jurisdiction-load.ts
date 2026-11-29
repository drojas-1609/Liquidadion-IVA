import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { attributeSalesByJurisdiction, docKey, type CmSalesReport, type SalesGroup } from "./cm-sales-jurisdiction";

const ZERO = new Prisma.Decimal(0);

/** Mismo criterio de "comprobante modelado" que lib/liquidation-totals.ts. */
const MODELED: Prisma.InvoiceWhereInput = {
    voucherCode: { not: null },
    taxedNetAmount: { not: null },
    totalVatAmount: { not: null },
    netWithoutVatBreakdownAmount: { not: null },
    directComputableVatCreditAmount: { not: null },
    voucherTotalAmount: { not: null },
    grossIncomeTaxBaseAmount: { not: null },
};

/**
 * Ventas del año (por período IVA del cliente) agrupadas por comprador y
 * atribuidas a su jurisdicción. Lectura pura. El total coincide con
 * salesIibbBaseForYear (misma base y mismo filtro por período).
 */
export async function loadCmSalesReport(
    db: Pick<PrismaClient, "invoice" | "period" | "clientCounterparty" | "clientJurisdiction">,
    scope: { organizationId: string; clientId: string; year: number },
): Promise<CmSalesReport & { periods: number; jurisdictions: string[] }> {
    const where: Prisma.InvoiceWhereInput = { organizationId: scope.organizationId, category: "SALES", period: { clientId: scope.clientId, year: scope.year } };
    const [periods, modeled, legacy, records, hq] = await Promise.all([
        db.period.count({ where: { organizationId: scope.organizationId, clientId: scope.clientId, year: scope.year } }),
        db.invoice.groupBy({
            by: ["voucherCode", "counterpartyDocType", "counterpartyDocNumber"],
            where: { ...where, ...MODELED },
            _sum: { grossIncomeTaxBaseAmount: true },
            _count: { _all: true },
            _max: { counterpartyName: true },
            orderBy: [{ voucherCode: "asc" }],
        }),
        db.invoice.groupBy({
            by: ["entityCuit"],
            where: { ...where, NOT: MODELED },
            _sum: { netAmount: true },
            _count: { _all: true },
            _max: { entityName: true },
            orderBy: [{ entityCuit: "asc" }],
        }),
        db.clientCounterparty.findMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId },
            select: { docType: true, docNumber: true, province: true },
        }),
        db.clientJurisdiction.findMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId },
            select: { jurisdictionCode: true, isHeadquarters: true },
        }),
    ]);

    const groups: SalesGroup[] = [
        ...modeled.map((g) => ({
            voucherCode: g.voucherCode, docType: g.counterpartyDocType, docNumber: g.counterpartyDocNumber,
            name: g._max.counterpartyName, amount: g._sum.grossIncomeTaxBaseAmount ?? ZERO, count: g._count._all,
        })),
        // Heredados: sin código ni tipo de documento; el importe ya tiene signo.
        ...legacy.map((g) => ({
            voucherCode: null, docType: g.entityCuit ? 80 : null, docNumber: g.entityCuit ? g.entityCuit.replace(/\D/g, "") : null,
            name: g._max.entityName, amount: g._sum.netAmount ?? ZERO, count: g._count._all,
        })),
    ];
    const provinceByDoc = new Map(records.map((r) => [docKey(r.docType, r.docNumber), r.province]));
    // Domicilio del cliente: su jurisdicción sede; si no marcó sede y tiene una
    // sola jurisdicción (contribuyente local), esa.
    const domicile = hq.find((j) => j.isHeadquarters)?.jurisdictionCode ?? (hq.length === 1 ? hq[0].jurisdictionCode : null);
    return { ...attributeSalesByJurisdiction(groups, provinceByDoc, domicile), periods, jurisdictions: hq.map((j) => j.jurisdictionCode) };
}
