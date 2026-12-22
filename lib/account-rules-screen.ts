/**
 * Lógica pura de la pantalla «Reglas de cuentas»: arma las filas de la tabla
 * por actividad (predeterminada + regla del cliente) y decide qué se puede
 * guardar desde la edición por fila. Sin acceso a la base ni a React.
 */
import { resolveCandidate, type DefaultRule } from "./account-rules-defaults";

export interface PlanAccount {
    code: string;
    name: string;
}

export interface StoredRule {
    id: string;
    category: string;
    activityPrefix: string;
    field: string;
    accountCode: string;
}

export interface AccountRef {
    code: string;
    label: string;
}

/** Fila de la tabla por actividad (proveedores · cuenta de compras). */
export interface ActivityRow {
    prefix: string;
    label: string;
    candidates: string[];
    /** Cuenta que propone la tabla predeterminada en el plan del cliente. */
    defaultAccount: AccountRef | null;
    /** Regla propia del cliente para este prefijo exacto, si existe. */
    clientRule: { id: string; accountCode: string; accountLabel: string; inPlan: boolean } | null;
}

export const accountLabel = (a: PlanAccount) => `${a.code} · ${a.name}`;

/**
 * Filas de la tabla predeterminada ordenadas por prefijo. Si el cliente tiene
 * una regla de cuenta de compras con el MISMO prefijo, la fila la muestra (es
 * la que usa la sugerencia); si no, muestra la cuenta predeterminada.
 */
export function buildActivityRows(defaults: readonly DefaultRule[], accounts: readonly PlanAccount[], rules: readonly StoredRule[]): ActivityRow[] {
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    const own = new Map(rules.filter((r) => r.category === "PURCHASES" && r.field === "IMPUTATION").map((r) => [r.activityPrefix, r]));
    return [...defaults]
        .sort((a, b) => a.prefix.localeCompare(b.prefix))
        .map((d) => {
            const def = resolveCandidate(d.accounts, accounts);
            const rule = own.get(d.prefix);
            const ruleAcc = rule ? byCode.get(rule.accountCode) : undefined;
            return {
                prefix: d.prefix,
                label: d.label,
                candidates: [...d.accounts],
                defaultAccount: def ? { code: def.code, label: accountLabel(def) } : null,
                clientRule: rule
                    ? { id: rule.id, accountCode: rule.accountCode, accountLabel: ruleAcc ? accountLabel(ruleAcc) : `${rule.accountCode} (no está en el plan o no es imputable)`, inPlan: !!ruleAcc }
                    : null,
            };
        });
}

/** Cuenta vigente de la fila: la regla del cliente si existe, si no la predeterminada. */
export function currentCode(row: Pick<ActivityRow, "defaultAccount" | "clientRule">): string | null {
    return row.clientRule ? row.clientRule.accountCode : (row.defaultAccount?.code ?? null);
}

/** Se puede guardar si se eligió una cuenta válida del plan distinta de la vigente. */
export function canSaveRow(draft: string, current: string | null, accounts: readonly AccountRef[]): boolean {
    return draft !== "" && draft !== current && accounts.some((a) => a.code === draft);
}

/** Cuerpo del POST /api/clients/[id]/account-rules para una fila. */
export function ruleBody(row: { category: "SALES" | "PURCHASES"; field: "IMPUTATION" | "COUNTERPART"; prefix: string }, accountCode: string) {
    return { category: row.category, field: row.field, activityPrefix: row.prefix, accountCode };
}

/** Mensaje para mostrar en la fila cuando el guardado falla. */
export function saveErrorMessage(status: number, body: unknown): string {
    const msg = (body as { error?: { message?: unknown } } | null)?.error?.message;
    if (status === 401) return "Tu sesión venció. Volvé a ingresar y probá de nuevo.";
    if (status === 403) return "No tenés permiso para cambiar las reglas de este cliente.";
    if (status < 500 && typeof msg === "string" && msg.trim() !== "") return `No se guardó: ${msg}.`;
    return "No se pudo guardar. Probá de nuevo.";
}
