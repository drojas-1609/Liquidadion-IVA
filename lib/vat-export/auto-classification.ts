import { VOUCHER_TYPES } from "../arca/catalogs";
import type { BuyerType, Prisma, PurchaseCreditConcept, SaleOperationType } from "@prisma/client";
import { supplierAccountCuit } from "@/lib/supplier-purchase-account";
import { arcaActivitiesOf } from "@/lib/counterparty-profile";
import { natureFromName, suggestAttributes } from "@/lib/eecc/attributes";
import { findTaxIdentityConflict, lockClientTaxIdentity } from "@/lib/tax-identity";
import { isExportVoucher } from "../arca/catalogs";
import { buyerTypeFromVatCondition, buyerTypeForLetter } from "./classification";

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
        // La letra manda: una Factura A nunca es consumidor final aunque el historial del cliente lo sea.
        const byLetter = buyerTypeForLetter(s.voucherCode, fromFicha ?? hist?.buyerType ?? null, null) as BuyerType | null | undefined;
        const buyer = byLetter !== undefined ? byLetter ?? undefined : fromFicha ?? hist?.buyerType
            ?? (s.counterpartyDocType === 96 || s.counterpartyDocType === 99 ? "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" : undefined);
        if (buyer) out.buyerType = buyer;
    } else if (s.buyerType !== null) {
        // Clasificación que contradice la letra (p. ej. Factura A como consumidor final): se corrige.
        // Clasificada A como consumidor final: se corrige sólo si la ficha dice inscripto o monotributista.
        const fix = s.buyerType === "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" && key
            ? buyerTypeForLetter(s.voucherCode, null, c.fichaCondition.get(key) ?? null) as BuyerType | null | undefined : undefined;
        if (fix) out.buyerType = fix;
    }
    return out;
}

const HISTORY_LIMIT = 5000;
const LETTER_CODES_AM = VOUCHER_TYPES.filter((t) => t.letter === "A" || t.letter === "M").map((t) => t.code);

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
        where: { periodId, organizationId, category: "SALES", voucherCode: { not: null }, OR: [
            { activityCode: null }, { saleOperationType: null }, { buyerType: null },
            { voucherCode: { in: LETTER_CODES_AM }, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" },
        ] },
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

/**
 * Concepto del crédito fiscal de las compras. Sólo completa lo vacío, con este
 * fundamento, en orden:
 *  - el concepto que tuvo el mismo proveedor en compras anteriores del cliente;
 *  - la cuenta imputada (la del comprobante o la cuenta de compras de la ficha
 *    del proveedor), cuando su atributo de exposición no deja dudas: bienes de
 *    uso, bienes de cambio o una naturaleza de gasto de la tabla de abajo;
 *  - la actividad principal de ARCA de la ficha del proveedor (CONCEPT_BY_ACTIVITY).
 */
export interface PurchaseToClassify {
    voucherCode: number | null;
    counterpartyDocType: number | null;
    counterpartyDocNumber: string | null;
    purchaseCreditConcept: PurchaseCreditConcept | null;
    purchaseAccount: string | null;
}

export interface PurchaseAutoContext {
    /** Clave `${tipo}:${número}`: último concepto de la contraparte. */
    conceptByCounterparty: Map<string, PurchaseCreditConcept>;
    /** CUIT sin guiones → cuenta de compras de la ficha del proveedor (texto "código nombre"). */
    supplierAccount: Map<string, string>;
    /** Código de cuenta del plan del cliente → concepto que se desprende de su exposición. */
    conceptByAccountCode: Map<string, PurchaseCreditConcept>;
    /** Clave `${tipo}:${número}`: códigos de actividad de ARCA de la ficha del proveedor. */
    activitiesByCounterparty: Map<string, string[]>;
}

/** Naturalezas de gasto (lib/eecc/catalog.ts) cuyo concepto es inequívoco; las genéricas no están. */
const CONCEPT_BY_NATURE: Readonly<Record<string, PurchaseCreditConcept>> = {
    RENT: "LEASES",
    FEES: "SERVICES", SUBCONTRACTS: "SERVICES", BANK_EXPENSES: "SERVICES", ADVERTISING: "SERVICES",
    INSURANCE: "SERVICES", PAYMENT_FEES: "SERVICES", FREIGHT: "SERVICES",
    FUEL: "GOODS", STATIONERY: "GOODS", CLEANING: "GOODS", MATERIALS: "GOODS",
};

export function accountConcept(a: { eeccEspGroup: string | null; eeccExpenseNature: string | null }): PurchaseCreditConcept | undefined {
    if (a.eeccEspGroup === "FIXED_ASSETS") return "CAPITAL_GOODS";
    if (a.eeccEspGroup === "INVENTORIES") return "GOODS";
    return a.eeccExpenseNature ? CONCEPT_BY_NATURE[a.eeccExpenseNature] : undefined;
}

/**
 * Actividad del proveedor (CLAE, F.883) → concepto. Gana el prefijo más largo.
 * null = queda para el estudio: vehículos, maquinaria y equipos (suelen ser
 * bienes de uso), obras, intermediación, edición e intangibles.
 */
const CONCEPT_BY_ACTIVITY: Readonly<Record<string, PurchaseCreditConcept | null>> = (() => {
    const out: Record<string, PurchaseCreditConcept | null> = {};
    const range = (from: number, to: number, c: PurchaseCreditConcept | null) => { for (let d = from; d <= to; d++) out[String(d).padStart(2, "0")] = c; };
    range(1, 32, "GOODS"); // agro, minería e industria
    range(33, 39, "SERVICES"); // reparación e instalación, electricidad, gas, agua y saneamiento
    range(41, 43, null); // obras
    range(45, 47, "GOODS"); // comercio
    range(49, 99, "SERVICES");
    return {
        ...out, "28": null, "29": null, "30": null, "451": null, "454": null, "461": null, "465": null, "58": null, "774": null,
        "452": "SERVICES", "681": "LEASES", "77": "LEASES",
    };
})();

export function activityConcept(codes: readonly string[]): PurchaseCreditConcept | undefined {
    const concepts = new Set(codes.map((code) => {
        for (let n = 3; n >= 2; n--) if (code.slice(0, n) in CONCEPT_BY_ACTIVITY) return CONCEPT_BY_ACTIVITY[code.slice(0, n)];
        return null;
    }));
    // Manda la actividad principal (la primera que informa ARCA), aunque las demás den otro concepto.
    return [...concepts][0] ?? undefined;
}

/** "5.2.01 Alquileres" → "5.2.01" (formato de purchaseAccountText). */
const accountCodeOf = (text: string | null | undefined) => text?.trim().split(/\s+/)[0] || null;

export function autoPurchaseConcept(p: PurchaseToClassify, c: PurchaseAutoContext): PurchaseCreditConcept | undefined {
    if (p.voucherCode === null || p.purchaseCreditConcept !== null) return undefined;
    const key = keyOf(p.counterpartyDocType, p.counterpartyDocNumber);
    const hist = key ? c.conceptByCounterparty.get(key) : undefined;
    if (hist) return hist;
    const cuit = supplierAccountCuit(p.counterpartyDocType, p.counterpartyDocNumber);
    const code = accountCodeOf(p.purchaseAccount) ?? accountCodeOf(cuit ? c.supplierAccount.get(cuit) : null);
    return (code ? c.conceptByAccountCode.get(code) : undefined) ?? activityConcept((key ? c.activitiesByCounterparty.get(key) : undefined) ?? []);
}

/**
 * Completa el concepto del crédito de las compras sin clasificar de un período.
 * Se llama dentro de una transacción que YA tomó lockPeriodForWrite del período.
 */
export async function autoClassifyPeriodPurchases(tx: Prisma.TransactionClient, scope: { organizationId: string; periodId: string; profileId: string }): Promise<number> {
    const { organizationId, periodId, profileId } = scope;
    const period = await tx.period.findFirst({ where: { id: periodId, organizationId }, select: { clientId: true } });
    if (!period) return 0;
    const purchases = await tx.invoice.findMany({
        where: { periodId, organizationId, category: "PURCHASES", voucherCode: { not: null }, purchaseCreditConcept: null },
        select: { id: true, voucherCode: true, counterpartyDocType: true, counterpartyDocNumber: true, purchaseCreditConcept: true, purchaseAccount: true },
    });
    if (purchases.length === 0) return 0;

    const { clientId } = period;
    const docNumbers = [...new Set(purchases.map((p) => p.counterpartyDocNumber).filter((d): d is string => !!d))];
    const cuits = [...new Set(purchases.map((p) => supplierAccountCuit(p.counterpartyDocType, p.counterpartyDocNumber)).filter((c): c is string => !!c))];
    const [history, rules, accounts, fichas] = await Promise.all([
        docNumbers.length === 0 ? [] : tx.invoice.findMany({
            where: { organizationId, category: "PURCHASES", period: { clientId }, counterpartyDocNumber: { in: docNumbers }, purchaseCreditConcept: { not: null } },
            orderBy: [{ voucherDate: "desc" }, { id: "desc" }],
            take: HISTORY_LIMIT,
            select: { counterpartyDocType: true, counterpartyDocNumber: true, purchaseCreditConcept: true },
        }),
        cuits.length === 0 ? [] : tx.supplierPurchaseAccount.findMany({ where: { organizationId, clientId, supplierCuit: { in: cuits } }, select: { supplierCuit: true, account: true } }),
        tx.chartAccount.findMany({
            where: { organizationId, clientId },
            select: { code: true, name: true, role: true, imputable: true, eeccEspGroup: true, eeccExpenseNature: true },
        }),
        docNumbers.length === 0 ? [] : tx.clientCounterparty.findMany({ where: { clientId, organizationId, docNumber: { in: docNumbers } }, select: { docType: true, docNumber: true, arcaActivities: true } }),
    ]);

    const conceptByCounterparty = new Map<string, PurchaseCreditConcept>();
    for (const h of history) {
        const key = keyOf(h.counterpartyDocType, h.counterpartyDocNumber);
        // Orden descendente: el primero es el más reciente.
        if (key && h.purchaseCreditConcept && !conceptByCounterparty.has(key)) conceptByCounterparty.set(key, h.purchaseCreditConcept);
    }
    const conceptByAccountCode = new Map<string, PurchaseCreditConcept>();
    const names = new Map(accounts.map((a) => [a.code, a.name]));
    for (const a of accounts) {
        // Plan sin atributos de EECC: se deducen del nombre y del rubro, como propone el editor del plan.
        const s = a.eeccEspGroup || a.eeccExpenseNature ? null : suggestAttributes(a, names);
        const concept = accountConcept(s ? { eeccEspGroup: s.espGroup, eeccExpenseNature: s.expenseNature ?? (a.code.startsWith("5.") ? natureFromName(a.name) : null) } : a);
        if (concept) conceptByAccountCode.set(a.code, concept);
    }
    const ctx: PurchaseAutoContext = { conceptByCounterparty, supplierAccount: new Map(rules.map((r) => [r.supplierCuit, r.account])), conceptByAccountCode, activitiesByCounterparty: new Map(fichas.map((f) => [`${f.docType}:${f.docNumber}`, arcaActivitiesOf(f.arcaActivities).sort((x, y) => (x.order ?? 99) - (y.order ?? 99)).map((x) => x.code)])) };

    const groups = new Map<PurchaseCreditConcept, string[]>();
    for (const p of purchases) {
        const concept = autoPurchaseConcept(p, ctx);
        if (concept) groups.set(concept, [...(groups.get(concept) ?? []), p.id]);
    }
    let count = 0;
    for (const [purchaseCreditConcept, ids] of groups) {
        const r = await tx.invoice.updateMany({ where: { id: { in: ids }, periodId, organizationId, purchaseCreditConcept: null }, data: { purchaseCreditConcept, updatedById: profileId } });
        count += r.count;
    }
    return count;
}

/**
 * Régimen de las percepciones de IVA tomadas del comprobante (`fromInvoice`):
 * el comprobante no lo trae y el F.2051 lo exige. Se completa sólo si el mismo
 * agente tuvo UN único régimen en las percepciones de este cliente. Se llama
 * dentro de una transacción que YA tomó lockPeriodForWrite del período.
 */
export async function autoCompletePerceptionRegimes(tx: Prisma.TransactionClient, scope: { organizationId: string; periodId: string; profileId: string }): Promise<number> {
    const { organizationId, periodId, profileId } = scope;
    const period = await tx.period.findFirst({ where: { id: periodId, organizationId }, select: { clientId: true } });
    if (!period) return 0;
    const { clientId } = period;
    const pending = await tx.taxRecord.findMany({ where: { periodId, organizationId, nature: "PERCEPTION", type: "PERCEPCION IVA", fromInvoice: true, regimeCode: null, agentCuit: { not: null } } });
    if (pending.length === 0) return 0;
    const known = await tx.taxRecord.findMany({
        where: { organizationId, period: { clientId }, nature: "PERCEPTION", type: "PERCEPCION IVA", regimeCode: { not: null }, review: { not: "REJECTED" }, agentCuit: { in: pending.map((p) => p.agentCuit!) } },
        distinct: ["agentCuit", "regimeCode"], select: { agentCuit: true, regimeCode: true },
    });
    const regimes = new Map<string, number[]>();
    for (const k of known) regimes.set(k.agentCuit!, [...(regimes.get(k.agentCuit!) ?? []), k.regimeCode!]);
    await lockClientTaxIdentity(tx, organizationId, clientId);
    let count = 0;
    for (const p of pending) {
        const options = regimes.get(p.agentCuit!) ?? [];
        if (options.length !== 1) continue;
        // Si con ese régimen ya está registrada (la informó ARCA), no se duplica la identidad: queda para revisar.
        if (await findTaxIdentityConflict(tx, { organizationId, clientId }, { ...p, regimeCode: options[0] }, p.id)) continue;
        count += (await tx.taxRecord.updateMany({ where: { id: p.id, periodId, organizationId, regimeCode: null }, data: { regimeCode: options[0], updatedById: profileId } })).count;
        // La base la vuelve a PENDING con cualquier cambio: el régimen no altera el importe, conserva su estado.
        if (p.review !== "PENDING") await tx.taxRecord.updateMany({ where: { id: p.id, periodId, organizationId }, data: { review: p.review, evidence: p.evidence, reviewer: p.reviewer, reviewedAt: p.reviewedAt } });
    }
    return count;
}
