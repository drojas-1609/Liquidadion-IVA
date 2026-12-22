import { fiscalRows, fiscalFields, fiscalProfile } from "@/lib/iibb/fiscal-activities";
import "server-only";
import type { PrismaClient } from "@prisma/client";
import { supplierAccountCuit } from "./supplier-purchase-account";
import { purchaseText } from "./account-rules";
import type { ArcaActivity, WithholdingsData } from "./counterparty-input";
import { counterpartAccount } from "./bank-statements/match";

/**
 * Condición IVA de un cliente sin condición informada: con DNI (96) o sin
 * identificar (99) es Consumidor Final (5), el mismo criterio que la
 * clasificación automática de ventas. El resto queda sin informar.
 */
export function inferredVatCondition(category: "SALES" | "PURCHASES", docType: number | null): number | null {
    return category === "SALES" && (docType === 96 || docType === 99) ? 5 : null;
}

/** Datos de la ficha para la pantalla (todo en texto, listo para el formulario). */
export interface CounterpartyProfileView {
    category: "SALES" | "PURCHASES";
    docType: number | null;
    docNumber: string;
    exists: boolean;
    updatedAt: string | null;
    name: string;
    vatConditionCode: number | null;
    address: string;
    province: string;
    locality: string;
    phone: string;
    email: string;
    dueDays: string;
    contraAccountCode: string;
    withholdings: WithholdingsData;
    purchaseAccount: string;
    /** Prestador para la base de IIBB por diferencia (null si no lo es). */
    iibb: { activityCode: string; mode: string } | null;
    /** Actividades de ARCA guardadas en la ficha (vacío si nunca se consultó). */
    arcaActivities: ArcaActivity[];
    invoices: number;
}

/**
 * Ficha de un proveedor o cliente: la guardada (si hay) y, si no, lo que dice
 * su comprobante más reciente. Incluye los vínculos con la liquidación: cuenta
 * de compras y prestador de IIBB (proveedores con CUIT).
 */
export async function loadCounterpartyProfile(
    db: Pick<PrismaClient, "clientCounterparty" | "invoice" | "supplierPurchaseAccount" | "clientIibbProvider" | "clientActivity" | "chartAccount">,
    scope: { organizationId: string; clientId: string },
    category: "SALES" | "PURCHASES",
    docType: number | null,
    docNumber: string,
) {
    const { organizationId, clientId } = scope;
    const rec = docType !== null && docNumber !== ""
        ? await db.clientCounterparty.findFirst({ where: { organizationId, clientId, docType, docNumber } })
        : null;
    const docWhere = docType !== null && docNumber !== "" ? { organizationId, clientId, category, counterpartyDocType: docType, counterpartyDocNumber: docNumber } : null;
    const [invoices, latest] = docWhere
        ? await Promise.all([
            db.invoice.count({ where: docWhere }),
            db.invoice.findFirst({ where: docWhere, orderBy: [{ voucherDate: "desc" }, { id: "desc" }], select: { counterpartyName: true, counterpartyVatConditionCode: true } }),
        ])
        : [0, null];
    const cuit = category === "PURCHASES" ? supplierAccountCuit(docType, docNumber) : null;
    const [account, provider] = cuit
        ? await Promise.all([
            db.supplierPurchaseAccount.findFirst({ where: { organizationId, clientId, supplierCuit: cuit }, select: { account: true } }),
            db.clientIibbProvider.findFirst({ where: { organizationId, clientId, cuit }, select: { activityCode: true, mode: true } }),
        ])
        : [null, null];
    const activities = fiscalRows(await db.clientActivity.findMany({ where: { organizationId, clientId }, select: { ...fiscalFields, client: { select: fiscalProfile }, description: true }, orderBy: { code: "asc" } }));
    const accounts = await db.chartAccount.findMany({ where: { organizationId, clientId, imputable: true, active: true }, select: { code: true, name: true, role: true }, orderBy: { code: "asc" } });

    const w = rec?.withholdings;
    const view: CounterpartyProfileView = {
        category, docType, docNumber, exists: rec !== null, updatedAt: rec?.updatedAt.toISOString() ?? null,
        name: rec?.name ?? (latest?.counterpartyName ?? "").trim(),
        vatConditionCode: (rec ? rec.vatConditionCode : latest?.counterpartyVatConditionCode) ?? inferredVatCondition(category, docType),
        address: rec?.address ?? "", province: rec?.province ?? "", locality: rec?.locality ?? "", phone: rec?.phone ?? "", email: rec?.email ?? "",
        dueDays: rec?.dueDays === null || rec?.dueDays === undefined ? "" : String(rec.dueDays),
        // Sin cuenta propia: la que usa el libro (Deudores por ventas / Proveedores), ya elegida en el formulario.
        contraAccountCode: rec?.contraAccountCode || counterpartAccount({ category, contraAccountCode: null }, true, accounts) || "",
        withholdings: w && typeof w === "object" && !Array.isArray(w) ? (w as WithholdingsData) : {},
        purchaseAccount: account?.account ?? "",
        iibb: provider ? { activityCode: provider.activityCode, mode: provider.mode } : null,
        arcaActivities: arcaActivitiesOf(rec?.arcaActivities),
        invoices,
    };
    return {
        view,
        activities: activities.map((a) => ({ code: a.code, label: `${a.code} · ${a.description}` })),
        accounts: accounts.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}`, text: purchaseText(a) })),
        supplierWithCuit: cuit !== null,
    };
}

/** Lee las actividades guardadas en la ficha (JSON) descartando lo que no tenga forma válida. */
export function arcaActivitiesOf(v: unknown): ArcaActivity[] {
    if (!Array.isArray(v)) return [];
    return v.filter((a): a is ArcaActivity => typeof a === "object" && a !== null && typeof (a as ArcaActivity).code === "string" && typeof (a as ArcaActivity).description === "string");
}
