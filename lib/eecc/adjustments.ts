import { Prisma } from "@prisma/client";
import type { DraftEntry } from "../accounting/journal";

/**
 * EECC E7a: hoja de correcciones del auditor. Cada corrección es un asiento de
 * ajuste propuesto a la fecha de cierre, con su motivo. Lógica pura: validación
 * de lo cargado y armado del asiento que se registra al aceptarla.
 */

export const ADJUSTMENT_STATUSES = ["PROPOSED", "ACCEPTED", "REJECTED"] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];
export const ADJUSTMENT_STATUS_LABEL: Record<AdjustmentStatus, string> = { PROPOSED: "Propuesta", ACCEPTED: "Aceptada", REJECTED: "Rechazada" };
export const ADJUSTMENT_MAX_LINES = 50;

export interface AdjustmentLine { accountId: string; debit: string; credit: string; memo: string }
export interface AdjustmentInput { description: string; lines: AdjustmentLine[] }

export class AdjustmentInputError extends Error {
    constructor(message: string, public field: string) { super(message); }
}

const MONEY = /^\d{1,13}(\.\d{1,2})?$/;
const money = (v: unknown, field: string): Prisma.Decimal => {
    const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(",", ".") : "";
    if (s === "") return new Prisma.Decimal(0);
    if (!MONEY.test(s)) throw new AdjustmentInputError("importe inválido (hasta 2 decimales, sin signo)", field);
    return new Prisma.Decimal(s);
};

export function parseAdjustmentInput(raw: unknown): AdjustmentInput {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AdjustmentInputError("datos inválidos", "description");
    const b = raw as Record<string, unknown>;
    const description = typeof b.description === "string" ? b.description.trim() : "";
    if (description.length < 3 || description.length > 300) throw new AdjustmentInputError("escribí el motivo de la corrección (3 a 300 caracteres)", "description");
    if (!Array.isArray(b.lines) || b.lines.length < 2 || b.lines.length > ADJUSTMENT_MAX_LINES) throw new AdjustmentInputError(`el asiento lleva entre 2 y ${ADJUSTMENT_MAX_LINES} renglones`, "lines");
    let debit = new Prisma.Decimal(0), credit = new Prisma.Decimal(0);
    const lines = b.lines.map((l, i): AdjustmentLine => {
        const r = (l ?? {}) as Record<string, unknown>;
        const field = `lines.${i}`;
        if (typeof r.accountId !== "string" || r.accountId.length === 0 || r.accountId.length > 40) throw new AdjustmentInputError("elegí la cuenta", field);
        const d = money(r.debit, field), c = money(r.credit, field);
        if (d.isZero() === c.isZero()) throw new AdjustmentInputError("cada renglón va al Debe o al Haber, con importe", field);
        const memo = typeof r.memo === "string" ? r.memo.trim() : "";
        if (memo.length > 200) throw new AdjustmentInputError("la leyenda del renglón supera 200 caracteres", field);
        debit = debit.add(d); credit = credit.add(c);
        return { accountId: r.accountId, debit: d.toFixed(2), credit: c.toFixed(2), memo };
    });
    if (!debit.equals(credit)) throw new AdjustmentInputError(`el asiento no cuadra: Debe ${debit.toFixed(2)} ≠ Haber ${credit.toFixed(2)}`, "lines");
    return { description, lines };
}

export const adjustmentSourceKey = (id: string) => `AUD:${id}`;

/** Asiento de la corrección aceptada, a la fecha de cierre del ejercicio. */
export function adjustmentDraft(a: { number: number; description: string; lines: AdjustmentLine[] }, endDate: string): DraftEntry {
    return {
        kind: "AUDIT_ADJUSTMENT",
        date: endDate,
        description: `Corrección del auditor N° ${a.number}: ${a.description}`.slice(0, 200),
        lines: a.lines.map((l) => ({ accountId: l.accountId, debit: new Prisma.Decimal(l.debit), credit: new Prisma.Decimal(l.credit), memo: l.memo || a.description.slice(0, 200) })),
    };
}

/** Bloqueo de la revisión y la emisión: las propuestas sin resolver. */
export function pendingAdjustmentsMessage(pending: number): string | null {
    if (pending === 0) return null;
    return pending === 1 ? "hay 1 corrección del auditor sin resolver (aceptala o rechazala)" : `hay ${pending} correcciones del auditor sin resolver (aceptalas o rechazalas)`;
}
