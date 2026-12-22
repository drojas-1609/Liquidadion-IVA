/**
 * Cuerpo de POST /api/clients/[id]/account-rules (regla de sugerencia de
 * cuentas del cliente). Validación pura.
 */
export interface AccountRuleInput {
    category: "SALES" | "PURCHASES";
    activityPrefix: string;
    field: "IMPUTATION" | "COUNTERPART";
    accountCode: string;
}

type Bad = { ok: false; field: string; error: string };

export function parseAccountRuleInput(body: unknown): { ok: true; data: AccountRuleInput } | Bad {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, field: "activityPrefix", error: "cuerpo inválido" };
    const b = body as Record<string, unknown>;
    const extra = Object.keys(b).find((k) => !["category", "activityPrefix", "field", "accountCode"].includes(k));
    if (extra) return { ok: false, field: extra, error: "campo no admitido" };
    if (b.category !== "SALES" && b.category !== "PURCHASES") return { ok: false, field: "category", error: "libro inválido" };
    if (b.field !== "IMPUTATION" && b.field !== "COUNTERPART") return { ok: false, field: "field", error: "tipo de cuenta inválido" };
    if (b.field === "IMPUTATION" && b.category !== "PURCHASES") return { ok: false, field: "field", error: "la cuenta de compras es sólo para proveedores" };
    const prefix = typeof b.activityPrefix === "string" ? b.activityPrefix.trim() : "";
    if (!/^\d{2,6}$/.test(prefix)) return { ok: false, field: "activityPrefix", error: "escribí de 2 a 6 dígitos del código de actividad de ARCA" };
    const code = typeof b.accountCode === "string" ? b.accountCode.trim() : "";
    if (code === "" || code.length > 20) return { ok: false, field: "accountCode", error: "elegí una cuenta del plan" };
    return { ok: true, data: { category: b.category, activityPrefix: prefix, field: b.field, accountCode: code } };
}
