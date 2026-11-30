/**
 * Imputación automática de los movimientos de un extracto (funciones puras).
 *
 * Orden (gana la primera que acierta):
 *  1. Transferencia propia: CBU/CVU de otra cuenta del cliente o su propio CUIT.
 *  2. Regla aprendida del cliente (MovementRule): la más específica.
 *  3. CUIT válido en la descripción → ficha (cuenta contrapartida de la ficha).
 *  4. Reglas predeterminadas de gastos e impuestos bancarios.
 *  5. Nombre de una ficha contenido en la descripción → sugerencia.
 *  6. Sin coincidencia (decisión del estudio, 29/11/2026): los cobros van a
 *     Deudores por ventas (cuenta colectiva) y los pagos a Proveedores como
 *     sugerencia para revisar; el resto queda pendiente.
 *
 * Ninguna imputación por nombre o por defecto de un pago queda confirmada sola.
 */
import { cuitCheckDigit } from "../cuit";
import { resolveCandidate } from "../account-rules-defaults";
import type { AccountRole } from "../accounting/chart-models";

export type MovementStatus = "PENDING" | "SUGGESTED" | "CONFIRMED";
export type MovementTarget = "COUNTERPARTY" | "ACCOUNT" | "OWN_TRANSFER";
export type MatchSource = "RULE" | "CUIT" | "NAME" | "DEFAULT" | "MANUAL" | "OWN";

export interface MovementInput {
    description: string;
    /** Con signo: positivo = entrada. */
    amount: { isPositive(): boolean; isNegative(): boolean };
}

export interface RuleInput {
    id: string;
    financialAccountId: string | null;
    direction: "IN" | "OUT" | "ANY";
    pattern: string;
    target: MovementTarget;
    counterpartyId: string | null;
    accountCode: string | null;
}

export interface CounterpartyInput {
    id: string;
    docNumber: string;
    name: string;
    category: string | null;
    contraAccountCode: string | null;
}

export interface PlanAccount {
    code: string;
    name: string;
    role: string | null;
}

export interface MatchContext {
    financialAccountId: string;
    /** CBU/CVU/números de las OTRAS cuentas del cliente (sólo dígitos). */
    ownAccountRefs: string[];
    clientCuit: string;
    rules: RuleInput[];
    counterparties: CounterpartyInput[];
    /** Cuentas imputables y activas del plan del cliente. */
    accounts: PlanAccount[];
}

export interface MatchResult {
    status: MovementStatus;
    target: MovementTarget | null;
    counterpartyId: string | null;
    accountCode: string | null;
    matchSource: MatchSource | null;
    ruleId: string | null;
}

const PENDING: MatchResult = { status: "PENDING", target: null, counterpartyId: null, accountCode: null, matchSource: null, ruleId: null };

/** Mayúsculas, sin tildes ni signos, espacios simples. */
export function normalizeText(v: string): string {
    return v
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, " ")
        .trim();
}

const STOP_WORDS = new Set(["SA", "SRL", "SAS", "SH", "SCA", "SAU", "DE", "LA", "EL", "LOS", "LAS", "DEL", "Y"]);

/** Palabras significativas de un nombre (sin forma societaria, artículos ni números). */
export function nameTokens(name: string): string[] {
    return normalizeText(name).split(" ").filter((t) => t.length >= 2 && !STOP_WORDS.has(t) && !/^\d+$/.test(t));
}

/** CUIT con dígito verificador válido dentro de un texto (con o sin guiones). */
export function cuitsIn(text: string): string[] {
    const out = new Set<string>();
    for (const m of text.matchAll(/\b(\d{2})-?(\d{8})-?(\d)\b/g)) {
        const c = `${m[1]}${m[2]}${m[3]}`;
        if (/^(20|23|24|27|30|33|34)/.test(c) && cuitCheckDigit(c.slice(0, 10)) === Number(c[10])) out.add(c);
    }
    return [...out];
}

// ── Reglas predeterminadas (el estudio las reemplaza con reglas propias) ────

interface DefaultRule {
    re: RegExp;
    direction: "IN" | "OUT" | "ANY";
    role?: AccountRole;
    names?: string[];
    status: Exclude<MovementStatus, "PENDING">;
}

/** Gastos, impuestos y conceptos bancarios reconocibles por el texto normalizado. */
export const DEFAULT_ACCOUNT_RULES: readonly DefaultRule[] = [
    { re: /\bLEY ?25 ?413\b|\bIMP(UESTO)? (S )?DEB(ITOS)? Y CRED/, direction: "ANY", role: "IDCB_EXPENSE", status: "CONFIRMED" },
    { re: /\bPERCEP(CION)? IVA\b|\bIVA RG 4240\b|\bIVA RG 2408\b/, direction: "OUT", role: "VAT_PERCEPTIONS", status: "CONFIRMED" },
    { re: /\bPERC(EPCION)? ING(RESOS)? BRUTOS\b|\bIIBB SERV DIGITALES\b/, direction: "OUT", role: "IIBB_PERCEPTIONS", status: "SUGGESTED" },
    // Resúmenes de tarjeta: «IIBB PERCEP-BSAS 2,00%».
    { re: /\bIIBB PERCEP/, direction: "OUT", role: "IIBB_PERCEPTIONS", status: "CONFIRMED" },
    { re: /\bSIRCREB\b|\bRECAUDACION IIBB\b/, direction: "OUT", role: "IIBB_SIRCREB", status: "CONFIRMED" },
    { re: /\bRG 5617\b/, direction: "OUT", role: "NATIONAL_PERCEPTIONS", status: "CONFIRMED" },
    { re: /\bRETEN(CION)? I ?V ?A\b/, direction: "OUT", role: "VAT_RETENTIONS", status: "SUGGESTED" },
    { re: /\bIMPORTE IVA\b|\bIVA 21 REG\b|\bIVA 21 (S )?COM|^I V A\b|^IVA\b/, direction: "OUT", role: "VAT_CREDIT", status: "SUGGESTED" },
    { re: /\bCOMIS(ION)?\b|\bMANTENIMIENTO\b|\bSELLOS\b|\bCOBRO DE INTERES\b|\bINTERES(ES)? (POR )?DESCUBIERTO\b/, direction: "OUT", role: "BANK_FEES", status: "CONFIRMED" },
    { re: /^INTERESES\b|\bINTERESES (DEUDORES|PRESTAMO|FINANCIACION)\b/, direction: "OUT", names: ["Intereses pagados"], status: "SUGGESTED" },
    { re: /\bRENDIMIENTOS?\b|\bPAGO INTERES POR SALDO\b|\bINTERES(ES)? CAPITALIZADOS?\b/, direction: "IN", names: ["Rendimientos de billeteras virtuales y FCI", "Intereses ganados"], status: "CONFIRMED" },
    { re: /\bREINTEGRO\b|\bPROMOCION\b|\bBONIFICACION\b/, direction: "IN", names: ["Otros ingresos"], status: "SUGGESTED" },
    { re: /\bPM TOT RES\b|\bPAGO TARJETA\b|\bPAGO DE RESUMEN TARJETA\b|\bPAGO RESUMEN\b|\bDEB LIQ MASTER|\bDEB LIQ VISA/, direction: "OUT", names: ["Tarjeta de crédito a pagar"], status: "CONFIRMED" },
    { re: /\bALTA PRESTAMO\b|\bACREDITACION PRESTAMO\b/, direction: "IN", names: ["Préstamos bancarios"], status: "SUGGESTED" },
    { re: /\bLIQUIDACION TITULOS\b|\bTITULOS PUBLICOS\b/, direction: "ANY", names: ["Títulos públicos y obligaciones negociables"], status: "SUGGESTED" },
    { re: /\bRETIRO DE DINERO\b|\bEXTRACCION\b/, direction: "OUT", role: "CASH", status: "SUGGESTED" },
];

/** Cobros típicos (transferencias y liquidaciones recibidas). */
const COLLECTION_RE = /\bTRANSFERENCIAS?\b|\bTRANSF\b|\bPIX\b|\bLIQUIDACION DE DINERO\b|\bDEBIN\b|\bCR LIQ\b|\bDEPOSITO\b|\bCOBRO\b|\bACREDITACION\b/;
/** Pagos típicos a terceros. */
const PAYMENT_RE = /\bTRANSFERENCIAS?\b|\bTRANSF\b|\bPAGO\b|\bCOMPRA\b|\bDEB TRAN\b|\bDEB(ITO)? AUTOM\b/;

function byRole(accounts: readonly PlanAccount[], role: AccountRole): string | null {
    return accounts.find((a) => a.role === role)?.code ?? null;
}

function accountFor(rule: Pick<DefaultRule, "role" | "names">, accounts: readonly PlanAccount[]): string | null {
    if (rule.role) return byRole(accounts, rule.role);
    if (rule.names) return resolveCandidate(rule.names, accounts)?.code ?? null;
    return null;
}

/** Cuenta contrapartida de una ficha: la propia o la del libro (Proveedores / Deudores por ventas). */
export function counterpartAccount(cp: Pick<CounterpartyInput, "category" | "contraAccountCode">, inflow: boolean, accounts: readonly PlanAccount[]): string | null {
    if (cp.contraAccountCode && accounts.some((a) => a.code === cp.contraAccountCode)) return cp.contraAccountCode;
    const role: AccountRole = cp.category === "SALES" ? "CUSTOMERS" : cp.category === "PURCHASES" ? "SUPPLIERS" : inflow ? "CUSTOMERS" : "SUPPLIERS";
    return byRole(accounts, role);
}

const dirOk = (d: "IN" | "OUT" | "ANY", inflow: boolean) => d === "ANY" || (d === "IN") === inflow;

/** Imputa un movimiento según el contexto del cliente. */
export function matchMovement(m: MovementInput, ctx: MatchContext): MatchResult {
    const text = normalizeText(m.description);
    const digitsOnly = m.description.replace(/\D/g, "");
    const inflow = m.amount.isPositive();

    // 1. Transferencia propia (una punta: queda como sugerencia hasta ver la otra).
    const ownRef = ctx.ownAccountRefs.some((r) => r.length >= 8 && digitsOnly.includes(r));
    const ownCuit = cuitsIn(m.description).includes(ctx.clientCuit) || /\bTIT\b/.test(text);
    if (ownRef || /\bCOMPENSACION ENTRE CUENTAS\b/.test(text) || (ownCuit && /\bTRANSF|\bDEBIN\b|\bDEB TRAN\b/.test(text))) {
        return { status: "SUGGESTED", target: "OWN_TRANSFER", counterpartyId: null, accountCode: null, matchSource: "OWN", ruleId: null };
    }

    // 2. Reglas aprendidas (patrón comparado con la descripción sin números largos, igual que se guarda):
    //    primero las de esta cuenta, luego el patrón más largo.
    const plain = rulePatternFrom(m.description);
    const rule = ctx.rules
        .filter((r) => (r.financialAccountId === null || r.financialAccountId === ctx.financialAccountId) && dirOk(r.direction, inflow) && r.pattern.length >= 3 && plain.includes(r.pattern))
        .sort((a, b) => Number(b.financialAccountId !== null) - Number(a.financialAccountId !== null) || b.pattern.length - a.pattern.length)[0];
    if (rule) {
        if (rule.target === "OWN_TRANSFER") return { status: "CONFIRMED", target: "OWN_TRANSFER", counterpartyId: null, accountCode: null, matchSource: "RULE", ruleId: rule.id };
        if (rule.target === "ACCOUNT" && rule.accountCode) return { status: "CONFIRMED", target: "ACCOUNT", counterpartyId: null, accountCode: rule.accountCode, matchSource: "RULE", ruleId: rule.id };
        const cp = ctx.counterparties.find((c) => c.id === rule.counterpartyId);
        if (cp) return { status: "CONFIRMED", target: "COUNTERPARTY", counterpartyId: cp.id, accountCode: counterpartAccount(cp, inflow, ctx.accounts), matchSource: "RULE", ruleId: rule.id };
    }

    // 3. CUIT válido en la descripción → ficha.
    for (const c of cuitsIn(m.description)) {
        const cp = ctx.counterparties.find((x) => x.docNumber === c);
        if (cp) return { status: "CONFIRMED", target: "COUNTERPARTY", counterpartyId: cp.id, accountCode: counterpartAccount(cp, inflow, ctx.accounts), matchSource: "CUIT", ruleId: null };
    }

    // 4. Gastos e impuestos bancarios.
    for (const d of DEFAULT_ACCOUNT_RULES) {
        if (!dirOk(d.direction, inflow) || !d.re.test(text)) continue;
        const code = accountFor(d, ctx.accounts);
        if (code) return { status: d.status, target: "ACCOUNT", counterpartyId: null, accountCode: code, matchSource: "DEFAULT", ruleId: null };
    }

    // 5. Nombre de una ficha en la descripción (todas sus palabras significativas, al menos dos).
    const words = new Set(text.split(" "));
    const byName = ctx.counterparties
        .map((cp) => ({ cp, tokens: nameTokens(cp.name) }))
        .filter(({ tokens }) => tokens.length >= 2 && tokens.every((t) => words.has(t)))
        .sort((a, b) => b.tokens.length - a.tokens.length);
    if (byName.length > 0 && (byName.length === 1 || byName[0].tokens.length > byName[1].tokens.length)) {
        const cp = byName[0].cp;
        return { status: "SUGGESTED", target: "COUNTERPARTY", counterpartyId: cp.id, accountCode: counterpartAccount(cp, inflow, ctx.accounts), matchSource: "NAME", ruleId: null };
    }

    // 6. Sin coincidencia: cobros a Deudores por ventas; pagos a Proveedores para revisar.
    if (inflow && COLLECTION_RE.test(text)) {
        const code = byRole(ctx.accounts, "CUSTOMERS");
        if (code) return { status: "CONFIRMED", target: "ACCOUNT", counterpartyId: null, accountCode: code, matchSource: "DEFAULT", ruleId: null };
    }
    if (!inflow && PAYMENT_RE.test(text)) {
        const code = byRole(ctx.accounts, "SUPPLIERS");
        if (code) return { status: "SUGGESTED", target: "ACCOUNT", counterpartyId: null, accountCode: code, matchSource: "DEFAULT", ruleId: null };
    }
    return PENDING;
}

/**
 * Patrón para «Recordar» una imputación: la descripción normalizada sin
 * números largos (referencias, CBU, importes), recortada a 120 caracteres.
 */
export function rulePatternFrom(description: string): string {
    return normalizeText(description)
        .split(" ")
        .filter((t) => !/^\d{4,}$/.test(t))
        .join(" ")
        .slice(0, 120)
        .trim();
}
