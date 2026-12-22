import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { VOUCHER_TYPES } from "./arca/catalogs";
import { computeProratedCredit, voucherSign } from "./invoice-model";
import { sum } from "./decimal";

/**
 * Coeficiente de prorrateo del crédito fiscal (art. 13 Ley de IVA; arts. 53 y 54
 * D. 692/98): ventas gravadas / (gravadas + exentas + no gravadas), con montos
 * netos acumulados desde el primer mes del ejercicio comercial (o del año
 * calendario si el cliente no tiene ejercicio cargado). En el último mes del
 * ejercicio el acumulado es el anual y se informa el ajuste del art. 13, 2.º párr.
 * Criterio aprobado por el usuario el 21/12/2026; el coeficiente es sugerido.
 * shortcut: con exportaciones no se sugiere (la ley no dice si cuentan como gravadas); definirlo con el estudio.
 * shortcut: la actualización por índice del art. 13, 3.er párr. no se aplica.
 */

const Z = new Prisma.Decimal(0);
const EXPORT_CODES = new Set(VOUCHER_TYPES.filter((t) => t.letter === "E").map((t) => t.code));

export interface SalesBucket { voucherCode: number | null; taxed: Prisma.Decimal; exemptAndNonTaxed: Prisma.Decimal; withoutBreakdown: Prisma.Decimal; count: number }

export interface CoefficientResult {
    coefficient: Prisma.Decimal | null;
    taxed: Prisma.Decimal;
    total: Prisma.Decimal;
    /** Motivos por los que no hay coeficiente o puede no ser exacto. */
    notes: string[];
}

/** Coeficiente con montos netos firmados (las notas de crédito restan). */
export function prorationCoefficient(buckets: SalesBucket[]): CoefficientResult {
    const notes: string[] = [];
    const legacy = buckets.filter((b) => b.voucherCode === null).reduce((n, b) => n + b.count, 0);
    const exports = buckets.filter((b) => b.voucherCode !== null && EXPORT_CODES.has(b.voucherCode)).reduce((n, b) => n + b.count, 0);
    const modeled = buckets.filter((b) => b.voucherCode !== null);
    const signed = (pick: (b: SalesBucket) => Prisma.Decimal) => sum(modeled.map((b) => pick(b).times(voucherSign(b.voucherCode as number))));
    const taxed = signed((b) => b.taxed);
    const total = taxed.plus(signed((b) => b.exemptAndNonTaxed));
    const withoutBreakdown = signed((b) => b.withoutBreakdown);
    if (legacy > 0) notes.push(`${legacy} venta(s) cargadas sin discriminar gravado y exento no entran en el cálculo.`);
    if (!withoutBreakdown.isZero()) notes.push(`$${withoutBreakdown.toFixed(2)} de ventas sin apertura de IVA no entran en el cálculo.`);
    if (exports > 0) {
        notes.push(`Hay ${exports} comprobante(s) de exportación: definí con el estudio si cuentan como gravados; no se sugiere coeficiente.`);
        return { coefficient: null, taxed, total, notes };
    }
    if (!total.greaterThan(0)) {
        notes.push("Sin ventas en el ejercicio hasta este mes: no se puede calcular.");
        return { coefficient: null, taxed, total, notes };
    }
    const c = Prisma.Decimal.min(1, Prisma.Decimal.max(0, taxed.dividedBy(total))).toDecimalPlaces(10, Prisma.Decimal.ROUND_HALF_UP);
    return { coefficient: c, taxed, total, notes };
}

export interface MonthApplied { label: string; base: Prisma.Decimal; coefficient: Prisma.Decimal | null }

/**
 * Ajuste anual: crédito con el coeficiente del ejercicio sobre el IVA sujeto a
 * prorrateo del año (sin notas de crédito, que restituyen el IVA completo)
 * menos lo computado mes a mes con el coeficiente de cada período.
 */
export function annualAdjustment(annualCoefficient: Prisma.Decimal, months: MonthApplied[]) {
    const missing = months.filter((m) => m.base.greaterThan(0) && m.coefficient === null).map((m) => m.label);
    if (missing.length > 0) return { adjustment: null, annualCredit: null, applied: null, missing };
    const applied = sum(months.map((m) => (m.coefficient ? computeProratedCredit(m.coefficient, m.base) : Z)));
    const annualCredit = computeProratedCredit(annualCoefficient, sum(months.map((m) => m.base)));
    return { adjustment: annualCredit.minus(applied), annualCredit, applied, missing };
}

type Db = Pick<PrismaClient, "period" | "fiscalYear" | "invoice" | "invoiceVatLine">;

export interface ProrationSuggestion extends CoefficientResult {
    from: string;
    to: string;
    lastMonth: boolean;
    annual: ReturnType<typeof annualAdjustment> | null;
}

const ym = (y: number, m: number) => `${String(m).padStart(2, "0")}/${y}`;

export async function loadProrationSuggestion(db: Db, scope: { organizationId: string; periodId: string }): Promise<ProrationSuggestion | null> {
    const period = await db.period.findFirst({ where: { id: scope.periodId, organizationId: scope.organizationId }, select: { clientId: true, year: true, month: true } });
    if (!period) return null;
    const first = new Date(Date.UTC(period.year, period.month - 1, 1));
    const fy = await db.fiscalYear.findFirst({
        where: { organizationId: scope.organizationId, clientId: period.clientId, startDate: { lte: first }, endDate: { gte: first } },
        select: { startDate: true, endDate: true },
    });
    const start = fy ? { y: fy.startDate.getUTCFullYear(), m: fy.startDate.getUTCMonth() + 1 } : { y: period.year, m: 1 };
    const end = fy ? { y: fy.endDate.getUTCFullYear(), m: fy.endDate.getUTCMonth() + 1 } : { y: period.year, m: 12 };
    const months: { year: number; month: number }[] = [];
    for (let y = start.y, m = start.m; y * 12 + m <= period.year * 12 + period.month; m === 12 ? (y++, m = 1) : m++) months.push({ year: y, month: m });
    const periods = await db.period.findMany({
        where: { organizationId: scope.organizationId, clientId: period.clientId, OR: months },
        select: { id: true, year: true, month: true, vatSettings: { select: { creditProrationMode: true, globalCoefficient: true } } },
        orderBy: [{ year: "asc" }, { month: "asc" }],
    });
    const ids = periods.map((p) => p.id);
    const groups = await db.invoice.groupBy({
        by: ["voucherCode"],
        where: { organizationId: scope.organizationId, periodId: { in: ids }, category: "SALES" },
        _count: { _all: true },
        _sum: { taxedNetAmount: true, exemptAmount: true, nonTaxedAmount: true, netWithoutVatBreakdownAmount: true },
    });
    const z = (d: Prisma.Decimal | null) => d ?? Z;
    const result = prorationCoefficient(groups.map((g) => ({
        voucherCode: g.voucherCode, count: g._count._all, taxed: z(g._sum.taxedNetAmount),
        exemptAndNonTaxed: z(g._sum.exemptAmount).plus(z(g._sum.nonTaxedAmount)), withoutBreakdown: z(g._sum.netWithoutVatBreakdownAmount),
    })));
    const lastMonth = period.year === end.y && period.month === end.m;
    let annual: ProrationSuggestion["annual"] = null;
    if (lastMonth && result.coefficient) {
        const applied = await Promise.all(periods.map(async (p) => {
            const agg = await db.invoiceVatLine.groupBy({
                by: ["invoiceId"],
                where: { creditAllocation: "GLOBAL_PRORATION", invoice: { organizationId: scope.organizationId, periodId: p.id, category: "PURCHASES" } },
                _sum: { vatAmount: true },
            });
            const codes = new Map((await db.invoice.findMany({ where: { id: { in: agg.map((a) => a.invoiceId) } }, select: { id: true, voucherCode: true } })).map((i) => [i.id, i.voucherCode]));
            const base = sum(agg.filter((a) => { const c = codes.get(a.invoiceId); return c != null && voucherSign(c) === 1; }).map((a) => z(a._sum.vatAmount)));
            const global = p.vatSettings?.creditProrationMode === "GLOBAL" || p.vatSettings?.creditProrationMode === "DIRECT_AND_GLOBAL";
            return { label: ym(p.year, p.month), base, coefficient: global ? p.vatSettings?.globalCoefficient ?? null : null };
        }));
        annual = annualAdjustment(result.coefficient, applied);
    }
    return { ...result, from: ym(start.y, start.m), to: ym(period.year, period.month), lastMonth, annual };
}
