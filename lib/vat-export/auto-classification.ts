import type { BuyerType, Prisma, SaleOperationType } from "@prisma/client";
import { buyerTypeFromVatCondition, isExportVoucher } from "./classification";

/**
 * Clasificación automática de las ventas para la presentación (actividad, tipo
 * de operación de la parte gravada y tipo de sujeto comprador). Sólo completa lo
 * que está vacío: lo clasificado a mano nunca se pisa. Cada valor tiene un
 * fundamento en datos del estudio:
 *  - actividad: única actividad ARCA de la ficha; la del punto de venta; la que
 *    tuvo la contraparte; la actividad principal (siempre del nomenclador ARCA);
 *  - tipo de operación: el que tuvo la contraparte; si no, el de la actividad;
 *  - tipo de sujeto: si la condición del comprobante ya lo deriva, no se toca;
 *    si no, la condición frente al IVA de la ficha de la contraparte, la
 *    clasificación anterior de la contraparte, o consumidor final cuando se
 *    identifica con DNI (96) o sin identificar (99), que no tienen CUIT.
 */

export interface SaleToClassify {
    id: string;
    pointOfSale: number;
    voucherCode: number | null;
    counterpartyDocType: number | null;
    counterpartyDocNumber: string | null;
    counterpartyVatConditionCode: number | null;
    activityCode: string | null;
    saleOperationType: SaleOperationType | null;
    buyerType: BuyerType | null;
}

export interface AutoContext {
    arcaActivities: string[];
    posActivity: Map<number, string>;
    principal: string | null;
    /** Clave `${tipo}:${número}`: última clasificación de cada campo de la contraparte. */
    byCounterparty: Map<string, { activityCode?: string; saleOperationType?: SaleOperationType; buyerType?: BuyerType }>;
    opTypeByActivity: Map<string, SaleOperationType>;
    fichaCondition: Map<string, number | null>;
}

export type AutoChanges = { activityCode?: string; saleOperationType?: SaleOperationType; buyerType?: BuyerType };

const keyOf = (docType: number | null, docNumber: string | null) => (docType !== null && docNumber ? `${docType}:${docNumber}` : null);

export function autoSaleClassification(s: SaleToClassify, c: AutoContext): AutoChanges {
    if (s.voucherCode === null || isExportVoucher(s.voucherCode)) return {};
    const out: AutoChanges = {};
    const key = keyOf(s.counterpartyDocType, s.counterpartyDocNumber);
    const hist = key ? c.byCounterparty.get(key) : undefined;
    const arca = (code: string | null | undefined) => (code && c.arcaActivities.includes(code) ? code : undefined);

    const activity = s.activityCode ?? (c.arcaActivities.length === 1 ? c.arcaActivities[0] : undefined)
        ?? arca(c.posActivity.get(s.pointOfSale)) ?? arca(hist?.activityCode) ?? arca(c.principal);
    if (s.activityCode === null && activity) out.activityCode = activity;

    if (s.saleOperationType === null) {
        const op = hist?.saleOperationType ?? (activity ? c.opTypeByActivity.get(activity) : undefined);
        if (op) out.saleOperationType = op;
    }

    if (s.buyerType === null && buyerTypeFromVatCondition(s.counterpartyVatConditionCode) === null) {
        const fromFicha = key ? buyerTypeFromVatCondition(c.fichaCondition.get(key) ?? null) as BuyerType | null : null;
        const buyer = fromFicha ?? hist?.buyerType
            ?? (s.counterpartyDocType === 96 || s.counterpartyDocType === 99 ? "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" : undefined);
        if (buyer) out.buyerType = buyer;
    }
    return out;
}

const HISTORY_LIMIT = 5000;

/**
 * Completa las ventas sin clasificar de un período. Se llama dentro de una
 * transacción que YA tomó lockPeriodForWrite del período. Devuelve cuántos
 * comprobantes cambió.
 */
export async function autoClassifyPeriodSales(tx: Prisma.TransactionClient, scope: { organizationId: string; periodId: string; profileId: string }): Promise<number> {
    const { organizationId, periodId, profileId } = scope;
    const period = await tx.period.findFirst({
        where: { id: periodId, organizationId },
        select: {
            clientId: true,
            client: { select: { iibbPrincipalActivityCode: true, activities: { where: { nomenclator: "ARCA" }, select: { code: true } }, posActivities: { select: { pointOfSale: true, activityCode: true } } } },
        },
    });
    if (!period) return 0;
    const sales = await tx.invoice.findMany({
        where: { periodId, organizationId, category: "SALES", voucherCode: { not: null }, OR: [{ activityCode: null }, { saleOperationType: null }, { buyerType: null }] },
        select: { id: true, pointOfSale: true, voucherCode: true, counterpartyDocType: true, counterpartyDocNumber: true, counterpartyVatConditionCode: true, activityCode: true, saleOperationType: true, buyerType: true },
    });
    if (sales.length === 0) return 0;

    const docNumbers = [...new Set(sales.map((s) => s.counterpartyDocNumber).filter((d): d is string => !!d))];
    const sameClient = { organizationId, category: "SALES" as const, period: { clientId: period.clientId } };
    const [history, byActivity, fichas] = await Promise.all([
        docNumbers.length === 0 ? [] : tx.invoice.findMany({
            where: { ...sameClient, counterpartyDocNumber: { in: docNumbers }, OR: [{ activityCode: { not: null } }, { saleOperationType: { not: null } }, { buyerType: { not: null } }] },
            orderBy: [{ voucherDate: "desc" }, { id: "desc" }],
            take: HISTORY_LIMIT,
            select: { counterpartyDocType: true, counterpartyDocNumber: true, activityCode: true, saleOperationType: true, buyerType: true },
        }),
        tx.invoice.findMany({
            where: { ...sameClient, activityCode: { not: null }, saleOperationType: { not: null } },
            orderBy: [{ voucherDate: "desc" }, { id: "desc" }],
            distinct: ["activityCode"],
            select: { activityCode: true, saleOperationType: true },
        }),
        docNumbers.length === 0 ? [] : tx.clientCounterparty.findMany({
            where: { clientId: period.clientId, organizationId, docNumber: { in: docNumbers } },
            select: { docType: true, docNumber: true, vatConditionCode: true },
        }),
    ]);

    const byCounterparty: AutoContext["byCounterparty"] = new Map();
    for (const h of history) {
        const key = keyOf(h.counterpartyDocType, h.counterpartyDocNumber);
        if (!key) continue;
        const m = byCounterparty.get(key) ?? {};
        // Orden descendente: el primer valor de cada campo es el más reciente.
        m.activityCode ??= h.activityCode ?? undefined;
        m.saleOperationType ??= h.saleOperationType ?? undefined;
        m.buyerType ??= h.buyerType ?? undefined;
        byCounterparty.set(key, m);
    }
    const ctx: AutoContext = {
        arcaActivities: period.client.activities.map((a) => a.code),
        posActivity: new Map(period.client.posActivities.map((p) => [p.pointOfSale, p.activityCode])),
        principal: period.client.iibbPrincipalActivityCode,
        byCounterparty,
        opTypeByActivity: new Map(byActivity.map((r) => [r.activityCode!, r.saleOperationType!])),
        fichaCondition: new Map(fichas.map((f) => [`${f.docType}:${f.docNumber}`, f.vatConditionCode])),
    };

    const groups = new Map<string, { changes: AutoChanges; ids: string[] }>();
    for (const s of sales) {
        const changes = autoSaleClassification(s, ctx);
        if (Object.keys(changes).length === 0) continue;
        const k = JSON.stringify(changes);
        const g = groups.get(k) ?? { changes, ids: [] };
        g.ids.push(s.id);
        groups.set(k, g);
    }
    let count = 0;
    for (const { changes, ids } of groups.values()) {
        const r = await tx.invoice.updateMany({ where: { id: { in: ids }, periodId, organizationId }, data: { ...changes, updatedById: profileId } });
        count += r.count;
    }
    return count;
}
