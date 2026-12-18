/**
 * Estado de flujo de efectivo — etapa EECC E4c.
 * Lógica pura, sin base de datos.
 *
 * Fuente (especificación v1.2 del estudio, 8.5 y control X10; RT 54):
 *  · Efectivo = cuentas clasificadas como efectivo o equivalente de efectivo.
 *  · Siempre método directo. Presentación sintética para entes pequeños
 *    (RT 54 ¶666, opción de quien ajusta por inflación; criterio del estudio:
 *    sólo EP): operativas en un total; inversión y financiación por concepto,
 *    más de lo mínimo que pide el ¶666. Exige la nota del ¶670. Los demás entes
 *    detallan las operativas (cobros a clientes, pagos a proveedores, al
 *    personal, del impuesto a las ganancias —¶662—, de otros impuestos,
 *    intereses y otros).
 *  · Cada asiento que mueve efectivo se clasifica por sus contrapartidas: el
 *    efectivo que corresponde a cada clase es la suma (cambiada de signo) de las
 *    contrapartidas de esa clase, así un asiento mixto (cuota de préstamo con
 *    intereses) se reparte exacto. Lo que no se deduce (contrapartida sin
 *    clasificación, p. ej. resultados no asignados) lo elige el contador;
 *    mientras tanto bloquea (principio P1: no inventar).
 *  · Moneda de cierre: cada flujo con el índice de su mes; el efectivo al inicio
 *    con el del cierre anterior. Los resultados financieros y por tenencia del
 *    efectivo, incluido el RECPAM, van a operativas sin la conciliación del
 *    ¶659 (¶661 b, quien ajusta por inflación): son la diferencia entre el
 *    efectivo al cierre y el inicio más los flujos.
 *
 * Convención de entrada: saldo deudor positivo (un ingreso de efectivo es un débito).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { CashFlowClass, EspGroup, ErGroup, ExpenseNature } from "./catalog";

type Dec = Prisma.Decimal;

export const EFE_ACTIVITIES = ["OPERATING", "INVESTING", "FINANCING"] as const;
export type EfeActivity = (typeof EFE_ACTIVITIES)[number];
export const EFE_ACTIVITY_LABEL: Record<EfeActivity, string> = {
    OPERATING: "Actividades operativas", INVESTING: "Actividades de inversión", FINANCING: "Actividades de financiación",
};

/** Conceptos (renglones) de cada actividad, en el orden del estado. */
export const EFE_CONCEPTS = [
    "OP_CUSTOMERS", "OP_SUPPLIERS", "OP_PAYROLL", "OP_TAXES", "OP_INCOME_TAX", "OP_INTEREST", "OP_OTHER", "OP_CASH_RESULTS",
    "INV_FIXED_ASSETS_OUT", "INV_FIXED_ASSETS_IN", "INV_INTANGIBLES_OUT", "INV_INTANGIBLES_IN", "INV_INVESTMENTS_OUT", "INV_INVESTMENTS_IN", "INV_OTHER",
    "FIN_CONTRIBUTIONS", "FIN_LOANS_IN", "FIN_LOANS_OUT", "FIN_PARTNERS_IN", "FIN_PARTNERS_OUT", "FIN_DIVIDENDS", "FIN_OTHER",
] as const;
export type EfeConcept = (typeof EFE_CONCEPTS)[number];
export const EFE_CONCEPT_LABEL: Record<EfeConcept, string> = {
    OP_CUSTOMERS: "Cobros por ventas de bienes y servicios",
    OP_SUPPLIERS: "Pagos a proveedores de bienes y servicios",
    OP_PAYROLL: "Pagos al personal y cargas sociales",
    OP_TAXES: "Pagos de otros impuestos",
    OP_INCOME_TAX: "Pagos del impuesto a las ganancias",
    OP_INTEREST: "Pagos y cobros de intereses",
    OP_OTHER: "Otros cobros y pagos operativos",
    OP_CASH_RESULTS: "Resultados financieros y por tenencia generados por el efectivo (incluido el RECPAM)",
    INV_FIXED_ASSETS_OUT: "Pagos por compras de bienes de uso",
    INV_FIXED_ASSETS_IN: "Cobros por ventas de bienes de uso",
    INV_INTANGIBLES_OUT: "Pagos por compras de activos intangibles",
    INV_INTANGIBLES_IN: "Cobros por ventas de activos intangibles",
    INV_INVESTMENTS_OUT: "Pagos por adquisición de inversiones",
    INV_INVESTMENTS_IN: "Cobros por venta o rescate de inversiones",
    INV_OTHER: "Otros cobros y pagos de inversión",
    FIN_CONTRIBUTIONS: "Aportes de los socios",
    FIN_LOANS_IN: "Préstamos obtenidos",
    FIN_LOANS_OUT: "Pagos de préstamos",
    FIN_PARTNERS_IN: "Préstamos recibidos de socios",
    FIN_PARTNERS_OUT: "Pagos de préstamos a socios",
    FIN_DIVIDENDS: "Pago de dividendos",
    FIN_OTHER: "Otros cobros y pagos de financiación",
};
const ACTIVITY_OF = (c: EfeConcept): EfeActivity => c.startsWith("OP_") ? "OPERATING" : c.startsWith("INV_") ? "INVESTING" : "FINANCING";
export const efeConceptActivity = ACTIVITY_OF;

/** Lo que puede elegir el contador para el efectivo de un asiento que no se deduce de sus cuentas. */
export const EFE_CHOICES = ["OP_OTHER", "INV_OTHER", "FIN_DIVIDENDS", "FIN_CONTRIBUTIONS", "FIN_OTHER"] as const satisfies readonly EfeConcept[];
export type EfeChoice = (typeof EFE_CHOICES)[number];
export const isEfeChoice = (v: unknown): v is EfeChoice => typeof v === "string" && (EFE_CHOICES as readonly string[]).includes(v);

export interface EfeAccount {
    id: string; code: string; name: string; espGroup: EspGroup | null; erGroup: ErGroup | null;
    expenseNature: ExpenseNature | null; cashFlow: CashFlowClass | null; relatedParty: boolean;
}
export interface EfeEntry { id: string; number: number; date: string; description: string; lines: { accountId: string; amount: Dec }[] }
export type EfeRowKey = "OPENING" | "CLOSING" | "CHANGE" | EfeConcept | `TOTAL_${EfeActivity}`;

/** Totales del ejercicio anterior por renglón, ya reexpresados a la moneda de cierre actual. */
export interface EfePrior {
    /** true: trae cada renglón (ejercicio anterior en la app); false: sólo el efectivo al inicio y al cierre (PDF). */
    breakdown: boolean;
    rows: Partial<Record<EfeRowKey, Dec>>;
}

export interface EfeInput {
    fiscalYear: { startDate: string; endDate: string };
    accounts: readonly EfeAccount[];
    /** Saldos del efectivo al inicio (en moneda del cierre anterior). Primer ejercicio: vacío. */
    openingCash: ReadonlyMap<string, Dec>;
    /** Saldos del efectivo al cierre (libro ajustado). */
    closingCash: ReadonlyMap<string, Dec>;
    indices: ReadonlyMap<string, Dec>;
    /** Asientos del libro histórico del ejercicio, sin la apertura. */
    entries: readonly EfeEntry[];
    choices: ReadonlyMap<string, EfeChoice>;
    /** Presentación sintética (ente pequeño, RT 54 ¶666). */
    synthetic: boolean;
    /** Caja y bancos (y equivalentes) del estado de situación patrimonial, para el control X10. */
    espCash: Dec;
    prior: EfePrior | null;
}

export interface EfeRow { key: EfeRowKey; label: string; subtotal: boolean; current: Dec; prior: Dec | null }
export interface EfeSection { activity: EfeActivity; label: string; rows: EfeRow[]; total: EfeRow }
export interface EfeClassified { entryId: string; number: number; date: string; description: string; amount: Dec; choice: EfeChoice | null }
export interface EfeIssue { level: "BLOCK" | "WARN"; code: string; message: string; entryId?: string }
export interface EfeControl { code: string; label: string; ok: boolean; difference: Dec; detail: string }
export interface EfeResult {
    synthetic: boolean;
    opening: EfeRow; closing: EfeRow; change: EfeRow;
    sections: EfeSection[];
    classified: EfeClassified[];
    priorBreakdown: boolean;
    controls: EfeControl[];
    issues: EfeIssue[];
    blocked: boolean;
}

const monthOf = (iso: string) => iso.slice(0, 7);
function previousMonth(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(0);
    return d.toISOString().slice(0, 7);
}
const fmtDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
export const isCashAccount = (a: Pick<EfeAccount, "cashFlow">) => a.cashFlow === "CASH" || a.cashFlow === "CASH_EQUIVALENT";

/** Concepto del efectivo que corresponde a una contrapartida de una clase dada (`flow`: efectivo, ingreso positivo). */
function conceptOf(a: EfeAccount, cls: EfeActivity, flow: Dec): EfeConcept {
    const inflow = flow.isPositive();
    const g = a.espGroup;
    if (cls === "INVESTING") {
        if (g === "FIXED_ASSETS") return inflow ? "INV_FIXED_ASSETS_IN" : "INV_FIXED_ASSETS_OUT";
        if (g === "INTANGIBLES") return inflow ? "INV_INTANGIBLES_IN" : "INV_INTANGIBLES_OUT";
        if (g === "INVESTMENTS") return inflow ? "INV_INVESTMENTS_IN" : "INV_INVESTMENTS_OUT";
        return "INV_OTHER";
    }
    if (cls === "FINANCING") {
        if (g === "EQ_CAPITAL" || g === "EQ_CONTRIBUTIONS" || g === "EQ_CAPITAL_ADJ" || g === "EQ_CONTRIBUTIONS_ADJ") return "FIN_CONTRIBUTIONS";
        if (a.relatedParty) return inflow ? "FIN_PARTNERS_IN" : "FIN_PARTNERS_OUT";
        if (g === "LOANS") return inflow ? "FIN_LOANS_IN" : "FIN_LOANS_OUT";
        return "FIN_OTHER";
    }
    if (g === "TRADE_RECEIVABLES" || a.erGroup === "SALES") return "OP_CUSTOMERS";
    if (g === "TRADE_PAYABLES" || a.erGroup === "COST" || g === "INVENTORIES") return "OP_SUPPLIERS";
    if (g === "PAYROLL_PAYABLES" || a.expenseNature === "SALARIES" || a.expenseNature === "SOCIAL_CHARGES" || a.expenseNature === "STAFF_OTHER") return "OP_PAYROLL";
    // El impuesto a las ganancias pagado va por separado (RT 54 ¶662 b).
    if (a.erGroup === "INCOME_TAX" || ((g === "TAX_PAYABLES" || g === "TAX_CREDITS") && /ganancias/i.test(a.name))) return "OP_INCOME_TAX";
    if (g === "TAX_PAYABLES" || g === "TAX_CREDITS" || a.expenseNature === "IIBB" || a.expenseNature === "OTHER_TAXES") return "OP_TAXES";
    if (a.expenseNature === "INTEREST" || a.erGroup === "FINANCING") return "OP_INTEREST";
    if (a.erGroup === "FIN_HOLDING") return "OP_CASH_RESULTS";
    return "OP_OTHER";
}
/** Contrapartidas que el atributo deja sin clase de flujo (resultados no asignados, reservas…). */
function activityOf(a: EfeAccount | undefined): EfeActivity | null {
    if (!a || !a.cashFlow || isCashAccount(a)) return null;
    return a.cashFlow as EfeActivity;
}

export function computeCashFlow(input: EfeInput): EfeResult {
    const issues: EfeIssue[] = [];
    const block = (code: string, message: string, extra: Partial<EfeIssue> = {}) => issues.push({ level: "BLOCK", code, message, ...extra });
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const isCash = (id: string) => { const a = byId.get(id); return a ? isCashAccount(a) : false; };
    const closeIndex = input.indices.get(monthOf(input.fiscalYear.endDate)) ?? null;
    const coef = (m: string): Dec | null => {
        const i = input.indices.get(m);
        return closeIndex && closeIndex.isPositive() && i && i.isPositive() ? closeIndex.div(i) : null;
    };
    const missingIndex = new Set<string>();
    const flows = new Map<EfeConcept, Dec>();
    const add = (c: EfeConcept, v: Dec) => flows.set(c, (flows.get(c) ?? ZERO).add(v));
    const classified: EfeClassified[] = [];

    for (const e of [...input.entries].sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number)) {
        if (e.date < input.fiscalYear.startDate || e.date > input.fiscalYear.endDate) continue;
        const cash = sum(e.lines.filter((l) => isCash(l.accountId)).map((l) => l.amount));
        if (cash.isZero()) continue; // no mueve efectivo, o es una transferencia entre cuentas de efectivo
        const c = coef(monthOf(e.date));
        if (!c) { missingIndex.add(monthOf(e.date)); continue; }
        // Efectivo de cada contrapartida = su importe cambiado de signo.
        const byConcept = new Map<EfeConcept, Dec>();
        let unclassified = ZERO;
        for (const l of e.lines) {
            if (l.amount.isZero() || isCash(l.accountId)) continue;
            const a = byId.get(l.accountId);
            const cls = activityOf(a);
            const flow = l.amount.neg();
            if (!cls || !a) { unclassified = unclassified.add(flow); continue; }
            const k = conceptOf(a, cls, flow);
            byConcept.set(k, (byConcept.get(k) ?? ZERO).add(flow));
        }
        for (const [k, v] of byConcept) add(k, v.mul(c));
        if (!unclassified.isZero()) {
            const choice = input.choices.get(e.id) ?? null;
            classified.push({ entryId: e.id, number: e.number, date: e.date, description: e.description, amount: unclassified, choice });
            if (choice) add(choice, unclassified.mul(c));
            else block("EFE_PENDING", `El asiento N.º ${e.number} del ${fmtDate(e.date)} (${e.description}) mueve efectivo contra cuentas sin clasificación de flujo: elegí a qué actividad corresponde.`, { entryId: e.id });
        }
    }

    // Efectivo al inicio (reexpresado desde el cierre anterior) y al cierre.
    const openingMonth = previousMonth(input.fiscalYear.startDate);
    const openingNominal = sum([...input.openingCash].filter(([id]) => isCash(id)).map(([, v]) => v));
    let openingRestated = ZERO;
    if (!openingNominal.isZero()) {
        const oc = coef(openingMonth);
        if (!oc) missingIndex.add(openingMonth);
        else openingRestated = openingNominal.mul(oc);
    }
    const closing = roundMoney(sum([...input.closingCash].filter(([id]) => isCash(id)).map(([, v]) => v)));
    const opening = roundMoney(openingRestated);
    if (missingIndex.size) block("INDEX_MISSING", `INFORMACIÓN FALTANTE: índices FACPCE de ${[...missingIndex].sort().join(", ")} para reexpresar el flujo de efectivo.`);

    // Renglones redondeados; los resultados del efectivo (con el RECPAM) cierran la variación.
    const rounded = new Map<EfeConcept, Dec>();
    for (const [k, v] of flows) if (k !== "OP_CASH_RESULTS") rounded.set(k, roundMoney(v));
    const change = closing.sub(opening);
    const cashResults = change.sub(sum([...rounded.values()]));
    if (!cashResults.isZero() || flows.has("OP_CASH_RESULTS")) rounded.set("OP_CASH_RESULTS", cashResults);

    const prior = input.prior;
    const p = (k: EfeRowKey) => prior?.rows[k] ?? null;
    const row = (key: EfeRowKey, label: string, current: Dec, subtotal = false): EfeRow => ({ key, label, subtotal, current, prior: p(key) });
    const sections: EfeSection[] = EFE_ACTIVITIES.map((activity) => {
        const concepts = EFE_CONCEPTS.filter((k) => ACTIVITY_OF(k) === activity && (rounded.has(k) || (prior?.breakdown && prior.rows[k] !== undefined)));
        const total = sum(concepts.map((k) => rounded.get(k) ?? ZERO));
        const totalKey = `TOTAL_${activity}` as const;
        const totalLabel = `Flujo neto de efectivo generado por (utilizado en) las ${EFE_ACTIVITY_LABEL[activity].toLowerCase()}`;
        // Sintética: las operativas en un solo renglón (el total).
        const rows = activity === "OPERATING" && input.synthetic ? [] : concepts.map((k) => row(k, EFE_CONCEPT_LABEL[k], rounded.get(k) ?? ZERO));
        return { activity, label: EFE_ACTIVITY_LABEL[activity], rows, total: row(totalKey, totalLabel, total, true) };
    });

    // X10: inicio + variación = cierre = caja y bancos del ESP; suma de actividades = variación; inicio = cierre anterior.
    const controls: EfeControl[] = [];
    const ctl = (label: string, a: Dec, b: Dec, tolerance = ZERO) => {
        const difference = a.sub(b);
        controls.push({ code: "X10", label, ok: difference.abs().lte(tolerance), difference, detail: `${a.toFixed(2)} vs ${b.toFixed(2)}` });
    };
    ctl("Efectivo al cierre = caja y bancos (y equivalentes) del estado de situación patrimonial", closing, roundMoney(input.espCash));
    ctl("Suma de las actividades = variación del efectivo", sum(sections.map((s) => s.total.current)), change);
    const priorClosing = prior?.rows.CLOSING ?? null;
    if (priorClosing) ctl("Efectivo al inicio = efectivo al cierre del ejercicio anterior", opening, priorClosing, D("0.01"));

    const blocked = issues.some((i) => i.level === "BLOCK") || controls.some((x) => !x.ok);
    return {
        synthetic: input.synthetic,
        opening: row("OPENING", "Efectivo al inicio del ejercicio", opening, true),
        closing: row("CLOSING", "Efectivo al cierre del ejercicio", closing, true),
        change: row("CHANGE", "Aumento (disminución) neta del efectivo", change, true),
        sections, classified, priorBreakdown: prior?.breakdown ?? false, controls, issues, blocked,
    };
}

/** Totales por renglón, para el comparativo del ejercicio siguiente (en la moneda de cierre de este ejercicio). */
export function cashFlowTotals(r: EfeResult): Partial<Record<EfeRowKey, Dec>> {
    const out: Partial<Record<EfeRowKey, Dec>> = { OPENING: r.opening.current, CLOSING: r.closing.current, CHANGE: r.change.current };
    for (const s of r.sections) {
        out[s.total.key] = s.total.current;
        for (const x of s.rows) out[x.key] = x.current;
    }
    return out;
}

const s2 = (d: Dec | null) => (d === null ? null : d.toFixed(2));
const rowOut = (x: EfeRow) => ({ key: x.key, label: x.label, subtotal: x.subtotal, current: x.current.toFixed(2), prior: s2(x.prior) });
export function serializeCashFlow(r: EfeResult) {
    return {
        synthetic: r.synthetic,
        opening: rowOut(r.opening), change: rowOut(r.change), closing: rowOut(r.closing),
        sections: r.sections.map((s) => ({ activity: s.activity, label: s.label, rows: s.rows.map(rowOut), total: rowOut(s.total) })),
        classified: r.classified.map((p) => ({ ...p, amount: p.amount.toFixed(2) })),
        choices: EFE_CHOICES.map((key) => ({ key, label: EFE_CONCEPT_LABEL[key] })),
        priorBreakdown: r.priorBreakdown,
        controls: r.controls.map((c) => ({ ...c, difference: c.difference.toFixed(2) })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type EfePaper = ReturnType<typeof serializeCashFlow>;
