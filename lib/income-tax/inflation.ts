import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { addMonths, MOVEMENT, type Movement } from "./company-types";
import { OPENING_ASSETS, OPENING_LIABILITIES, type OpeningKey, type YearData } from "./types";

type Dec = Prisma.Decimal;
type Indexes = Readonly<Record<string, string>>;

/**
 * Ajuste por inflación impositivo (arts. 105 a 108), igual para sociedades y empresas unipersonales. opening: activo menos
 * pasivo computable al cierre anterior; null, sin saldos. Sólo corresponde si el índice acumuló más del 100 % en 36 meses.
 */
export function inflationAdjustment(indexes: Indexes, prior: string, close: string, opening: Dec | null, movements: readonly Movement[]) {
    const notes: string[] = [];
    const at = (m: string) => (indexes[m] ? D(indexes[m]) : null);
    const closeIndex = at(close), base36 = at(addMonths(close, -36)), priorIndex = at(prior);
    const accumulated = closeIndex && base36 ? closeIndex.div(base36).minus(1).times(100) : null;
    const applies = accumulated ? accumulated.greaterThan(100) : null;
    let fixed = ZERO, dynamic = ZERO;
    if (applies === null) notes.push(`Falta el índice de ${close} o de ${addMonths(close, -36)}: no se puede saber si corresponde el ajuste por inflación impositivo.`);
    if (applies) {
        if (opening && !priorIndex) notes.push("Falta el índice del cierre anterior: el ajuste estático quedó sin calcular.");
        // Más activo que pasivo expuesto: la inflación da pérdida.
        else if (opening) fixed = roundMoney(opening.times(closeIndex!.div(priorIndex!).minus(1))).negated();
        for (const m of movements) {
            const index = at(m.month);
            if (!index) { notes.push(`Falta el índice de ${m.month}: ese movimiento quedó fuera del ajuste dinámico.`); continue; }
            dynamic = dynamic.plus(roundMoney(D(m.amount).times(closeIndex!.div(index).minus(1))).times(MOVEMENT[m.kind].positive ? 1 : -1));
        }
    }
    return { applies, accumulated, fixed, dynamic, notes };
}

/** ¿Tiene empresa propia? La profesión no lleva el ajuste; la sociedad simple hace el suyo (arts. 53 y 105). */
export const hasBusiness = (d: YearData) => Object.values(d.activities).includes(3) || d.defaultExpense === 3 || d.incomes.some((r) => r.kind === "BUSINESS") || d.adjustments.some((a) => a.category === 3) || d.sales.some((s) => s.category === 3);

/** Empresa unipersonal, sin balance en la app. split: cambió de régimen en el año, no se calcula porque no hay regla específica. startValue: valor al inicio de los bienes de uso vendidos en el año (art. 106 inc. a), anteúltimo párrafo). */
export function personInflation(data: YearData, year: number, indexes: Indexes, startValue: string, split = false) {
    const { opening, vatComputed, drawings, movements } = data.inflation, close = `${year}-12`, business = hasBusiness(data);
    const total = (labels: object) => sum((Object.keys(labels) as OpeningKey[]).filter((k) => k !== "VAT" || vatComputed).map((k) => opening[k] ?? 0));
    const loaded = Object.keys(opening).length > 0 || !D(drawings).isZero() || movements.length > 0;
    const exposed = total(OPENING_ASSETS).plus(startValue).minus(total(OPENING_LIABILITIES));
    const inYear = movements.filter((m) => m.month.startsWith(`${year}-`));
    const r = inflationAdjustment(indexes, `${year - 1}-12`, close, exposed, inYear);
    if (inYear.length < movements.length) r.notes.push("Hay movimientos de otro año: quedaron fuera del ajuste dinámico.");
    let dynamic = r.dynamic;
    if (r.applies && !D(drawings).isZero()) {
        // Total del año en doce retiros iguales, redondeado una sola vez.
        const months = Array.from({ length: 12 }, (_, i) => indexes[addMonths(close, i - 11)]);
        if (months.every(Boolean)) dynamic = dynamic.plus(roundMoney(D(drawings).div(12).times(sum(months.map((m) => D(indexes[close]).div(m).minus(1))))));
        else r.notes.push("Falta el índice de algún mes del año: los retiros quedaron fuera del ajuste dinámico.");
    }
    const counts = business && r.applies === true && !split;
    return { business, loaded, split, applies: r.applies, accumulated: r.accumulated?.toFixed(1) ?? null, exposed: exposed.toFixed(2), startValue, fixed: (counts ? r.fixed : ZERO).toFixed(2), dynamic: (counts ? dynamic : ZERO).toFixed(2), notes: r.notes };
}
export type PersonInflation = ReturnType<typeof personInflation>;
