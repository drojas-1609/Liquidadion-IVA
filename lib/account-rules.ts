import { DEFAULT_COUNTERPART, DEFAULT_PURCHASE_RULES, resolveCandidate, SUBCONTRACT_ACCOUNT } from "./account-rules-defaults";

/**
 * Sugerencia de cuentas SIN IA externa (decisión del estudio 29/11/2026):
 * reglas del cliente, historial de sus fichas, tabla predeterminada por
 * actividad de ARCA y, como último recurso, coincidencia de palabras.
 * Lógica pura: nunca guarda; la sugerencia sólo llena el formulario.
 *
 * Orden para la cuenta de compras (proveedores):
 *   1. regla del cliente (prefijo más largo) ......... confianza ALTA
 *   2. «Es prestador» (base de IIBB por diferencia): lo que factura es costo del
 *      servicio → Subcontratación de servicios ....... ALTA
 *   3. historial: otra ficha con la misma actividad .. ALTA (2 o más) / MEDIA
 *      (misma clase de 4 dígitos ...................... MEDIA)
 *   4. tabla predeterminada (prefijo más largo) ...... MEDIA
 *   5. palabras de la actividad en el nombre de cuenta BAJA
 * Contrapartida: regla del cliente → la más usada en sus fichas del mismo libro
 * → la predeterminada (Proveedores / Deudores por ventas).
 */

export type Category = "SALES" | "PURCHASES";
export type Confidence = "ALTA" | "MEDIA" | "BAJA";
export type Source = "CLIENT_RULE" | "PROVIDER" | "HISTORY" | "DEFAULT_TABLE" | "KEYWORDS" | "AI";

export interface RuleAccount { code: string; name: string }
export interface RuleActivity { code: string; description: string }
export interface ClientRule { category: string; activityPrefix: string; field: string; accountCode: string }
export interface HistoryRecord { activities: string[]; contraAccountCode: string | null; purchaseAccount: string | null }

export interface Pick {
    /** Código del plan, si la sugerencia es una cuenta del plan. */
    code: string | null;
    /** Texto para el campo (cuenta de compras) o nombre de la cuenta. */
    text: string;
    source: Source;
    confidence: Confidence;
    reason: string;
}

export interface RulesSuggestion { imputation: Pick | null; counterpart: Pick | null }

export interface RulesInput {
    category: Category;
    activities: RuleActivity[];
    accounts: RuleAccount[];
    clientRules: ClientRule[];
    history: HistoryRecord[];
    /** Marcado «Es prestador» (ClientIibbProvider). */
    provider?: boolean;
}

const SOURCE_LABEL: Record<Source, string> = {
    CLIENT_RULE: "regla del cliente",
    PROVIDER: "marcado como prestador",
    HISTORY: "fichas anteriores del cliente",
    DEFAULT_TABLE: "tabla predeterminada",
    KEYWORDS: "coincidencia de palabras",
    AI: "IA (Claude)",
};
export function sourceLabel(s: Source): string { return SOURCE_LABEL[s]; }

export function purchaseText(a: RuleAccount): string {
    return `${a.code} ${a.name}`.slice(0, 120);
}

/** Prefijo más largo (y, a igual largo, de la actividad más prioritaria) que coincide. */
function bestPrefix<T extends { prefix: string }>(rules: T[], activities: RuleActivity[]): { rule: T; activity: RuleActivity } | null {
    let best: { rule: T; activity: RuleActivity; len: number; order: number } | null = null;
    activities.forEach((act, order) => {
        for (const r of rules) {
            if (!act.code.startsWith(r.prefix)) continue;
            if (!best || r.prefix.length > best.len || (r.prefix.length === best.len && order < best.order)) best = { rule: r, activity: act, len: r.prefix.length, order };
        }
    });
    return best ? { rule: (best as { rule: T }).rule, activity: (best as { activity: RuleActivity }).activity } : null;
}

function mostFrequent(values: string[]): { value: string; count: number } | null {
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    let best: { value: string; count: number } | null = null;
    for (const [value, count] of counts) if (!best || count > best.count || (count === best.count && value < best.value)) best = { value, count };
    return best;
}

const STOP = new Set(["venta", "ventas", "servicio", "servicios", "menor", "mayor", "actividad", "actividades", "otros", "otras", "excepto", "productos", "general", "generales", "incluye", "relacionados", "conexas", "tipo", "comercio", "elaboracion", "fabricacion"]);
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const tokens = (s: string) => norm(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 5 && !STOP.has(t));

function keywordPick(activities: RuleActivity[], accounts: RuleAccount[]): { account: RuleAccount; word: string } | null {
    // Sólo cuentas de resultado negativo o de bienes de cambio/insumos para compras.
    const pool = accounts.filter((a) => a.code.startsWith("5.") || a.code.startsWith("1.05."));
    let best: { account: RuleAccount; score: number; word: string } | null = null;
    for (const act of activities) {
        const words = tokens(act.description);
        for (const a of pool) {
            const names = tokens(a.name);
            const hits = words.filter((w) => names.some((n) => n.slice(0, 5) === w.slice(0, 5)));
            if (hits.length > 0 && (!best || hits.length > best.score)) best = { account: a, score: hits.length, word: hits[0] };
        }
        if (best) break; // la actividad principal manda
    }
    return best ? { account: best.account, word: best.word } : null;
}

export function suggestByRules(input: RulesInput): RulesSuggestion {
    const byCode = new Map(input.accounts.map((a) => [a.code, a]));
    const rules = input.clientRules.filter((r) => r.category === input.category);
    const acts = input.activities.filter((a) => /^\d{2,12}$/.test(a.code));

    // ---- Cuenta de compras (sólo proveedores) ----
    let imputation: Pick | null = null;
    if (input.category === "PURCHASES") {
        const own = bestPrefix(rules.filter((r) => r.field === "IMPUTATION" && byCode.has(r.accountCode)).map((r) => ({ ...r, prefix: r.activityPrefix })), acts);
        if (own) {
            const a = byCode.get(own.rule.accountCode) as RuleAccount;
            imputation = { code: a.code, text: purchaseText(a), source: "CLIENT_RULE", confidence: "ALTA", reason: `Actividad ${own.activity.code} (${own.activity.description}): regla del cliente para el prefijo ${own.rule.prefix}.` };
        }
        if (!imputation && input.provider) {
            const a = resolveCandidate([SUBCONTRACT_ACCOUNT], input.accounts);
            if (a) imputation = { code: a.code, text: purchaseText(a), source: "PROVIDER", confidence: "ALTA", reason: "Está marcado como prestador: lo que te factura es costo del servicio." };
        }
        if (!imputation && acts.length > 0) {
            const codes = new Set(acts.map((a) => a.code));
            const exact = input.history.filter((h) => h.purchaseAccount && h.activities.some((c) => codes.has(c))).map((h) => h.purchaseAccount as string);
            const classes = new Set(acts.map((a) => a.code.slice(0, 4)));
            const near = exact.length > 0 ? [] : input.history.filter((h) => h.purchaseAccount && h.activities.some((c) => classes.has(c.slice(0, 4)))).map((h) => h.purchaseAccount as string);
            const top = mostFrequent(exact.length > 0 ? exact : near);
            if (top) {
                const code = top.value.split(" ")[0];
                imputation = {
                    code: byCode.has(code) ? code : null, text: top.value, source: "HISTORY",
                    confidence: exact.length > 0 && top.count >= 2 ? "ALTA" : "MEDIA",
                    reason: `${top.count} ${top.count === 1 ? "proveedor" : "proveedores"} del cliente con ${exact.length > 0 ? "la misma actividad" : "una actividad de la misma clase"} usan esta cuenta.`,
                };
            }
        }
        if (!imputation) {
            const usable = DEFAULT_PURCHASE_RULES.map((r) => ({ ...r, account: resolveCandidate(r.accounts, input.accounts) })).filter((r) => r.account);
            const hit = bestPrefix(usable, acts);
            if (hit) {
                const a = hit.rule.account as RuleAccount;
                imputation = { code: a.code, text: purchaseText(a), source: "DEFAULT_TABLE", confidence: "MEDIA", reason: `Actividad ${hit.activity.code} (${hit.activity.description}): rubro «${hit.rule.label}» de la tabla predeterminada.` };
            }
        }
        if (!imputation) {
            const kw = keywordPick(acts, input.accounts);
            if (kw) imputation = { code: kw.account.code, text: purchaseText(kw.account), source: "KEYWORDS", confidence: "BAJA", reason: `La palabra «${kw.word}» de la actividad coincide con el nombre de la cuenta. Revisala.` };
        }
    }

    // ---- Contrapartida ----
    let counterpart: Pick | null = null;
    const ownC = bestPrefix(rules.filter((r) => r.field === "COUNTERPART" && byCode.has(r.accountCode)).map((r) => ({ ...r, prefix: r.activityPrefix })), acts);
    if (ownC) {
        const a = byCode.get(ownC.rule.accountCode) as RuleAccount;
        counterpart = { code: a.code, text: a.name, source: "CLIENT_RULE", confidence: "ALTA", reason: `Regla del cliente para el prefijo ${ownC.rule.prefix}.` };
    }
    if (!counterpart) {
        const top = mostFrequent(input.history.map((h) => h.contraAccountCode).filter((c): c is string => c !== null && byCode.has(c)));
        if (top) {
            const a = byCode.get(top.value) as RuleAccount;
            counterpart = { code: a.code, text: a.name, source: "HISTORY", confidence: top.count >= 2 ? "ALTA" : "MEDIA", reason: `Es la contrapartida de ${top.count} ${top.count === 1 ? "ficha" : "fichas"} del cliente en este libro.` };
        }
    }
    if (!counterpart) {
        const d = DEFAULT_COUNTERPART[input.category];
        const a = resolveCandidate(d.accounts, input.accounts);
        if (a) counterpart = { code: a.code, text: a.name, source: "DEFAULT_TABLE", confidence: "MEDIA", reason: `Contrapartida predeterminada: ${d.label}.` };
    }
    return { imputation, counterpart };
}
