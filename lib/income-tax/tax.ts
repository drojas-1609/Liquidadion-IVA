import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { formatMoney } from "../format";
import type { IncomeTaxSummary } from "./summary";
import { TABLES, type YearTable } from "./tables";
import { CATEGORY_LABEL, CREDIT_LABEL, DEDUCTION_LABEL, RELATIVE_LABEL, SUBTRACTS, type AdjustmentReason, type Category, type CreditKey, type DeductionKey, type YearData } from "./types";

type Dec = Prisma.Decimal;
const min = (a: Dec, b: Dec) => (a.lessThan(b) ? a : b);
const positive = (d: Dec) => (d.isNegative() ? ZERO : d);
/** Orden para compensar quebrantos y deducciones entre categorías (ley, art. 25; decreto 862/2019, arts. 74 y 189). */
const ORDER: readonly Category[] = [2, 1, 3, 4];
const FIVE_PERCENT: readonly DeductionKey[] = ["HEALTH_PLAN", "MEDICAL_FEES", "DONATIONS"];
const MORTGAGE_CAP = "20000";

/** module: el de la declaración simplificada (F.2711) donde va ese dato. */
export interface TaxStep { module: 1 | 2 | 3 | 4; label: string; amount: string; note?: string; total?: true }

export function scaleTax(taxable: Dec, table: YearTable) {
    const [from, fixed, rate] = table.scale.findLast(([f]) => taxable.greaterThan(f)) ?? table.scale[0];
    return { tax: roundMoney(taxable.minus(from).times(rate).div(100).plus(fixed)), from, fixed, rate };
}

/** Del resultado por categoría al saldo. null: ARCA todavía no publicó, o la app no tiene, los montos de ese año. */
export function computeTax(summary: IncomeTaxSummary, data: YearData, year: number) {
    const table = TABLES[year];
    if (!table) return null;
    const steps: TaxStep[] = [];
    const add = (module: TaxStep["module"], label: string, amount: Dec, note?: string, total?: true) => { steps.push({ module, label, amount: amount.toFixed(2), ...(note && { note }), ...(total && { total }) }); };

    // Módulo 1: comprobantes por fecha de emisión y ajustes. La amortización va en el módulo 2.
    const adjusted = (side: "INCOME" | "EXPENSE", reasons: readonly AdjustmentReason[]) => sum(data.adjustments.filter((a) => a.side === side && reasons.includes(a.reason)).map((a) => D(a.amount).times(SUBTRACTS.includes(a.reason) ? -1 : 1)));
    for (const [side, name, base] of [["INCOME", "Ingresos", sum(summary.activities.map((a) => a.amount))], ["EXPENSE", "Egresos computables", sum(summary.categories.map((c) => c.expense)).plus(summary.expensePending)]] as const) {
        const timing = adjusted(side, ["PRIOR_YEAR", "OTHER_YEAR"]), other = adjusted(side, ["UNBILLED", "DISCOUNT"]);
        add(1, `${name} por fecha de factura`, base);
        if (!timing.isZero()) add(1, `${name}: ajuste por criterio de imputación`, timing);
        if (!other.isZero()) add(1, `${name}: otros ajustes`, other);
        add(1, `${name} a distribuir`, base.plus(timing).plus(other), undefined, true);
    }

    // Módulo 2: resultado por categoría; los quebrantos de una se compensan con las otras.
    const left = new Map(ORDER.map((c) => [c, ZERO]));
    let loss = ZERO;
    for (const c of summary.categories) {
        const amortization = sum(data.adjustments.filter((a) => a.reason === "AMORTIZATION" && a.category === c.category).map((a) => a.amount));
        add(2, `Resultado neto · ${CATEGORY_LABEL[c.category]}`, D(c.net), amortization.isZero() ? undefined : `Incluye amortizaciones por $ ${formatMoney(amortization.toFixed(2))}`);
        if (D(c.net).isNegative()) loss = loss.minus(c.net); else left.set(c.category, D(c.net));
    }
    const absorb = (amount: Dec) => { for (const c of ORDER) { const used = min(left.get(c)!, amount); left.set(c, left.get(c)!.minus(used)); amount = amount.minus(used); } };
    absorb(loss);
    const net = sum(summary.categories.map((c) => c.net));
    add(2, "Resultado neto del año", net, undefined, true);

    // Módulo 3: deducciones generales. El 5 % se calcula antes de restar las tres que lo usan (art. 85, último párrafo).
    const paid = (k: DeductionKey) => D(data.deductions[k] ?? 0);
    const cap: Partial<Record<DeductionKey, Dec>> = { LIFE_INSURANCE: D(table.insurance), RETIREMENT_INSURANCE: D(table.insurance), MORTGAGE: D(MORTGAGE_CAP), RENT: D(table.exempt), EDUCATION: roundMoney(D(table.exempt).times("0.4")), DOMESTIC: D(table.exempt) };
    let deductions = ZERO;
    const deduct = (k: DeductionKey, limit: Dec | undefined, limitName: string) => {
        if (paid(k).isZero()) return;
        const partial = k === "RENT" || k === "MEDICAL_FEES", base = partial ? roundMoney(paid(k).times("0.4")) : paid(k);
        const amount = limit ? min(base, limit) : base;
        const notes = [partial && "40 % de lo pagado", limit && amount.lessThan(base) && `Limitada al tope ${limitName}`].filter(Boolean).join(". ");
        add(3, DEDUCTION_LABEL[k], amount.negated(), notes || undefined);
        deductions = deductions.plus(amount);
    };
    const keys = Object.keys(DEDUCTION_LABEL) as DeductionKey[];
    for (const k of keys.filter((k) => !FIVE_PERCENT.includes(k))) deduct(k, cap[k], "del año");
    const five = roundMoney(positive(net.minus(deductions)).times("0.05"));
    for (const k of FIVE_PERCENT) deduct(k, five, "del 5 % de la ganancia neta");
    absorb(deductions);
    const result = net.minus(deductions), available = sum(left.values());
    add(3, "Resultado después de deducciones generales", result, undefined, true);

    // Deducciones personales (art. 30). La especial no supera lo que queda de las rentas que la habilitan (decreto, art. 98).
    let personal = D(table.exempt);
    add(3, "Ganancia no imponible", personal.negated());
    for (const r of data.family) {
        const annual = { SPOUSE: table.spouse, CHILD: table.child, DISABLED_CHILD: table.disabledChild }[r.kind];
        const amount = roundMoney(D(annual).times(r.months).div(12).times(r.share).div(100));
        add(3, RELATIVE_LABEL[r.kind], amount.negated(), [r.months < 12 && `${r.months} ${r.months === 1 ? "mes" : "meses"}`, r.share === 50 && "50 %"].filter(Boolean).join(", ") || undefined);
        personal = personal.plus(amount);
    }
    const eligible = left.get(4)!.plus(data.special.personalWork ? left.get(3)! : ZERO);
    const special = data.special.contributionsPaid ? min(eligible, D(data.special.newProfessional ? table.specialNew : table.special)) : ZERO;
    add(3, "Deducción especial", special.negated(), !data.special.contributionsPaid ? "No se computa sin los aportes de autónomos pagos" : data.special.newProfessional ? "Nuevo profesional o emprendedor" : undefined);
    const personalUsed = min(personal.plus(special), available);
    add(3, "Deducciones personales computables", personalUsed.negated(), personalUsed.lessThan(personal.plus(special)) ? "Hasta agotar la ganancia" : undefined, true);

    // Módulo 4: impuesto y saldo.
    const taxable = available.minus(personalUsed), { tax, from, fixed, rate } = scaleTax(taxable, table);
    add(4, "Ganancia neta sujeta a impuesto", taxable, undefined, true);
    add(4, "Impuesto determinado", tax, `$ ${formatMoney(D(fixed).toFixed(2))} más el ${rate} % de lo que supera $ ${formatMoney(D(from).toFixed(2))}`, true);
    let balance = tax, bankTaxCarried = ZERO;
    for (const k of Object.keys(CREDIT_LABEL) as CreditKey[]) {
        const credit = D(data.credits[k] ?? 0);
        if (credit.isZero()) continue;
        // Decreto 380/2001, art. 13: el remanente pasa a otros años, no genera saldo a favor.
        const used = k === "BANK_TAX" ? min(credit, balance) : credit;
        if (k === "BANK_TAX") bankTaxCarried = credit.minus(used);
        add(4, CREDIT_LABEL[k], used.negated(), used.lessThan(credit) ? "Hasta el impuesto determinado" : undefined);
        balance = balance.minus(used);
    }
    add(4, balance.isNegative() ? "Saldo a favor" : "Saldo a pagar", balance.abs(), undefined, true);
    return { steps, result: result.toFixed(2), tax: tax.toFixed(2), balance: balance.toFixed(2), bankTaxCarried: bankTaxCarried.toFixed(2) };
}
export type IncomeTax = NonNullable<ReturnType<typeof computeTax>>;
