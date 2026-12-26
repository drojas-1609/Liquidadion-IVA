import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { EspGroup } from "../eecc/catalog";
import { formatMoney } from "../format";
import { settleSales, type SalePeriod } from "./asset-sales";
import { CAR_COST, parseSales } from "./asset-sales-types";
import { advancesTotal } from "./company-advances";
import { isCapChoices } from "./monotributo-cap-types";
import { ADVANCE_KIND, addMonths, COMPANY_ADJUSTMENT_LABEL, isBankTax, MOVEMENT, EMPTY_COMPANY, SPECIFIC_KIND, type Car, type CompanyAdjustment, type CompanyData, type ForeignIncome, type Movement, type SpecificKind, type SpecificResult } from "./company-types";
import { inflationAdjustment } from "./inflation";
import { isCountry, onlyTaxedAbroad } from "./treaties";
import { CREDIT_LABEL, type CreditKey } from "./types";
import { cleanWithholdings, isWithholdings } from "./withholdings";

/**
 * Ganancias de sociedades: del resultado del balance al impositivo, en el orden del F.713 de ARCA.
 * Normas y fuentes en docs/normativa/ganancias-sociedades.md.
 */
type Dec = Prisma.Decimal;
const min = (a: Dec, b: Dec) => (a.lessThan(b) ? a : b);
const max = (a: Dec, b: Dec) => (a.lessThan(b) ? b : a);

/** Escala del art. 73 por año de inicio del ejercicio: desde, impuesto fijo, porcentaje. */
export const COMPANY_SCALE: Readonly<Record<number, readonly (readonly [from: string, fixed: string, rate: number])[]>> = {
    2024: [["0", "0", 25], ["34703523.08", "8675880.77", 30], ["347035230.79", "102375393.08", 35]],
    2025: [["0", "0", 25], ["101679575.26", "25419893.82", 30], ["1016795752.62", "299954747.02", 35]],
    2026: [["0", "0", 25], ["133514185.74", "33378546.43", 30], ["1335141857.38", "393866847.93", 35]],
    2027: [["0", "0", 25], ["177751748.19", "44437937.05", 30], ["1777517481.93", "524367657.17", 35]],
};
/** Art. 91 inc. i): monto fijo por persona. */
const PER_DIRECTOR = 12_500;
/** RG (AFIP) 94/98: gastos por auto y por año. Importe nominal, sin actualizar. */
const CAR_EXPENSES = 7_200;
/** Art. 91 inc. h): porcentaje de los sueldos pagados. */
const REPRESENTATION_PERCENT = "1.5";


export interface OpeningAccount { id: string; code: string; name: string; group: EspGroup | null; related: boolean; /** Saldo deudor positivo. */ amount: string }
/** Qué entra en el ajuste estático si el estudio no decide otra cosa (art. 106 incs. a) y b)). review: depende del caso. */
export function defaultExposure(a: Pick<OpeningAccount, "group" | "name" | "related">): { exposed: boolean; review: boolean } {
    if (a.group === "FIXED_ASSETS" || a.group === "INTANGIBLES" || a.group === "INVESTMENT_PROPERTY") return { exposed: false, review: false };
    if (a.group === "PROVISIONS") return { exposed: false, review: true };
    // Anticipos, retenciones y pagos a cuenta de Ganancias (inc. a) 16), y el propio impuesto, que no es una provisión admitida (inc. b) I 1).
    if ((a.group === "TAX_CREDITS" || a.group === "TAX_PAYABLES") && (/ganancias|iigg/i.test(a.name) || isBankTax(a.name))) return { exposed: false, review: true };
    // Acciones, cuotas y fondos comunes de inversión (inc. a) 7).
    if (a.group === "INVESTMENTS" && /acci[oó]n|cuota|participaci|fondos? com[uú]n|\bfci\b/i.test(a.name)) return { exposed: false, review: true };
    // Los honorarios de directores son pasivo sólo si se dedujeron (inc. b) I 3).
    if (/honorarios.*(director|socio)|(director|socio).*honorarios/i.test(a.name)) return { exposed: true, review: true };
    return { exposed: true, review: a.related || a.group === "INVESTMENTS" || a.group === "OTHER_INVESTMENTS" };
}

export interface CompanyInput {
    startDate: string;
    endDate: string;
    /** Sociedad de la Sección IV (sociedad simple). */
    simple: boolean;
    /** Resultado antes del impuesto e impuesto registrado (gasto positivo), según el libro ajustado y el histórico. */
    adjusted: { preTax: string; tax: string };
    historic: { preTax: string };
    /** Saldos históricos de activo y pasivo al cierre anterior; null: no hay apertura cargada. */
    opening: OpeningAccount[] | null;
    /** Índice por mes (AAAA-MM). La serie de FACPCE sigue al IPC nacional desde 2017. */
    indexes: Readonly<Record<string, string>>;
    partners: { cuit: string; name: string; percent: string | null }[];
    /** Ejercicios anteriores con bienes de uso vendidos: el reemplazo sigue teniendo efecto. */
    priorSales?: readonly SalePeriod[];
}
export interface CompanyStep { module: 1 | 3 | 4 | 5 | 6; label: string; amount: string; note?: string; total?: true }

export function computeCompany(input: CompanyInput, data: CompanyData) {
    const close = input.endDate.slice(0, 7), simple = input.simple && !data.opted;
    const notes: string[] = [];
    const money = (d: Dec) => `$ ${formatMoney(d.toFixed(2))}`;

    const at = (m: string) => (input.indexes[m] ? D(input.indexes[m]) : null), closeIndex = at(close);
    const accounts = (input.opening ?? []).map((a) => { const d = defaultExposure(a); return { ...a, review: d.review, exposed: data.exposed[a.id] ?? d.exposed }; });
    const exposed = sum(accounts.filter((a) => a.exposed).map((a) => a.amount)).plus(data.soldAssets);
    const { applies, accumulated, fixed, dynamic, notes: inflationNotes } = inflationAdjustment(input.indexes, addMonths(input.startDate.slice(0, 7), -1), close, input.opening ? exposed : null, data.movements);
    if (applies && !input.opening) notes.push("El ejercicio no tiene apertura histórica: falta el ajuste estático, que sale de los saldos del cierre anterior. Si es el primer ejercicio, no corresponde.");
    notes.push(...inflationNotes);

    const preTax = D(input.adjusted.preTax), accountingInflation = D(input.historic.preTax).minus(preTax);
    const manual = sum(data.adjustments.map((a) => D(a.amount).times(a.sign === "ADD" ? 1 : -1)));
    // Cada auto con su propio tope: lo que le sobra a uno no cubre a otro.
    const over = (spent: string, cap: Dec) => max(D(spent).minus(cap), ZERO);
    const carDepreciation = sum(data.cars.map((c) => over(c.depreciation, roundMoney(D(CAR_COST).div(c.years))))), carExpenses = sum(data.cars.map((c) => over(c.expenses, D(CAR_EXPENSES))));
    const representationCap = roundMoney(D(data.representation.wages || 0).times(REPRESENTATION_PERCENT).div(100)), representation = over(data.representation.amount || "0", representationCap);
    const sales = settleSales([...input.priorSales ?? [], { start: input.startDate, end: input.endDate, sales: data.sales }], input.indexes, { adjusts: () => true, books: true });
    notes.push(...sales.notes);
    if (applies && D(sales.startValue).greaterThan(data.soldAssets)) notes.push(`Los bienes de uso vendidos valían ${money(D(sales.startValue))} al inicio: ese importe se computa en el ajuste estático (art. 106 inc. a). Cargalo abajo, en «Valor al inicio de los bienes no computados que se vendieron».`);
    const donations = D(data.donations), fees = simple ? ZERO : D(data.directors.amount);
    // Título VIII: lo del exterior sale del resultado argentino y se determina aparte.
    const foreignBooked = sum(data.foreign.items.map((f) => f.booked)), foreignItems = data.foreign.items.filter((f) => !onlyTaxedAbroad(f.country)), foreignNet = (securities: boolean) => sum(foreignItems.filter((f) => f.securities === securities).map((f) => D(f.income).minus(f.expenses)));
    const foreignOther = foreignNet(false), foreignSales = foreignNet(true), foreignSalesGain = max(foreignSales, ZERO);
    // Art. 25: la pérdida de una clase no baja otras ganancias. Sale del resultado y queda para ganancias de su clase.
    const specific = (Object.keys(SPECIFIC_KIND) as SpecificKind[]).map((kind) => { const items = data.specific.items.filter((x) => x.kind === kind); return { kind, items, net: sum(items.map((x) => x.result)) }; });
    const specificItems = sum(specific.map((s) => sum(s.items.map((x) => D(x.result).minus(x.booked))).plus(max(s.net.negated(), ZERO))));
    const beforeFees = D(input.historic.preTax).minus(foreignBooked).plus(manual).plus(carDepreciation).plus(carExpenses).plus(sales.total).plus(specificItems).plus(representation).plus(fixed).plus(dynamic).plus(donations).plus(data.directors.booked ? fees : ZERO);

    // Pérdidas anteriores: cinco años; las de ejercicios iniciados desde 2025 se actualizan por IPC (art. 25).
    const inFiveYears = (map: Record<string, string>) => Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).filter(([m]) => m < close && addMonths(m, 60) >= close);
    const current = (map: Record<string, string>) => inFiveYears(map).map(([month, amount]) => {
        const from = at(month), indexed = month >= "2025-12" && from && closeIndex;
        if (month >= "2025-12" && !indexed) notes.push(`La pérdida de ${month} va sin actualizar: falta un índice.`);
        const coefficient = indexed ? closeIndex.div(from) : D(1);
        return { month, coefficient, indexed: !!indexed, current: roundMoney(D(amount).times(coefficient)) };
    });
    // La sociedad simple pasa a los socios todas sus pérdidas, menos las específicas (art. 54).
    const losses = simple ? [] : current(data.losses), foreignLosses = simple ? [] : current(data.foreign.losses);
    const specificLosses = specific.map((s) => { const list = current(data.specific.losses[s.kind]), gain = max(s.net, ZERO); return { ...s, list, gain, used: min(sum(list.map((l) => l.current)), gain) }; }), specificUsed = sum(specificLosses.map((s) => s.used));
    // Art. 132: igual con las ventas de acciones y títulos del exterior. En la sociedad simple tampoco pasan a los socios (art. 147).
    const foreignSalesLosses = current(data.foreign.securitiesLosses), foreignSalesTaxed = max(foreignSalesGain.minus(sum(foreignSalesLosses.map((l) => l.current))), ZERO);
    const foreignResult = foreignOther.plus(foreignSalesTaxed);
    const scale = COMPANY_SCALE[Number(input.startDate.slice(0, 4))];
    const determine = (feesAllowed: Dec) => {
        const net = beforeFees.minus(feesAllowed);
        // La sociedad simple no las deduce: las computan los socios (decreto, art. 202).
        const donationsAllowed = simple ? ZERO : min(donations, roundMoney(max(net, ZERO).times("0.05")));
        const result = net.minus(donationsAllowed);
        const own = result.minus(specificUsed), afterLosses = own.minus(sum(losses.map((l) => l.current))), local = max(afterLosses, ZERO);
        // La pérdida del exterior no baja la ganancia argentina; al revés sí, después de usar las del exterior (art. 131).
        const foreign = simple ? ZERO : max(max(foreignResult.minus(sum(foreignLosses.map((l) => l.current))), ZERO).plus(min(afterLosses, ZERO)), ZERO);
        const taxable = local.plus(foreign);
        const taxOn = (base: Dec) => { const row = scale?.findLast(([from]) => base.greaterThan(from)) ?? scale?.[0]; return row ? roundMoney(base.minus(row[0]).times(row[2]).div(100).plus(row[1])) : ZERO; };
        const row = scale?.findLast(([from]) => taxable.greaterThan(from)) ?? scale?.[0], tax = taxOn(taxable);
        // Art. 1: el impuesto de afuera se computa hasta lo que aumenta el argentino por sumar esa ganancia.
        return { net, donationsAllowed, result, own, taxable, foreign, row, tax, foreignLimit: tax.minus(taxOn(local)) };
    };
    // El tope de honorarios depende del impuesto, y el impuesto del tope (decreto, art. 222): se repite hasta que coincide.
    // La utilidad va antes de restarlos: si no, el gasto se limita a sí mismo (CNACAF, Sala I, «Papel Prensa», 27/05/2025).
    const profitBeforeFees = preTax.plus(data.directors.booked ? fees : ZERO);
    const feesFor = (tax: Dec) => min(fees, max(roundMoney(max(profitBeforeFees.minus(tax), ZERO).times("0.25")), D(PER_DIRECTOR).times(data.directors.people)));
    let feesAllowed = fees;
    for (let i = 0; i < 100; i++) { const next = feesFor(determine(feesAllowed).tax); if (next.equals(feesAllowed)) break; feesAllowed = next; }
    const t = determine(feesAllowed);

    const steps: CompanyStep[] = [];
    const add = (module: CompanyStep["module"], label: string, amount: Dec, note?: string, total?: true) => { steps.push({ module, label, amount: amount.toFixed(2), ...(note && { note }), ...(total && { total }) }); };
    add(1, "Resultado del ejercicio según el balance", preTax.minus(input.adjusted.tax), undefined, true);
    if (!D(input.adjusted.tax).isZero()) add(4, "Impuesto a las ganancias registrado", D(input.adjusted.tax), "No es deducible (art. 92 inc. d)");
    if (!foreignBooked.isZero()) add(3, "Se separa el resultado del exterior registrado", foreignBooked.negated(), "Se determina aparte (ley, título VIII)");
    if (!accountingInflation.isZero()) add(4, "Se saca el ajuste por inflación contable", accountingInflation, "Diferencia entre el libro ajustado y el histórico");
    for (const a of data.adjustments) add(4, COMPANY_ADJUSTMENT_LABEL[a.kind], D(a.amount).times(a.sign === "ADD" ? 1 : -1), a.note || undefined);
    if (!carDepreciation.isZero()) add(4, "Autos: amortización y alquiler por encima del tope", carDepreciation, `Se deduce lo que corresponde a un auto de ${money(D(CAR_COST))}`);
    if (!carExpenses.isZero()) add(4, "Autos: gastos por encima del tope", carExpenses, `Tope: ${money(D(CAR_EXPENSES))} por auto`);
    for (const l of sales.lines) add(4, l.label, D(l.amount), l.note);
    for (const s of specific) {
        for (const x of s.items) add(4, `${SPECIFIC_KIND[s.kind]}: ${x.note || "sin detalle"}`, D(x.result).minus(x.booked), `Resultado impositivo ${money(D(x.result))}, registrado ${money(D(x.booked))}`);
        if (s.net.isNegative()) add(4, `Pérdida específica: ${SPECIFIC_KIND[s.kind]}`, s.net.abs(), "No baja otras ganancias: queda para las de su clase (art. 25)");
    }
    if (!representation.isZero()) add(4, "Gastos de representación por encima del tope", representation, `Deducibles: ${money(representationCap)}, el 1,5 % de los sueldos pagados`);
    if (applies) {
        add(4, "Ajuste por inflación impositivo: estático", fixed, `Capital expuesto al inicio: ${money(exposed)}`);
        add(4, "Ajuste por inflación impositivo: dinámico", dynamic);
    }
    if (!fees.isZero()) add(4, "Honorarios de directores o socios administradores", (data.directors.booked ? fees : ZERO).minus(feesAllowed), `Deducibles: ${money(feesAllowed)} de ${money(fees)}. Tope: 25 % de la utilidad contable antes de los honorarios y después del impuesto, o $ 12.500 por persona`);
    if (!donations.isZero()) add(4, "Donaciones", donations.minus(t.donationsAllowed), simple ? "Las computan los socios, según su parte" : `Deducibles: ${money(t.donationsAllowed)} de ${money(donations)}. Tope: 5 % de la ganancia neta`);
    add(4, "Resultado impositivo", t.result, data.foreign.items.length > 0 ? "De fuente argentina" : undefined, true);
    for (const f of foreignItems) add(4, `Exterior: ${f.note || "sin detalle"}`, D(f.income).minus(f.expenses));
    if (foreignSales.isNegative()) add(4, "Pérdida específica: acciones y títulos del exterior", foreignSales.abs(), "No baja otras ganancias: queda para las del mismo tipo en el exterior (art. 132)");
    if (foreignItems.length > 0) add(4, "Resultado del exterior", foreignOther.plus(foreignSalesGain), undefined, true);

    const lossesLeft: Record<string, string> = {}, foreignLossesLeft: Record<string, string> = {}, foreignCreditsLeft: Record<string, string> = {};
    const specificLeft: Record<SpecificKind, Record<string, string>> = { SECURITIES: {}, DERIVATIVES: {} };
    let shares: { cuit: string; name: string; percent: string; amount: string; withdrawals: string; total: string; foreign: string; foreignSales: string; foreignTax: string; withholding: string; perception: string; bankTax: string; donations: string }[] | null = null;
    let balance: Dec | null = null, advanceBase: Dec | null = null, bankTaxCarried = ZERO;
    const absorb = (list: typeof losses, gain: Dec, left: Record<string, string>, label: string) => {
        let available = gain;
        for (const l of list) {
            const used = min(l.current, available);
            add(5, `${label} ${l.month.slice(5)}/${l.month.slice(0, 4)}`, used.negated(), [l.indexed && `Actualizada por IPC: ${money(l.current)}`, used.lessThan(l.current) && "Hasta agotar la ganancia"].filter(Boolean).join(". ") || undefined);
            available = available.minus(used);
            if (used.lessThan(l.current)) left[l.month] = roundMoney(l.current.minus(used).div(l.coefficient)).toFixed(2);
        }
        return available;
    };
    const carry = (map: Record<string, string>, text: string) => { const left = Object.entries(map).filter(([m]) => addMonths(m, 60) > close); if (left.length > 0) notes.push(`${text}: ${left.map(([m, a]) => `${m.slice(5)}/${m.slice(0, 4)}, $ ${formatMoney(a)}`).join("; ")}.`); };
    // Primero dentro de su clase, contra la ganancia neta del mismo tipo de operaciones (art. 25).
    for (const s of specificLosses) {
        absorb(s.list, s.gain, specificLeft[s.kind], `${SPECIFIC_KIND[s.kind]}: pérdida del cierre`);
        if (s.net.isNegative()) notes.push(`${SPECIFIC_KIND[s.kind]}: pérdida de ${money(s.net.abs())}. No baja otras ganancias${simple ? " ni pasa a los socios" : ""}. Cargala en los próximos ejercicios en su clase, cierre ${close.slice(5)}/${close.slice(0, 4)}: vale cinco años.`);
        carry(specificLeft[s.kind], `${SPECIFIC_KIND[s.kind]}: quedan pérdidas para el próximo ejercicio, en pesos de su cierre`);
    }
    const onlyAbroad = data.foreign.items.filter((f) => onlyTaxedAbroad(f.country));
    if (onlyAbroad.length > 0) notes.push(`Por convenio sólo paga en el otro país: ${money(sum(onlyAbroad.map((f) => D(f.income).minus(f.expenses))))}. No está en la ganancia gravada, ni su impuesto como crédito${simple ? ". Cada socio informa su parte como renta exenta" : ""}.`);
    const foreignSalesLeft: Record<string, string> = {};
    absorb(foreignSalesLosses, foreignSalesGain, foreignSalesLeft, "Acciones y títulos del exterior: pérdida del cierre");
    if (foreignSales.isNegative()) notes.push(`Las ventas de acciones y títulos del exterior dan pérdida de ${money(foreignSales.abs())}. No baja otras ganancias, ni argentinas ni del exterior${simple ? ", ni pasa a los socios" : ""}. Cargala en los próximos ejercicios como pérdida de acciones y títulos del exterior, cierre ${close.slice(5)}/${close.slice(0, 4)}: vale cinco años.`);
    carry(foreignSalesLeft, "Acciones y títulos del exterior: quedan pérdidas para el próximo ejercicio, en pesos de su cierre");
    if (simple) {
        if (!specificUsed.isZero()) add(5, "Resultado para repartir entre los socios", t.own, undefined, true);
        // Art. 54: todo el resultado, ganancia o pérdida, va a los socios. No hay impuesto de la sociedad.
        const percent = sum(input.partners.map((p) => p.percent ?? 0));
        if (input.partners.length === 0 || !percent.equals(100)) notes.push(`Las participaciones de los socios suman ${percent.toString()} %: completalas en los datos de la entidad para repartir el resultado.`);
        else {
            // El último se lleva el redondeo.
            const split = (total: Dec) => { let rest = total; return input.partners.map((p, i) => { const part = i === input.partners.length - 1 ? rest : roundMoney(total.times(p.percent!).div(100)); rest = rest.minus(part); return part.toFixed(2); }); };
            const [amount, foreign, foreignSold, foreignTax, withholding, perception, bankTax, gifts] = [t.own, foreignOther, foreignSalesTaxed, sum(foreignItems.map((f) => f.tax)), data.credits.WITHHOLDING, data.credits.PERCEPTION, data.credits.BANK_TAX, donations].map((v) => split(D(v ?? 0)));
            shares = input.partners.map((p, i) => {
                const own = D(data.withdrawals[p.cuit] ?? 0);
                return { cuit: p.cuit, name: p.name, percent: p.percent!, amount: amount[i], withdrawals: own.toFixed(2), total: own.plus(amount[i]).toFixed(2), foreign: foreign[i], foreignSales: foreignSold[i], foreignTax: foreignTax[i], withholding: withholding[i], perception: perception[i], bankTax: bankTax[i], donations: gifts[i] };
            });
        }
    } else {
        // La pérdida argentina del año se compensa primero con lo que queda de la ganancia del exterior; después, las anteriores.
        const foreignGain = absorb(foreignLosses, max(foreignResult, ZERO), foreignLossesLeft, "Pérdida del exterior del cierre");
        const yearLoss = max(t.own.negated().minus(foreignGain), ZERO);
        absorb(losses, max(t.own, ZERO).plus(max(foreignGain.plus(min(t.own, ZERO)), ZERO)), lossesLeft, "Pérdida del cierre");
        add(5, "Ganancia neta sujeta a impuesto", t.taxable, t.foreign.isZero() ? undefined : `Incluye ${money(t.foreign)} del exterior`, true);
        if (t.row) {
            add(5, "Impuesto determinado", t.tax, `$ ${formatMoney(D(t.row[1]).toFixed(2))} más el ${t.row[2]} % de lo que supera $ ${formatMoney(D(t.row[0]).toFixed(2))}`, true);
            // Lo que no entra se usa en los cinco años siguientes (art. 175); primero, lo más viejo.
            const paidAbroad = [...inFiveYears(data.foreign.credits), [close, sum(foreignItems.map((f) => f.tax)).toFixed(2)] as const];
            let room = t.foreignLimit;
            for (const [m, a] of paidAbroad) { const used = min(D(a), room); room = room.minus(used); if (used.lessThan(a)) foreignCreditsLeft[m] = D(a).minus(used).toFixed(2); }
            const abroad = t.foreignLimit.minus(room), abroadTotal = sum(paidAbroad.map(([, a]) => a));
            if (!abroadTotal.isZero()) add(6, "Impuesto análogo pagado en el exterior", abroad.negated(), abroad.lessThan(abroadTotal) ? `Hasta lo que aumenta el impuesto por la ganancia del exterior: ${money(t.foreignLimit)}` : undefined);
            balance = t.tax.minus(abroad);
            // De la base de los anticipos se restan retenciones, percepciones y lo pagado en el exterior; no el impuesto a los débitos ni el saldo a favor (RG 5211, art. 3).
            advanceBase = max(balance.minus(data.credits.WITHHOLDING ?? 0).minus(data.credits.PERCEPTION ?? 0), ZERO);
            const advances = advancesTotal(data);
            for (const k of Object.keys(CREDIT_LABEL) as CreditKey[]) {
                const credit = k === "ADVANCE" && !advances.isZero() ? advances : D(data.credits[k] ?? 0);
                if (credit.isZero()) continue;
                const used = k === "BANK_TAX" ? min(credit, balance) : credit;
                if (k === "BANK_TAX") bankTaxCarried = credit.minus(used);
                add(6, CREDIT_LABEL[k], used.negated(), used.lessThan(credit) ? "Hasta el impuesto determinado" : undefined);
                balance = balance.minus(used);
            }
            add(6, balance.isNegative() ? "Saldo a favor" : "Saldo a pagar", balance.abs(), undefined, true);
        } else notes.push(`La app no tiene la escala de ARCA para ejercicios iniciados en ${input.startDate.slice(0, 4)}: muestra el resultado, sin el impuesto.`);
        if (!yearLoss.isZero()) notes.push(`El ejercicio da pérdida impositiva de ${money(yearLoss)}${foreignGain.isZero() ? "" : ", después de compensar la ganancia del exterior"}. Cargala en los próximos como pérdida del cierre ${close.slice(5)}/${close.slice(0, 4)}: vale cinco años.`);
        if (foreignResult.isNegative()) notes.push(`El exterior da pérdida de ${money(foreignResult.abs())}: no baja la ganancia argentina. Cargala en los próximos ejercicios como pérdida del exterior del cierre ${close.slice(5)}/${close.slice(0, 4)}: vale cinco años.`);
        carry(lossesLeft, "Quedan pérdidas para el próximo ejercicio, en pesos de su cierre");
        carry(foreignLossesLeft, "Quedan pérdidas del exterior para el próximo ejercicio, en pesos de su cierre");
        carry(foreignCreditsLeft, "Queda impuesto pagado en el exterior para usar en los próximos ejercicios");
        if (!bankTaxCarried.isZero()) notes.push(`Quedan ${money(bankTaxCarried)} del impuesto a los débitos y créditos para usar en otros ejercicios.`);
        if (feesAllowed.lessThan(fees)) notes.push("Hay honorarios por encima del tope. Esa parte puede ser no computable para quien los cobró (decreto, art. 223).");
    }
    return { simple, steps, notes, sales, shares, result: t.result.toFixed(2), tax: simple || !t.row ? null : t.tax.toFixed(2), balance: balance?.toFixed(2) ?? null, advanceBase: advanceBase?.toFixed(2) ?? null, lossesLeft, specificLeft,
        inflation: { applies, accumulated: accumulated?.toFixed(1) ?? null, exposed: exposed.toFixed(2), accounts } };
}
export type CompanyTax = ReturnType<typeof computeCompany>;

type Result = { ok: true; value: CompanyData } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/, MONTH = /^20\d\d-(0[1-9]|1[0-2])$/;
const isAmount = (v: unknown): v is string => typeof v === "string" && AMOUNT.test(v);
const isPositive = (v: unknown): v is string => isAmount(v) && Number(v) > 0;
const isNote = (v: unknown): v is string => typeof v === "string" && v.length <= 300;

export function parseCompanyData(body: unknown): Result {
    if (!isObject(body)) return bad("Datos inválidos.");
    const { opted, adjustments, directors, donations, exposed, soldAssets, movements, losses, credits, withdrawals, foreign = EMPTY_COMPANY.foreign, specific = EMPTY_COMPANY.specific, advances = EMPTY_COMPANY.advances, cars = EMPTY_COMPANY.cars, sales = EMPTY_COMPANY.sales, representation = EMPTY_COMPANY.representation, monotributistas = {}, auto = {}, uncapped = [], withholdings = [] } = body;
    if (!isWithholdings(withholdings)) return bad("Revisá las retenciones importadas.");
    if (!isObject(auto) || Object.keys(auto).length > 5000 || !Object.entries(auto).every(([k, a]) => /^(DEPRECIATION|CAP|BANK_TAX|[EA]:\w{1,40})$/.test(k) && isAmount(a))) return bad("Revisá los importes corregidos de lo que la app calcula sola.");
    if (!Array.isArray(uncapped) || uncapped.length > 500 || !uncapped.every((id) => typeof id === "string" && /^\w{1,40}$/.test(id))) return bad("Revisá los autos sin tope.");
    if (!isCapChoices(monotributistas)) return bad("Revisá qué venden los proveedores monotributistas.");
    if (typeof opted !== "boolean" || !Array.isArray(adjustments) || !isObject(directors) || !isObject(exposed) || !Array.isArray(movements) || !isObject(losses) || !isObject(credits) || !isObject(withdrawals)) return bad("Datos inválidos.");
    if (adjustments.length > 200 || movements.length > 1000 || Object.keys(exposed).length > 5000 || Object.keys(losses).length > 20 || Object.keys(withdrawals).length > 200) return bad("Hay demasiados datos.");
    if (!adjustments.every((a) => isObject(a) && typeof a.kind === "string" && Object.hasOwn(COMPANY_ADJUSTMENT_LABEL, a.kind) && (a.sign === "ADD" || a.sign === "SUBTRACT") && isPositive(a.amount) && isNote(a.note))) return bad("Cada ajuste lleva un importe mayor que cero: elegí si suma o resta.");
    if (!movements.every((m) => isObject(m) && typeof m.kind === "string" && Object.hasOwn(MOVEMENT, m.kind) && typeof m.month === "string" && MONTH.test(m.month) && isPositive(m.amount) && isNote(m.note))) return bad("Cada movimiento lleva su mes y un importe mayor que cero.");
    if (!isAmount(directors.amount) || !Number.isInteger(directors.people) || Number(directors.people) < 0 || Number(directors.people) > 100 || typeof directors.booked !== "boolean") return bad("Revisá los honorarios de directores.");
    if (!isAmount(donations) || !isAmount(soldAssets)) return bad("Revisá las donaciones y el valor de los bienes vendidos.");
    if (!Object.entries(exposed).every(([k, v]) => /^\w{1,40}$/.test(k) && typeof v === "boolean")) return bad("Revisá las cuentas del ajuste estático.");
    if (!Object.entries(losses).every(([m, a]) => MONTH.test(m) && isPositive(a))) return bad("Cada pérdida anterior lleva su mes de cierre y un importe mayor que cero.");
    if (!Object.entries(credits).every(([k, a]) => Object.hasOwn(CREDIT_LABEL, k) && (isPositive(a) || (k !== "PRIOR_BALANCE" && a === "0.00")))) return bad("Cada pago a cuenta lleva un importe mayor que cero.");
    if (!Object.entries(withdrawals).every(([k, a]) => /^\d{2}-\d{8}-\d$/.test(k) && isPositive(a))) return bad("Revisá los retiros de los socios.");
    if (!Array.isArray(cars) || cars.length > 500 || !cars.every((c) => isObject(c) && typeof c.assetId === "string" && /^\w{0,40}$/.test(c.assetId) && isNote(c.name) && isAmount(c.depreciation) && isAmount(c.expenses) && Number.isInteger(c.years) && Number(c.years) >= 1 && Number(c.years) <= 50)) return bad("Revisá los autos: cada uno lleva sus importes y una vida útil de 1 a 50 años.");
    const sold = parseSales(sales);
    if (!sold.ok) return sold;
    if (!isObject(representation) || ![representation.amount, representation.wages].every((v) => v === "" || isAmount(v))) return bad("Revisá los gastos de representación.");
    if (!isObject(foreign) || !Array.isArray(foreign.items) || foreign.items.length > 200 || !foreign.items.every((f) => isObject(f) && isNote(f.note) && isAmount(f.income) && isAmount(f.expenses) && isAmount(f.tax) && typeof f.booked === "string" && isAmount(f.booked.replace(/^-/, "")) && ["undefined", "boolean"].includes(typeof f.securities) && isCountry(f.country))
        || ![foreign.losses, foreign.credits, foreign.securitiesLosses ?? {}].every((map) => isObject(map) && Object.keys(map).length <= 20 && Object.entries(map).every(([m, a]) => MONTH.test(m) && isPositive(a)))) return bad("Revisá las rentas del exterior: los importes van en pesos y sólo el registrado en el balance puede ser negativo.");
    const signed = (v: unknown) => typeof v === "string" && isAmount(v.replace(/^-/, "")), classes = isObject(specific) && isObject(specific.losses) ? specific.losses : null;
    if (!isObject(specific) || !classes || !Array.isArray(specific.items) || specific.items.length > 200 || !specific.items.every((x) => isObject(x) && typeof x.kind === "string" && Object.hasOwn(SPECIFIC_KIND, x.kind) && isNote(x.note) && signed(x.result) && signed(x.booked))
        || !Object.keys(SPECIFIC_KIND).every((k) => { const map = classes[k]; return isObject(map) && Object.keys(map).length <= 20 && Object.entries(map).every(([m, a]) => MONTH.test(m) && isPositive(a)); })) return bad("Revisá las acciones, títulos y derivados: cada resultado lleva su importe, y cada pérdida anterior, su cierre.");
    const paid = isObject(advances) && isObject(advances.paid) ? advances.paid : null;
    if (!isObject(advances) || !paid || !(advances.base === "" || isAmount(advances.base)) || !Object.entries(paid).every(([n, p]) => /^[1-9]$/.test(n) && isObject(p) && Object.entries(p).every(([k, a]) => Object.hasOwn(ADVANCE_KIND, k) && isPositive(a)))) return bad("Revisá la base y los importes de los anticipos.");
    return { ok: true, value: {
        foreign: { items: (foreign.items as ForeignIncome[]).map(({ note, income, expenses, tax, booked, securities = false, country }) => ({ note: note.trim(), income, expenses, tax, booked, securities, ...(country && { country }) })), losses: { ...(foreign.losses as object) }, securitiesLosses: { ...(foreign.securitiesLosses as object | undefined) }, credits: { ...(foreign.credits as object) } },
        specific: { items: (specific.items as SpecificResult[]).map(({ kind, note, result, booked }) => ({ kind, note: note.trim(), result, booked })), losses: { SECURITIES: { ...(classes.SECURITIES as object) }, DERIVATIVES: { ...(classes.DERIVATIVES as object) } } },
        cars: (cars as Car[]).map(({ assetId, name, depreciation, years, expenses }) => ({ assetId, name: name.trim(), depreciation, years, expenses })),
        sales: sold.value,
        monotributistas: { ...monotributistas },
        representation: { amount: representation.amount as string, wages: representation.wages as string },
        auto: { ...auto } as CompanyData["auto"], uncapped: [...uncapped] as string[], withholdings: cleanWithholdings(withholdings),
        advances: { base: advances.base as string, paid: Object.fromEntries(Object.entries(paid).map(([n, p]) => [n, { ...(p as object) }])) },
        opted, donations, soldAssets, exposed: { ...exposed } as CompanyData["exposed"], losses: { ...losses } as CompanyData["losses"], credits: { ...credits } as CompanyData["credits"], withdrawals: { ...withdrawals } as CompanyData["withdrawals"],
        directors: { amount: directors.amount, people: Number(directors.people), booked: directors.booked },
        adjustments: (adjustments as CompanyAdjustment[]).map(({ kind, sign, amount, note }) => ({ kind, sign, amount, note: note.trim() })),
        movements: (movements as Movement[]).map(({ kind, month, amount, note }) => ({ kind, month, amount, note: note.trim() })),
    } };
}
