/**
 * Estado de evolución del patrimonio neto — etapa EECC E4b.
 * Lógica pura, sin base de datos.
 *
 * Fuente (especificación v1.2 del estudio, 8.4 y controles X3/X4):
 *  · Columnas: capital suscripto, ajuste de capital, aportes irrevocables, ajuste
 *    de aportes, reserva legal, otras reservas y resultados no asignados, con los
 *    totales de aportes, de resultados acumulados y del patrimonio.
 *  · Filas: saldos al inicio, AREA, saldos al inicio modificados, movimientos del
 *    ejercicio, resultado del ejercicio y saldos al cierre.
 *  · Moneda de cierre: cada movimiento se reexpresa con el índice de su mes; los
 *    asientos que sólo mueven cuentas del patrimonio son variaciones cualitativas y
 *    se reexpresan desde el cierre anterior (RT 54 ¶193, igual que el AXI). El
 *    capital y los aportes quedan nominales y su reexpresión va a la columna de
 *    ajuste (como en el asiento de AXI).
 *  · Cada movimiento se clasifica por las cuentas que mueve. Lo que no se deduce
 *    (resultados no asignados o reservas contra una cuenta que no es del
 *    patrimonio: dividendos, honorarios, AREA…) lo elige el contador; mientras
 *    tanto bloquea (principio P1: no inventar).
 *  · Los saldos al cierre son los del libro ajustado; los saldos al inicio se
 *    obtienen por diferencia y se controlan contra la apertura ajustada
 *    reexpresada (tolerancia: un centavo por renglón).
 *
 * Convención de entrada: saldo deudor positivo. En la salida, el patrimonio en
 * positivo (los débitos al patrimonio, como los dividendos, en negativo).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { EspGroup } from "./catalog";

type Dec = Prisma.Decimal;

export const EEPN_COLUMNS = [
    "CAPITAL", "CAPITAL_ADJ", "CONTRIBUTIONS", "CONTRIBUTIONS_ADJ", "SPECIFIC_FUNDS", "LEGAL_RESERVE", "SPECIFIC_RESERVE", "OTHER_RESERVES", "RETAINED",
] as const;
export type EepnColumn = (typeof EEPN_COLUMNS)[number];
/** Columnas que se exponen según el modelo: CENCyA 27 no tiene fondos ni superávits para fines específicos; CENCyA 28 no tiene reserva legal. */
const FL_COLUMNS: readonly EepnColumn[] = ["CAPITAL", "CAPITAL_ADJ", "CONTRIBUTIONS", "CONTRIBUTIONS_ADJ", "LEGAL_RESERVE", "OTHER_RESERVES", "RETAINED"];
const ESFL_COLUMNS: readonly EepnColumn[] = ["CAPITAL", "CAPITAL_ADJ", "CONTRIBUTIONS", "CONTRIBUTIONS_ADJ", "SPECIFIC_FUNDS", "SPECIFIC_RESERVE", "OTHER_RESERVES", "RETAINED"];
export const eepnColumnsFor = (nonProfit: boolean) => (nonProfit ? ESFL_COLUMNS : FL_COLUMNS);
export const EEPN_COLUMN_LABEL: Record<EepnColumn, string> = {
    CAPITAL: "Capital suscripto", CAPITAL_ADJ: "Ajuste de capital", CONTRIBUTIONS: "Aportes irrevocables", CONTRIBUTIONS_ADJ: "Ajuste de aportes irrevocables",
    SPECIFIC_FUNDS: "Fondos para fines específicos", LEGAL_RESERVE: "Reserva legal", SPECIFIC_RESERVE: "Superávits reservados para fines específicos",
    OTHER_RESERVES: "Otras reservas", RETAINED: "Resultados no asignados",
};
const EEPN_COLUMN_LABEL_ESFL: Partial<Record<EepnColumn, string>> = {
    CAPITAL_ADJ: "Ajuste del capital", CONTRIBUTIONS: "Otros aportes de los asociados", CONTRIBUTIONS_ADJ: "Ajuste de otros aportes",
    OTHER_RESERVES: "Otros superávits reservados", RETAINED: "Superávits (déficits) no asignados",
};
export const eepnColumnLabel = (k: EepnColumn, nonProfit: boolean) => (nonProfit ? EEPN_COLUMN_LABEL_ESFL[k] : undefined) ?? EEPN_COLUMN_LABEL[k];
const COLUMN_OF: Partial<Record<EspGroup, EepnColumn>> = {
    EQ_CAPITAL: "CAPITAL", EQ_CAPITAL_ADJ: "CAPITAL_ADJ", EQ_CONTRIBUTIONS: "CONTRIBUTIONS", EQ_CONTRIBUTIONS_ADJ: "CONTRIBUTIONS_ADJ",
    EQ_SPECIFIC_FUNDS: "SPECIFIC_FUNDS", EQ_LEGAL_RESERVE: "LEGAL_RESERVE", EQ_SPECIFIC_RESERVE: "SPECIFIC_RESERVE", EQ_OTHER_RESERVES: "OTHER_RESERVES",
    EQ_RETAINED: "RETAINED",
};
const CONTRIBUTION_COLUMNS: readonly EepnColumn[] = ["CAPITAL", "CAPITAL_ADJ", "CONTRIBUTIONS", "CONTRIBUTIONS_ADJ", "SPECIFIC_FUNDS"];
const ACCUMULATED_COLUMNS: readonly EepnColumn[] = ["LEGAL_RESERVE", "SPECIFIC_RESERVE", "OTHER_RESERVES", "RETAINED"];
/** Columna donde va la reexpresión de una columna que queda nominal. */
const ADJUSTMENT_OF: Partial<Record<EepnColumn, EepnColumn>> = { CAPITAL: "CAPITAL_ADJ", CONTRIBUTIONS: "CONTRIBUTIONS_ADJ" };

/** Renglones de movimientos, en el orden del estado. */
export const EEPN_CATEGORIES = [
    "AREA", "SUBSCRIPTION", "CONTRIBUTIONS", "CAPITALIZATION", "LEGAL_RESERVE", "OTHER_RESERVES", "DIVIDENDS_CASH", "DIVIDENDS_SHARES",
    "DIRECTORS_FEES", "RESERVE_RELEASE", "CAPITAL_REDUCTION", "OTHER", "PENDING",
] as const;
export type EepnCategory = (typeof EEPN_CATEGORIES)[number];
export const EEPN_CATEGORY_LABEL: Record<EepnCategory, string> = {
    AREA: "Modificación de saldos iniciales (AREA)",
    SUBSCRIPTION: "Suscripción e integración de capital",
    CONTRIBUTIONS: "Aportes irrevocables",
    CAPITALIZATION: "Capitalización de aportes y ajustes de capital",
    LEGAL_RESERVE: "Reunión de socios: reserva legal",
    OTHER_RESERVES: "Reunión de socios: otras reservas",
    DIVIDENDS_CASH: "Reunión de socios: dividendos en efectivo",
    DIVIDENDS_SHARES: "Reunión de socios: dividendos en acciones (capitalización de resultados)",
    DIRECTORS_FEES: "Reunión de socios: honorarios de directores y síndicos",
    RESERVE_RELEASE: "Desafectación de reservas y absorción de pérdidas",
    CAPITAL_REDUCTION: "Reducción de capital y retiros",
    OTHER: "Otros movimientos del patrimonio neto",
    PENDING: "Movimientos a clasificar",
};
/** Lo que puede elegir el contador para un movimiento que no se deduce de las cuentas. */
export const EEPN_CHOICES = ["DIVIDENDS_CASH", "DIRECTORS_FEES", "AREA", "RESERVE_RELEASE", "CAPITAL_REDUCTION", "OTHER"] as const satisfies readonly EepnCategory[];
export type EepnChoice = (typeof EEPN_CHOICES)[number];
export const isEepnChoice = (v: unknown): v is EepnChoice => typeof v === "string" && (EEPN_CHOICES as readonly string[]).includes(v);

export interface EepnAccount { id: string; code: string; name: string; espGroup: EspGroup | null }
export interface EepnEntry { id: string; number: number; date: string; description: string; lines: { accountId: string; amount: Dec }[] }

export type EepnRowKey = "OPENING" | "OPENING_MODIFIED" | EepnCategory | "RESULT" | "CLOSING";

/** Totales del ejercicio anterior por renglón, ya reexpresados a la moneda de cierre actual. */
export interface EepnPrior {
    /** true: trae cada renglón (ejercicio anterior en la app); false: sólo resultado y cierre (PDF). */
    breakdown: boolean;
    rows: Partial<Record<EepnRowKey, Dec>>;
}

export interface EepnInput {
    fiscalYear: { startDate: string; endDate: string };
    accounts: readonly EepnAccount[];
    /** Apertura del libro ajustado (en moneda del cierre anterior). */
    openingAdjusted: ReadonlyMap<string, Dec>;
    /** Saldos al cierre del libro ajustado, con el AXI. */
    closing: ReadonlyMap<string, Dec>;
    /** Resultado del ejercicio del estado de resultados (ganancia positiva). */
    result: Dec;
    indices: ReadonlyMap<string, Dec>;
    /** Asientos del libro histórico del ejercicio, sin la apertura. */
    entries: readonly EepnEntry[];
    choices: ReadonlyMap<string, EepnChoice>;
    /** Con el AXI sin registrar, los saldos al cierre no están en moneda de cierre: no se controla la apertura. */
    axiPosted: boolean;
    prior: EepnPrior | null;
    /**
     * Entidades sin fines de lucro (CENCyA 28): columnas y leyendas del modelo y,
     * si corresponde, estado combinado de evolución del PN y de recursos y gastos
     * (RT 54 párr. 733). mode null: combinado si la entidad no tiene capital,
     * aportes, fondos ni reservas.
     */
    esfl?: { mode: "COMBINED" | "SEPARATE" | null } | null;
}

export interface EepnRow {
    key: EepnRowKey; label: string; subtotal: boolean;
    cells: Record<EepnColumn, Dec>; contributions: Dec; accumulated: Dec; total: Dec; prior: Dec | null;
}
export interface EepnClassified { entryId: string; number: number; date: string; description: string; amount: Dec; choice: EepnChoice | null }
export interface EepnIssue { level: "BLOCK" | "WARN"; code: string; message: string; entryId?: string; accountId?: string }
export interface EepnControl { code: string; label: string; ok: boolean; difference: Dec; detail: string }
export interface EepnResult {
    model: "FL" | "ESFL";
    /** CENCyA 28: se presenta el estado combinado (sólo superávits no asignados). */
    combined: boolean;
    rows: EepnRow[];
    /** Movimientos que eligió (o tiene que elegir) el contador. */
    classified: EepnClassified[];
    priorBreakdown: boolean;
    controls: EepnControl[];
    issues: EepnIssue[];
    blocked: boolean;
}

const monthOf = (iso: string) => iso.slice(0, 7);
function previousMonth(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(0); // último día del mes anterior
    return d.toISOString().slice(0, 7);
}
const zeroCells = (): Record<EepnColumn, Dec> => Object.fromEntries(EEPN_COLUMNS.map((c) => [c, ZERO])) as Record<EepnColumn, Dec>;
const fmtDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Renglón de una cuenta del patrimonio que acompaña a resultados no asignados en el mismo asiento. */
function driverCategory(col: EepnColumn, amount: Dec): EepnCategory {
    if (amount.isPositive()) return "RESERVE_RELEASE"; // débito a reservas o capital contra RNA
    if (col === "LEGAL_RESERVE") return "LEGAL_RESERVE";
    if (col === "OTHER_RESERVES" || col === "SPECIFIC_RESERVE") return "OTHER_RESERVES";
    if (col === "CAPITAL" || col === "CAPITAL_ADJ") return "DIVIDENDS_SHARES";
    return "OTHER";
}

export function computeEquityStatement(input: EepnInput): EepnResult {
    const issues: EepnIssue[] = [];
    const np = !!input.esfl;
    const block = (code: string, message: string, extra: Partial<EepnIssue> = {}) => issues.push({ level: "BLOCK", code, message, ...extra });
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const colOf = (accountId: string): EepnColumn | null => {
        const g = byId.get(accountId)?.espGroup;
        return g ? COLUMN_OF[g] ?? null : null;
    };
    const closeIndex = input.indices.get(monthOf(input.fiscalYear.endDate)) ?? null;
    const openingMonth = previousMonth(input.fiscalYear.startDate);
    const coef = (m: string): Dec | null => {
        const i = input.indices.get(m);
        return closeIndex && closeIndex.isPositive() && i && i.isPositive() ? closeIndex.div(i) : null;
    };
    const missingIndex = new Set<string>();

    // Movimientos del ejercicio, en precisión completa (débito positivo, como en el libro).
    const moves = new Map<EepnCategory, Record<EepnColumn, Dec>>();
    const add = (cat: EepnCategory, col: EepnColumn, nominal: Dec, c: Dec) => {
        const cells = moves.get(cat) ?? zeroCells();
        const restated = nominal.mul(c);
        const adj = ADJUSTMENT_OF[col];
        if (adj) {
            cells[col] = cells[col].add(nominal);
            cells[adj] = cells[adj].add(restated.sub(nominal));
        } else cells[col] = cells[col].add(restated);
        moves.set(cat, cells);
    };
    const classified: EepnClassified[] = [];

    for (const e of [...input.entries].sort((a, b) => a.date.localeCompare(b.date) || a.number - b.number)) {
        if (e.date < input.fiscalYear.startDate || e.date > input.fiscalYear.endDate) continue;
        const eq = e.lines.filter((l) => colOf(l.accountId) !== null && !l.amount.isZero());
        if (eq.length === 0) continue;
        const others = e.lines.filter((l) => colOf(l.accountId) === null && !l.amount.isZero());
        if (others.some((l) => byId.get(l.accountId)?.espGroup === "RESULT")) {
            block("EEPN_RESULT_ENTRY", `El asiento N.º ${e.number} del ${fmtDate(e.date)} mueve cuentas de resultado contra el patrimonio neto (¿refundición?): el resultado del ejercicio se expone en su renglón. Revisalo.`, { entryId: e.id });
            continue;
        }
        const qualitative = others.length === 0;
        const month = qualitative ? openingMonth : monthOf(e.date);
        const c = coef(month);
        if (!c) { missingIndex.add(month); continue; }

        const capitalOnly = eq.every((l) => CONTRIBUTION_COLUMNS.includes(colOf(l.accountId)!));
        if (!qualitative && capitalOnly) {
            const net = sum(eq.map((l) => l.amount));
            const touchesCapital = eq.some((l) => { const k = colOf(l.accountId); return k === "CAPITAL" || k === "CAPITAL_ADJ"; });
            const cat: EepnCategory = net.isPositive() ? "CAPITAL_REDUCTION" : touchesCapital ? "SUBSCRIPTION" : "CONTRIBUTIONS";
            for (const l of eq) add(cat, colOf(l.accountId)!, l.amount, c);
            continue;
        }
        const retained = eq.filter((l) => colOf(l.accountId) === "RETAINED");
        const drivers = eq.filter((l) => colOf(l.accountId) !== "RETAINED");
        if (qualitative && retained.length === 0) {
            const cat: EepnCategory = eq.some((l) => colOf(l.accountId) === "CAPITAL" && l.amount.isNegative()) ? "CAPITALIZATION" : "OTHER";
            for (const l of eq) add(cat, colOf(l.accountId)!, l.amount, c);
            continue;
        }
        // Resultados no asignados contra otras cuentas del patrimonio: cada una va a su renglón con su contrapartida en RNA.
        let retainedLeft = sum(retained.map((l) => l.amount));
        if (retained.length) {
            for (const l of drivers) {
                const col = colOf(l.accountId)!;
                const cat = driverCategory(col, l.amount);
                add(cat, col, l.amount, c);
                add(cat, "RETAINED", l.amount.neg(), c);
                retainedLeft = retainedLeft.add(l.amount);
            }
        }
        if (qualitative) {
            if (!retainedLeft.isZero()) add("OTHER", "RETAINED", retainedLeft, c); // no pasa en un asiento balanceado
            continue;
        }
        // Lo que queda contra cuentas que no son del patrimonio lo clasifica el contador.
        const choice = input.choices.get(e.id) ?? null;
        const cat: EepnCategory = choice ?? "PENDING";
        const rest = retained.length ? [{ col: "RETAINED" as EepnColumn, amount: retainedLeft }] : drivers.map((l) => ({ col: colOf(l.accountId)!, amount: l.amount }));
        for (const r of rest) if (!r.amount.isZero()) add(cat, r.col, r.amount, c);
        classified.push({ entryId: e.id, number: e.number, date: e.date, description: e.description, amount: sum(rest.map((r) => r.amount)).neg(), choice });
        if (!choice) block("EEPN_PENDING", `El asiento N.º ${e.number} del ${fmtDate(e.date)} (${e.description}) mueve el patrimonio neto contra cuentas que no son del patrimonio: elegí qué es (dividendos, honorarios, AREA…).`, { entryId: e.id });
    }

    // Saldos al cierre (libro ajustado) y resultado del ejercicio.
    const closing = zeroCells();
    for (const [accountId, amount] of input.closing) {
        const col = colOf(accountId);
        if (col) closing[col] = closing[col].sub(amount);
    }
    const result = roundMoney(input.result);
    closing.RETAINED = closing.RETAINED.add(result);
    const resultCells = zeroCells();
    resultCells.RETAINED = result;

    // Movimientos redondeados por celda (patrimonio en positivo).
    const moveRows = new Map<EepnCategory, Record<EepnColumn, Dec>>();
    for (const [cat, cells] of moves) moveRows.set(cat, Object.fromEntries(EEPN_COLUMNS.map((k) => [k, roundMoney(cells[k].neg())])) as Record<EepnColumn, Dec>);

    // Saldos al inicio por diferencia, controlados contra la apertura ajustada reexpresada.
    const opening = zeroCells();
    for (const k of EEPN_COLUMNS) opening[k] = closing[k].sub(resultCells[k]).sub(sum([...moveRows.values()].map((r) => r[k])));
    const oc = coef(openingMonth);
    const expected = zeroCells();
    for (const [accountId, amount] of input.openingAdjusted) {
        const col = colOf(accountId);
        if (!col || amount.isZero()) continue;
        if (!oc) { missingIndex.add(openingMonth); continue; }
        const adj = ADJUSTMENT_OF[col];
        if (adj) {
            expected[col] = expected[col].sub(amount);
            expected[adj] = expected[adj].sub(amount.mul(oc).sub(amount));
        } else expected[col] = expected[col].sub(amount.mul(oc));
    }
    if (missingIndex.size) block("INDEX_MISSING", `INFORMACIÓN FALTANTE: índices FACPCE de ${[...missingIndex].sort().join(", ")} para reexpresar el patrimonio neto.`);
    const tolerance = D("0.01").mul(moveRows.size + 2);
    if (input.axiPosted && missingIndex.size === 0) {
        for (const k of EEPN_COLUMNS) {
            const diff = opening[k].sub(roundMoney(expected[k]));
            if (diff.abs().gt(tolerance)) {
                block("EEPN_UNRECONCILED", `«${EEPN_COLUMN_LABEL[k]}»: los saldos al inicio que resultan del cierre (${opening[k].toFixed(2)}) no coinciden con la apertura ajustada reexpresada (${roundMoney(expected[k]).toFixed(2)}); diferencia ${diff.toFixed(2)}. Revisá la apertura ajustada y que el AXI esté al día.`);
            }
        }
    }

    // Filas del estado.
    const prior = input.prior;
    const mk = (key: EepnRowKey, cells: Record<EepnColumn, Dec>, subtotal = false): EepnRow => {
        const contributions = sum(CONTRIBUTION_COLUMNS.map((k) => cells[k]));
        const accumulated = sum(ACCUMULATED_COLUMNS.map((k) => cells[k]));
        const label = key === "OPENING" ? "Saldos al inicio del ejercicio" : key === "OPENING_MODIFIED" ? "Saldos al inicio modificados"
            : key === "RESULT" ? (np ? "Superávit (déficit) del ejercicio" : "Resultado del ejercicio") : key === "CLOSING" ? "Saldos al cierre del ejercicio"
                : np ? EEPN_CATEGORY_LABEL[key].replace("Reunión de socios", "Asamblea") : EEPN_CATEGORY_LABEL[key];
        return { key, label, subtotal, cells, contributions, accumulated, total: contributions.add(accumulated), prior: prior?.rows[key] ?? null };
    };
    const rows: EepnRow[] = [mk("OPENING", opening, true)];
    const priorKeys = new Set(Object.keys(prior?.rows ?? {}));
    const area = moveRows.get("AREA");
    if (area || priorKeys.has("AREA")) {
        const a = area ?? zeroCells();
        rows.push(mk("AREA", a));
        rows.push(mk("OPENING_MODIFIED", Object.fromEntries(EEPN_COLUMNS.map((k) => [k, opening[k].add(a[k])])) as Record<EepnColumn, Dec>, true));
    }
    for (const cat of EEPN_CATEGORIES) {
        if (cat === "AREA") continue;
        const cells = moveRows.get(cat);
        if (cells || priorKeys.has(cat)) rows.push(mk(cat, cells ?? zeroCells()));
    }
    rows.push(mk("RESULT", resultCells));
    rows.push(mk("CLOSING", closing, true));

    // X4 (segunda parte): el cierre del ejercicio anterior es el inicio de este.
    const controls: EepnControl[] = [];
    const priorClosing = prior?.rows.CLOSING ?? null;
    if (prior?.breakdown && priorClosing) {
        const openingTotal = rows[0].total;
        const diff = openingTotal.sub(priorClosing);
        controls.push({ code: "X4", label: "Saldos al inicio = saldos al cierre del ejercicio anterior", ok: diff.abs().lte(tolerance), difference: diff, detail: `${openingTotal.toFixed(2)} vs ${priorClosing.toFixed(2)}` });
    }
    // CENCyA 28: estado combinado sólo si todo el patrimonio son superávits (déficits) no asignados.
    let combined = false;
    if (np) {
        const onlyRetained = rows.every((r) => EEPN_COLUMNS.every((k) => k === "RETAINED" || r.cells[k].isZero()));
        const mode = input.esfl!.mode;
        if (mode === "COMBINED" && !onlyRetained) {
            block("EEPN_COMBINED_NOT_ALLOWED", "Elegiste el estado combinado de evolución del patrimonio neto y de recursos y gastos, pero la entidad tiene capital, aportes, fondos o superávits reservados: el estado combinado es para entidades sin capital ni aportes similares (RT 54, párr. 733). Presentá los estados separados (Datos de la entidad).");
        }
        combined = onlyRetained && mode !== "SEPARATE";
    }
    const blocked = issues.some((i) => i.level === "BLOCK") || controls.some((c) => !c.ok);
    return { model: np ? "ESFL" : "FL", combined, rows, classified, priorBreakdown: prior?.breakdown ?? false, controls, issues, blocked };
}

/** Totales por renglón, para el comparativo del ejercicio siguiente (en la moneda de cierre de este ejercicio). */
export function eepnTotals(r: EepnResult): Partial<Record<EepnRowKey, Dec>> {
    return Object.fromEntries(r.rows.map((x) => [x.key, x.total]));
}

const s2 = (d: Dec | null) => (d === null ? null : d.toFixed(2));
export function serializeEquityStatement(r: EepnResult) {
    const np = r.model === "ESFL";
    // Estado combinado: sólo la columna de superávits (déficits) no asignados.
    const cols: readonly EepnColumn[] = r.combined ? ["RETAINED"] : eepnColumnsFor(np);
    return {
        model: r.model,
        combined: r.combined,
        columns: cols.map((key) => ({ key, label: eepnColumnLabel(key, np) })),
        rows: r.rows.map((x) => ({
            key: x.key, label: x.label, subtotal: x.subtotal,
            cells: Object.fromEntries(cols.map((k) => [k, x.cells[k].toFixed(2)])) as Record<EepnColumn, string>,
            contributions: x.contributions.toFixed(2), accumulated: x.accumulated.toFixed(2), total: x.total.toFixed(2), prior: s2(x.prior),
        })),
        classified: r.classified.map((p) => ({ ...p, amount: p.amount.toFixed(2) })),
        choices: EEPN_CHOICES.map((key) => ({ key, label: EEPN_CATEGORY_LABEL[key] })),
        priorBreakdown: r.priorBreakdown,
        controls: r.controls.map((c) => ({ ...c, difference: c.difference.toFixed(2) })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type EepnPaper = ReturnType<typeof serializeEquityStatement>;
