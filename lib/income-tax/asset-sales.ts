import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { accumulatedAfter, fiscalYearsBetween } from "../eecc/fixed-assets";
import { formatMoney } from "../format";
import { CAR_COST, dmy, plusYear, type AssetSale } from "./asset-sales-types";
import { addMonths } from "./company-types";

type Dec = Prisma.Decimal;
const min = (a: Dec, b: Dec) => (a.lessThan(b) ? a : b);

export interface SalePeriod { start: string; end: string; sales: readonly AssetSale[] }
/** amount: lo que suma o resta al resultado impositivo del ejercicio. */
export interface SaleLine { category: 3 | 4; label: string; amount: string; note?: string }

/**
 * Venta de bienes de uso muebles (ley, arts. 62, 71, 88 y 93; decreto, art. 159). periods: del más viejo al que se
 * calcula, que va último: la opción de reemplazo sigue teniendo efecto en los ejercicios siguientes.
 * adjusts: ¿quien vende está alcanzado por el ajuste por inflación? (art. 105). books: hay balance (sociedades).
 *
 * El tope de los autos no cambia el costo: el art. 62 remite a las amortizaciones ordinarias del art. 88 punto 1, no a
 * las que admite el art. 92 inc. l). Ver docs/normativa/venta-bienes-de-uso.md.
 */
export function settleSales(periods: readonly SalePeriod[], indexes: Readonly<Record<string, string>>, { adjusts, books }: { adjusts: (s: AssetSale) => boolean; books: boolean }) {
    const current = periods[periods.length - 1], notes = new Set<string>();
    const money = (d: Dec) => `$ ${formatMoney(d.toFixed(2))}`;
    const at = (month: string) => (indexes[month] ? D(indexes[month]) : null);
    const years = (date: string, p: SalePeriod) => Math.max(fiscalYearsBetween(date, p.start), 0);
    /** Sólo se actualiza lo comprado en ejercicios iniciados desde 2018 (art. 93). */
    const update = (p: SalePeriod, acquired: string, to: string, name: string) => {
        if (Number(p.start.slice(0, 4)) - fiscalYearsBetween(acquired, p.start) < 2018) return D(1);
        const [a, b] = [at(acquired.slice(0, 7)), at(to)];
        if (a && b) return b.div(a);
        if (p === current) notes.add(`${name}: falta el índice de ${a ? to : acquired.slice(0, 7)}, va sin actualizar.`);
        return D(1);
    };
    const inflationary = (p: SalePeriod) => { const close = p.end.slice(0, 7), a = at(addMonths(close, -36)), b = at(close); if (!a || !b) { if (p === current && !books) notes.add(`Falta el índice de ${a ? close : addMonths(close, -36)}: no se sabe si corresponde el ajuste por inflación, y el costo se actualizó hasta la venta.`); return false; } return b.div(a).greaterThan(2); };

    const all = periods.flatMap((period) => period.sales.map((sale) => ({ period, sale })));
    for (const { period, sale } of all) if (period === current && (sale.sold < period.start || sale.sold > period.end)) notes.add(`${sale.name}: la fecha de venta no es de este ejercicio, no está sumada.`);
    const affected = new Map<string, Dec>();
    const records = all.filter(({ period, sale }) => sale.sold >= period.start && sale.sold <= period.end).sort((a, b) => a.sale.sold.localeCompare(b.sale.sold)).map(({ period, sale }) => {
        const n = years(sale.acquired, period), cost = D(sale.cost).minus(affected.get(sale.from) ?? 0);
        // Con ajuste por inflación se actualiza hasta el cierre anterior, y lo comprado en el ejercicio va a su costo (art. 62).
        const toPrior = adjusts(sale) && inflationary(period);
        const coefficient = toPrior ? (n === 0 ? D(1) : update(period, sale.acquired, addMonths(period.start.slice(0, 7), -1), sale.name)) : update(period, sale.acquired, sale.sold.slice(0, 7), sale.name);
        const computable = roundMoney(cost.minus(accumulatedAfter(cost, sale.years, n)).times(coefficient)), gain = D(sale.price).minus(computable);
        const deferred = sale.replace && gain.greaterThan(0), r = sale.replacement;
        const used = deferred && r ? min(gain, D(r.cost)) : ZERO;
        if (used.greaterThan(0)) affected.set(sale.id, used);
        const residual = D(sale.cost).minus(accumulatedAfter(D(sale.cost), sale.years, n));
        const booked = sale.booked !== "" ? D(sale.booked) : books ? D(sale.price).minus(residual) : ZERO;
        return { period, sale, computable, gain, deferred, used, excess: gain.minus(used), booked, atStart: toPrior && n > 0, deadline: plusYear(r && r.acquired < sale.sold ? r.acquired : sale.sold) };
    });

    const lines: SaleLine[] = [];
    const add = (category: 3 | 4, label: string, amount: Dec, note?: string, always = false) => { if (always || !amount.isZero()) lines.push({ category, label, amount: amount.toFixed(2), ...(note && { note }) }); };
    for (const { period, sale, computable, gain, deferred, used, excess, booked, deadline } of records) {
        const { category, name } = sale, r = sale.replacement;
        if (period === current) {
            add(category, `Venta: ${name}`, (deferred ? ZERO : gain).minus(booked), [
                `Precio ${money(D(sale.price))} menos costo impositivo ${money(computable)}: ${gain.isNegative() ? "pérdida" : "ganancia"} de ${money(gain.abs())}`,
                deferred && "No tributa ahora: optó por venta y reemplazo",
                !booked.isZero() && `Se saca lo ya registrado: ${money(booked)}`,
            ].filter(Boolean).join(". "), true);
            if (sale.replace && !deferred) notes.add(`${name}: la venta no da ganancia, la opción de reemplazo no tiene efecto.`);
            if (deferred) notes.add(`${name}: la opción de reemplazo se comunica a ARCA en el servicio «Transferencia de Inmuebles», aunque sea un bien mueble, antes del vencimiento de la declaración de este ejercicio. Después hay que informar la compra (RG 2140).`);
        }
        if (!deferred) continue;
        if (excess.greaterThan(0)) {
            if (deadline >= current.start && deadline <= current.end) {
                // Vence el plazo: lo que no se afectó tributa, actualizado desde el cierre de la venta (art. 71; decreto, art. 159).
                const [a, b] = [at(period.end.slice(0, 7)), at(current.end.slice(0, 7))], coefficient = period === current ? D(1) : a && b ? b.div(a) : null;
                if (!coefficient) notes.add(`${name}: falta un índice para actualizar la ganancia que tributa por vencer el plazo de reemplazo.`);
                add(category, `Reemplazo de ${name}: ganancia sin afectar`, roundMoney(excess.times(coefficient ?? 1)), `${r ? `El reemplazo costó ${money(D(r.cost))}, menos que la ganancia` : "No se compró el reemplazo"}. El plazo venció el ${dmy(deadline)}${coefficient && !coefficient.equals(1) ? "; actualizada por IPC" : ""}`);
                if (!r) notes.add(`${name}: por no reemplazar en término pueden corresponder intereses (decreto, art. 159).`);
            } else if (deadline > current.end) notes.add(r ? `${name}: ${money(excess)} de la ganancia superan el costo del reemplazo y tributan en el ejercicio en que vence el plazo, ${dmy(deadline)}.` : `${name}: hay tiempo hasta el ${dmy(deadline)} para comprar el reemplazo. Cuando se compre, cargalo en el ejercicio de la venta; si no, los ${money(gain)} tributan en el ejercicio en que vence el plazo.`);
        }
        if (!r || used.isZero() || r.acquired > current.end) continue;
        // La amortización que sobra: en un auto, sólo si el costo reducido queda por debajo del tope.
        const extra = r.car ? min(D(r.cost), D(CAR_COST)).minus(min(D(r.cost).minus(used), D(CAR_COST))) : used;
        const coefficient = r.car ? D(1) : update(current, r.acquired, current.end.slice(0, 7), r.name), n = years(r.acquired, current);
        const share = (count: number) => roundMoney(accumulatedAfter(extra, r.years, count).times(coefficient));
        if (period === current) {
            add(category, `Reemplazo por ${r.name}: amortización de años anteriores`, share(n), "El reemplazo se compró en un ejercicio anterior: se devuelve lo amortizado de más (decreto, art. 159)");
            if (r.car) notes.add(`${r.name}: es un auto con tope, así que la ganancia afectada casi no baja su amortización. Queda para cuando se venda: ahí marcá que reemplazó a ${name}.`);
        }
        if (!records.some((x) => x.sale.from === sale.id)) add(category, `Reemplazo por ${r.name}: menor amortización`, share(n + 1).minus(share(n)), `Se amortiza sobre ${money(D(r.cost).minus(used))}: el costo menos los ${money(used)} de ganancia afectada (art. 71)`);
    }
    const own = records.filter((r) => r.period === current);
    return {
        lines, notes: [...notes], total: sum(lines.map((l) => l.amount)).toFixed(2),
        /** Valor al inicio de lo vendido, para el ajuste estático (art. 106 inc. a), anteúltimo párrafo). */
        startValue: sum(own.filter((r) => r.atStart).map((r) => r.computable)).toFixed(2),
        results: own.map((r) => ({ id: r.sale.id, computable: r.computable.toFixed(2), gain: r.gain.toFixed(2) })),
        /** Bienes que reemplazaron a otros, para elegirlos cuando se vendan. */
        replacements: records.filter((r) => r.used.greaterThan(0)).map((r) => ({ id: r.sale.id, name: `${r.sale.replacement!.name} (reemplazó a ${r.sale.name})` })),
    };
}
export type SettledSales = ReturnType<typeof settleSales>;
