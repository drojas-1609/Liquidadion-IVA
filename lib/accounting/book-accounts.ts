/**
 * Cuenta de gasto de cada compra para el asiento del Libro de compras (pura).
 *
 * Primera opción que sea una cuenta IMPUTABLE y ACTIVA del plan del cliente:
 *  1. el código con que empieza «Cuenta de compras» del comprobante;
 *  2. la cuenta de compras guardada para el proveedor (por CUIT);
 *  3. las reglas por actividad de ARCA de la ficha (regla del cliente o tabla
 *     predeterminada; no se usan historial ni palabras, que no son reglas);
 *     Después de la regla del cliente va la marca «Es prestador» de la ficha;
 *  4. la cuenta con el uso «Compras / mercaderías» (rol PURCHASES);
 *  5. ninguna: el importe va a «Partidas pendientes de imputación» y se avisa.
 */
import { suggestByRules, type ClientRule, type RuleActivity } from "../account-rules";

export type PurchaseAccountSource = "INVOICE" | "SUPPLIER" | "PROVIDER" | "ACTIVITY_RULE" | "ROLE" | "SUSPENSE";

/** De dónde sale la cuenta, para las pantallas. */
export const PURCHASE_SOURCE_LABEL: Record<PurchaseAccountSource, string> = {
    INVOICE: "Elegida en el comprobante", SUPPLIER: "Asignada en la ficha", PROVIDER: "Por ser prestador", ACTIVITY_RULE: "Por la actividad de ARCA", ROLE: "Cuenta general del plan", SUSPENSE: "",
};

export interface PlanAccountLite {
    code: string;
    name: string;
    role: string | null;
}

export interface PurchaseAccountInput {
    /** Texto libre del comprobante, p. ej. «5.03.01.04 Alquileres». */
    invoiceText: string | null;
    /** Texto guardado para el proveedor (SupplierPurchaseAccount.account). */
    supplierText: string | null;
    /** Actividades de ARCA de la ficha del proveedor. */
    activities: RuleActivity[];
    clientRules: ClientRule[];
    /** Marcado «Es prestador» (ClientIibbProvider). */
    provider?: boolean;
    /** Cuentas imputables y activas del plan. */
    accounts: PlanAccountLite[];
}

export interface PurchaseAccountResult {
    code: string | null;
    source: PurchaseAccountSource;
    /** Por qué no se usó una opción anterior (para el aviso), si corresponde. */
    reason: string | null;
}

const LEADING_CODE = /^\s*(\d+(?:\.\d+)+)/;

/** Código con que empieza un texto de cuenta («5.03.01.04 Alquileres» → «5.03.01.04»). */
export function leadingCode(text: string | null | undefined): string | null {
    const m = text ? LEADING_CODE.exec(text) : null;
    return m ? m[1] : null;
}

export function resolvePurchaseAccount(input: PurchaseAccountInput): PurchaseAccountResult {
    const valid = new Set(input.accounts.map((a) => a.code));
    const reasons: string[] = [];

    const fromInvoice = leadingCode(input.invoiceText);
    if (fromInvoice && valid.has(fromInvoice)) return { code: fromInvoice, source: "INVOICE", reason: null };
    if (fromInvoice) reasons.push(`la cuenta ${fromInvoice} del comprobante no existe, está inactiva o no es imputable`);

    const fromSupplier = leadingCode(input.supplierText);
    if (fromSupplier && valid.has(fromSupplier)) return { code: fromSupplier, source: "SUPPLIER", reason: reasons[0] ?? null };
    if (fromSupplier) reasons.push(`la cuenta ${fromSupplier} del proveedor no existe, está inactiva o no es imputable`);

    if (input.activities.length > 0 || input.provider) {
        const s = suggestByRules({ category: "PURCHASES", activities: input.activities, accounts: input.accounts.map((a) => ({ code: a.code, name: a.name })), clientRules: input.clientRules, history: [], provider: input.provider });
        const pick = s.imputation;
        if (pick && pick.code && valid.has(pick.code) && (pick.source === "CLIENT_RULE" || pick.source === "PROVIDER" || pick.source === "DEFAULT_TABLE")) {
            return { code: pick.code, source: pick.source === "PROVIDER" ? "PROVIDER" : "ACTIVITY_RULE", reason: reasons[0] ?? (input.invoiceText ? null : "sin cuenta de compras en el comprobante") };
        }
    } else if (!fromInvoice && !fromSupplier) {
        reasons.push("sin cuenta de compras y sin actividades de ARCA en la ficha");
    }

    const role = input.accounts.find((a) => a.role === "PURCHASES");
    if (role) return { code: role.code, source: "ROLE", reason: reasons[0] ?? "sin cuenta de compras ni regla por actividad" };
    return { code: null, source: "SUSPENSE", reason: reasons[0] ?? "sin cuenta de compras y el plan no tiene la cuenta «Compras / mercaderías»" };
}
