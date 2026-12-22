import type {Prisma} from "@prisma/client";

/**
 * TES-02: un único cálculo para el cruce de facturas con movimientos bancarios.
 * Lo usan la conciliación automática acotada (importación, confirmación de un
 * movimiento, acción por cuenta), la vista previa del botón manual y la
 * confirmación de los pares elegidos. La unicidad se evalúa sobre todo el
 * universo elegible del libro (ledger) ANTES de cualquier búsqueda o filtro: un
 * filtro jamás convierte una ambigüedad en certeza. Pura: no lee la base.
 */

type Dec = Prisma.Decimal;
type Candidate = {id: string; key: string; date: string};

/** Unicidad bilateral por clave (ficha|importe) y fecha bancaria no anterior a la factura. */
export function uniquePairs(invoices: Candidate[], moves: Candidate[]) {
    function index(items: Candidate[]) {
        const map = new Map<string, Candidate | null>();
        for (const row of items) map.set(row.key, map.has(row.key) ? null : row);
        return map;
    }
    const byAmount = index(invoices), bank = index(moves);
    return moves.flatMap(m => {
        const inv = byAmount.get(m.key);
        return inv && bank.get(m.key) && inv.date <= m.date ? [{invoiceId: inv.id, movementId: m.id}] : [];
    });
}

export type ReviewState = "UNIQUE" | "AMBIGUOUS" | "PARTIAL" | "NO_MATCH";
export const REVIEW_STATES: readonly ReviewState[] = ["UNIQUE", "AMBIGUOUS", "PARTIAL", "NO_MATCH"];
export type ReviewReason =
    | "UNIQUE"               // coincidencia única, fecha compatible e identificación fuerte
    | "SEVERAL_INVOICES"     // más de una factura del libro con igual ficha y saldo
    | "SEVERAL_MOVEMENTS"    // más de un movimiento del libro con igual ficha e importe
    | "MOVEMENT_PARTLY_USED" // el movimiento ya tiene aplicaciones: el remanente va a distribución manual
    | "AMOUNT_BELOW_DUE"     // hay facturas de la ficha con saldo mayor: pago parcial a distribuir
    | "DATE_BEFORE_INVOICE"  // la única factura con ese saldo es posterior al movimiento
    | "WEAK_IDENTITY"        // la ficha no está confirmada por CUIT, regla o imputación manual
    | "NO_INVOICE";          // ninguna factura de la ficha con ese saldo

export interface ReviewInvoice extends Candidate {doc: string; due: Dec}
export interface ReviewMovement extends Candidate {doc: string; amount: Dec; strong: boolean; applied?: Dec}

export interface ReviewRow {
    movementId: string;
    state: ReviewState;
    reason: ReviewReason;
    /** Factura propuesta (UNIQUE) o la única con ese saldo cuando la razón la explica. */
    invoiceId: string | null;
    /** Facturas de la misma ficha con saldo: para la distribución manual. */
    candidateIds: string[];
}

/** Clasifica cada movimiento elegible del libro. El orden de entrada no cambia la decisión. */
export function reviewMatches(invoices: ReviewInvoice[], moves: ReviewMovement[]): ReviewRow[] {
    const open = invoices.filter(i => i.due.gt(0));
    const pairs = new Map(uniquePairs(open, moves).map(p => [p.movementId, p.invoiceId]));
    const count = (items: {key: string}[]) => items.reduce((m, x) => m.set(x.key, (m.get(x.key) ?? 0) + 1), new Map<string, number>());
    const invoiceKeys = count(open), moveKeys = count(moves);
    const byDoc = new Map<string, ReviewInvoice[]>();
    for (const i of open) byDoc.set(i.doc, [...(byDoc.get(i.doc) ?? []), i]);
    const rows = moves.map((m): ReviewRow => {
        const sameDoc = byDoc.get(m.doc) ?? [];
        const candidateIds = sameDoc.map(i => i.id).sort();
        const row = (state: ReviewState, reason: ReviewReason, invoiceId: string | null = null): ReviewRow => ({movementId: m.id, state, reason, invoiceId, candidateIds});
        if (m.applied && m.applied.gt(0)) return row("PARTIAL", "MOVEMENT_PARTLY_USED");
        const paired = pairs.get(m.id);
        if (paired) return m.strong ? row("UNIQUE", "UNIQUE", paired) : row("NO_MATCH", "WEAK_IDENTITY", paired);
        if ((invoiceKeys.get(m.key) ?? 0) > 1) return row("AMBIGUOUS", "SEVERAL_INVOICES");
        if ((moveKeys.get(m.key) ?? 0) > 1) return row("AMBIGUOUS", "SEVERAL_MOVEMENTS");
        const same = open.find(i => i.key === m.key);
        if (same) return row("NO_MATCH", "DATE_BEFORE_INVOICE", same.id); // única por clave: sólo falla la fecha
        if (sameDoc.some(i => i.due.gt(m.amount.abs()) && i.date <= m.date)) return row("PARTIAL", "AMOUNT_BELOW_DUE");
        return row("NO_MATCH", "NO_INVOICE");
    });
    return rows.sort((a, b) => (a.movementId < b.movementId ? -1 : a.movementId > b.movementId ? 1 : 0));
}

/** Pares que se pueden aplicar sin intervención (los UNIQUE). */
export const safePairs = (rows: ReviewRow[]) =>
    rows.filter(r => r.state === "UNIQUE").map(r => ({movementId: r.movementId, invoiceId: r.invoiceId!}));
