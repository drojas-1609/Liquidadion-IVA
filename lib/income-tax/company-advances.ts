import { monthDueDates, lastCuitDigit, SCHEDULES } from "../calendar/arca-due-dates";
import { hasHolidayCalendar, isoDate } from "../calendar/holidays";
import { D, roundMoney, sum } from "../decimal";
import { formatMoney } from "../format";
import { addMonths, type AdvanceKind, type CompanyData } from "./company-types";

/**
 * Anticipos de Ganancias de sociedades: RG 5211/2022, texto según RG 5685/2025, para ejercicios que cierran desde 12/2025.
 * Fuentes y límites en docs/normativa/ganancias-sociedades.md.
 */
const COUNT = 9, PERCENT = "11.11", MINIMUM = 2_500, FROM = "2025-12";

export interface PriorYear { name: string; closed: boolean; /** Impuesto menos retenciones, percepciones y lo pagado en el exterior. */ base: string; /** Saldo a favor. */ favor: string }
export interface AdvanceRow { number: number; dueDate: string | null; /** Falta el calendario de feriados de ese año. */ estimated: boolean; amount: string | null }

const fullYear = (start: string, end: string) => addMonths(start.slice(0, 7), 11) === end.slice(0, 7);
/** Los que no llegan al mínimo no se ingresan (art. 6). */
const each = (base: string) => { const a = roundMoney(D(base).times(PERCENT).div(100)); return a.lessThan(MINIMUM) ? "0.00" : a.toFixed(2); };
export const advancesTotal = (data: CompanyData, kind?: AdvanceKind) => sum(Object.values(data.advances.paid).flatMap((p) => Object.entries(p).filter(([k]) => !kind || k === kind).map(([, a]) => a)));

export function planAdvances(input: { startDate: string; endDate: string; cuit: string; prior: PriorYear | null; bankTax: { expense: string; asset: string }; /** Base que deja este ejercicio para el próximo. */ nextBase: string | null }, data: CompanyData) {
    const { prior, bankTax } = input, close = input.endDate.slice(0, 7), full = fullYear(input.startDate, input.endDate);
    const digit = lastCuitDigit(input.cuit), group = SCHEDULES.INCOME_TAX_ADVANCE.groups.findIndex((g) => digit !== null && g.digits.includes(digit));
    const base = data.advances.base || prior?.base || null;
    // La declaración anterior vence el quinto mes después del cierre; el primer anticipo, el mes siguiente (arts. 4 y 5).
    const rows: AdvanceRow[] | null = !full || close < FROM ? null : Array.from({ length: COUNT }, (_, i) => {
        const [y, m] = addMonths(input.startDate.slice(0, 7), 5 + i).split("-").map(Number);
        return { number: i + 1, dueDate: group < 0 ? null : isoDate(monthDueDates("INCOME_TAX_ADVANCE", y, m)[group]), estimated: !hasHolidayCalendar(y), amount: base === null ? null : each(base) };
    });

    const notes: string[] = [], money = (d: Parameters<typeof D>[0]) => `$ ${formatMoney(D(d).toFixed(2))}`;
    const favorInAdvances = advancesTotal(data, "PRIOR_BALANCE"), favorUsed = favorInAdvances.plus(data.credits.PRIOR_BALANCE ?? 0);
    if (prior && favorUsed.greaterThan(prior.favor)) notes.push(`El saldo a favor de «${prior.name}» es de ${money(prior.favor)} y se usaron ${money(favorUsed)} entre los anticipos y la declaración: sobran ${money(favorUsed.minus(prior.favor))}. Revisá que no esté descontado dos veces.`);
    else if (!prior && favorInAdvances.greaterThan(0) && favorUsed.greaterThan(favorInAdvances)) notes.push("Hay saldo a favor del año anterior en los anticipos y también en la declaración: revisá que no sea el mismo.");
    const bankInAdvances = advancesTotal(data, "BANK_TAX"), bankUsed = bankInAdvances.plus(data.credits.BANK_TAX ?? 0), bankBooked = D(bankTax.expense).plus(bankTax.asset);
    if (bankInAdvances.greaterThan(0) && bankUsed.greaterThan(bankBooked)) notes.push(`Entre los anticipos y la declaración se usaron ${money(bankUsed)} del impuesto a los débitos y créditos, y los libros del ejercicio registran ${money(bankBooked)}. Si la diferencia no viene de otro ejercicio, está descontada dos veces.`);

    const nextAmount = full && input.nextBase !== null && addMonths(close, 12) >= FROM ? each(input.nextBase) : null;
    return { rows, prior, notes, next: nextAmount === null ? null : { amount: nextAmount, count: COUNT, from: addMonths(close, 6) } };
}
