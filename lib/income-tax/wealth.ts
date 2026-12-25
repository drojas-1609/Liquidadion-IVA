import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { formatMoney } from "../format";
import { CAP_NOTE } from "./monotributo-cap-types";
import type { IncomeTaxSummary } from "./summary";
import type { IncomeTax } from "./tax";
import { kindInfo, type DeductionKey, type YearData } from "./types";
import { CONCEPTS, isDebt, WEALTH_KINDS, type WealthItem, type YearWealth } from "./wealth-types";

type Dec = Prisma.Decimal;
const pesos = (d: Dec) => `$ ${formatMoney(d.toFixed(2))}`;
/** Bienes menos deudas. null: falta algún valor. */
const net = (items: readonly WealthItem[], at: "opening" | "closing") => (items.some((i) => i[at] === "") ? null : sum(items.map((i) => D(i[at]).times(isDebt(i.kind) ? -1 : 1))));

/** column: I, en qué se usó; II, de dónde salió. Como en el cuadro de ARCA, las dos suman igual. */
export interface WealthRow { label: string; column: 1 | 2; amount: string; note?: string }

/**
 * Justificación patrimonial y monto consumido, que sale por diferencia. data: con las participaciones en sociedades simples.
 * salesGap: lo que la venta de bienes de uso movió de patrimonio y no está en el resultado. prior: patrimonio del año anterior.
 */
export function settleWealth(data: YearData, summary: IncomeTaxSummary, tax: IncomeTax | null, year: number, salesGap: string, prior: YearWealth | null) {
    const { items, concepts } = data.wealth, loaded = items.length + concepts.length > 0;
    const [opening, closing] = [net(items, "opening"), net(items, "closing")], notes: string[] = [], rows: WealthRow[] = [];
    let consumed: Dec | null = null;
    const missing = items.filter((i) => i.opening === "" || i.closing === "").map((i) => i.name || WEALTH_KINDS[i.kind]);
    if (missing.length > 0) notes.push(`Falta el valor al inicio o al cierre de: ${missing.join(", ")}. Si no lo tenía, poné 0.`);
    const before = prior && prior.items.length > 0 ? net(prior.items, "closing") : null;
    if (loaded && before && opening && !before.equals(opening)) notes.push(`El patrimonio al inicio (${pesos(opening)}) no coincide con el cierre de ${year - 1} (${pesos(before)}).`);
    if (loaded && !tax) notes.push(`La app no tiene los montos de ARCA para ${year}: no puede calcular el monto consumido.`);
    if (items.length > 0 && tax && opening && closing) {
        // Exentas netas de su costo. Los inmuebles del país están exentos desde 2026 (art. 26 inc. n).
        const free = data.incomes.filter((r) => { const { scale, flat, foreign } = kindInfo(r.kind); return !scale && !flat && !foreign; });
        const property = year >= 2026 ? data.incomes.filter((r) => r.kind === "PROPERTY") : [];
        const exempt = D(summary.exempt).minus(summary.monotributoExpenses).minus(sum(free.map((r) => r.expenses))).plus(sum(property.map((r) => D(r.amount).minus(r.expenses))));
        const parts: [string, Dec][] = [
            ["Amortizaciones", sum(data.adjustments.filter((a) => a.reason === "AMORTIZATION").map((a) => a.amount))],
            ["Ajuste por inflación de la empresa", D(summary.inflation.fixed).plus(summary.inflation.dynamic).negated()],
            ["Venta de bienes de uso, diferencia entre el costo impositivo y el de compra", D(salesGap)],
            ["Compras del año anterior deducidas por dejar el monotributo", D(summary.transition.priorYear)],
            [CAP_NOTE, D(summary.cap.applied).negated()],
            ...concepts.map((c): [string, Dec] => [c.note || CONCEPTS[c.kind].label.split(" · ")[1], D(c.amount).times(CONCEPTS[c.kind].justifies ? 1 : -1)]),
            ...(exempt.isNegative() ? [["Pérdida en rentas exentas", exempt] as [string, Dec]] : []),
        ];
        const side = (sign: 1 | -1) => parts.map(([label, amount]) => [label, amount.times(sign)] as const).filter(([, amount]) => amount.greaterThan(0));
        const total = (list: readonly (readonly [string, Dec])[]) => sum(list.map(([, amount]) => amount)), detail = (list: readonly (readonly [string, Dec])[]) => list.map(([label, amount]) => `${label}: ${pesos(amount)}`).join(". ") || undefined;
        const plus = side(1), less = side(-1), result = D(tax.periodResult);
        consumed = sum([opening, result, exempt.isNegative() ? ZERO : exempt, ...parts.map(([, amount]) => amount)]).minus(closing);
        const add = (label: string, column: 1 | 2, amount: Dec, note?: string) => rows.push({ label, column, amount: amount.toFixed(2), ...(note && { note }) });
        add("Monto consumido", 1, consumed);
        add("Otros conceptos que no justifican erogaciones ni aumentos patrimoniales", 1, total(less), detail(less));
        add("Ganancias o ingresos exentos, no alcanzados o del monotributo", 2, exempt.isNegative() ? ZERO : exempt, D(summary.monotributoExpenses).isZero() ? undefined : `Después de ${pesos(D(summary.monotributoExpenses))} de gastos del monotributo`);
        add("Otros conceptos que justifican erogaciones o aumentos patrimoniales", 2, total(plus), detail(plus));
        add("Resultado impositivo del período", result.isNegative() ? 1 : 2, result.abs(), "Antes de pérdidas de otros años y de deducciones personales, con el impuesto cedular y el exterior");
        add("Patrimonio neto al inicio", 2, opening);
        add("Patrimonio neto al cierre", 1, closing);

        // Lo deducido ya salió del resultado: en el consumo sólo está lo que se pagó y no se dedujo. El 10 % es sobre el mismo alquiler.
        const { RENT_TENTH = "0", RENT = "0", ...paid } = data.deductions as Partial<Record<DeductionKey, string>>;
        const rent = D(RENT).greaterThan(RENT_TENTH) ? D(RENT) : D(RENT_TENTH);
        const known = sum([rent, ...Object.values(paid)]).minus(tax.deducted).plus(summary.notDeductible);
        if (!consumed.greaterThan(0)) notes.push("El monto consumido da cero o negativo: hay un aumento de patrimonio sin justificar, que se considera ganancia (decreto, art. 70). Revisá bienes, deudas y rentas, o cargá lo que lo justifica.");
        else if (consumed.lessThan(known)) notes.push(`El monto consumido es menor que los gastos personales ya cargados que no se dedujeron (${pesos(known)}).`);
        if (data.incomes.some((r) => ["SHARES", "PROPERTY", "FOREIGN_SALES", "FOREIGN_PROPERTY", "INVESTMENT_15"].includes(r.kind) && Number(r.expenses) > 0) && !concepts.some((c) => c.kind === "UPDATED_COST")) notes.push("Hay ventas en «Otras rentas». Si su costo está actualizado, cargá abajo lo que supera al valor de compra: justifica patrimonio.");
        if (data.incomes.some((r) => r.kind === "COMPANY_SHARE")) notes.push("La parte de la sociedad simple puede incluir amortizaciones y ajuste por inflación, que no mueven dinero. La app no los separa: cargá su parte abajo.");
        if (!D(summary.capitalGoods).isZero()) notes.push(`Las compras de bienes de uso del año (${pesos(D(summary.capitalGoods))}) tienen que estar en los bienes al cierre, si siguen en su poder.`);
    }
    return { loaded, opening: opening?.toFixed(2) ?? null, closing: closing?.toFixed(2) ?? null, consumed: consumed?.toFixed(2) ?? null, rows, notes };
}
export type SettledWealth = ReturnType<typeof settleWealth>;
