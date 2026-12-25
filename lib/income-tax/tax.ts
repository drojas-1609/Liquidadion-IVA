import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { formatMoney } from "../format";
import type { IncomeTaxSummary } from "./summary";
import { TABLES, type YearTable } from "./tables";
import { CATEGORY_LABEL, CREDIT_LABEL, DEDUCTION_LABEL, FOREIGN_DEDUCTION_LABEL, INCOME_KINDS, kindInfo, MARKET, PERSON_CREDIT_LABEL, RELATIVE_LABEL, SUBTRACTS, WAGES, type AdjustmentReason, type Category, type DeductionKey, type ForeignDeductionKey, type IncomeKind, type YearData } from "./types";

type Dec = Prisma.Decimal;
const min = (a: Dec, b: Dec) => (a.lessThan(b) ? a : b);
const positive = (d: Dec) => (d.isNegative() ? ZERO : d);
/** Orden para compensar quebrantos y deducciones entre categorías (ley, art. 25; decreto 862/2019, arts. 74 y 189). */
const WAGE = 5;
/** Los sueldos y jubilaciones absorben al final (decreto, art. 98). */
const ORDER: readonly (Category | typeof WAGE)[] = [2, 1, 3, 4, WAGE];
const FIVE_PERCENT: readonly DeductionKey[] = ["HEALTH_PLAN", "MEDICAL_FEES", "DONATIONS"];
const MORTGAGE_CAP = "20000";

/** module: el de la declaración simplificada (F.2711) donde va ese dato. */
export interface TaxStep { module: 1 | 2 | 3 | 4; label: string; amount: string; note?: string; total?: true }

export function scaleTax(taxable: Dec, table: YearTable) {
    const [from, fixed, rate] = table.scale.findLast(([f]) => taxable.greaterThan(f)) ?? table.scale[0];
    return { tax: roundMoney(taxable.minus(from).times(rate).div(100).plus(fixed)), from, fixed, rate };
}

/**
 * Del resultado por categoría al saldo. null: ARCA todavía no publicó, o la app no tiene, los montos de ese año.
 * indexes: IPC de diciembre por año, para actualizar las pérdidas desde 2025 (art. 25).
 */
export function computeTax(summary: IncomeTaxSummary, data: YearData, year: number, indexes: Readonly<Record<string, string>> = {}) {
    const table = TABLES[year];
    if (!table) return null;
    const steps: TaxStep[] = [];
    const add = (module: TaxStep["module"], label: string, amount: Dec, note?: string, total?: true) => { steps.push({ module, label, amount: amount.toFixed(2), ...(note && { note }), ...(total && { total }) }); };

    // Módulo 1: comprobantes por fecha de emisión y ajustes. La amortización va en el módulo 2.
    const adjusted = (side: "INCOME" | "EXPENSE", reasons: readonly AdjustmentReason[]) => sum(data.adjustments.filter((a) => a.side === side && reasons.includes(a.reason)).map((a) => D(a.amount).times(SUBTRACTS.includes(a.reason) ? -1 : 1)));
    for (const [side, name, base] of [["INCOME", "Ingresos", sum(summary.activities.map((a) => a.amount)).minus(summary.monotributoIncome).plus(summary.regimeIncome)], ["EXPENSE", "Egresos computables", sum(summary.categories.map((c) => c.expense)).plus(summary.expensePending)]] as const) {
        const timing = adjusted(side, ["PRIOR_YEAR", "OTHER_YEAR"]), other = adjusted(side, ["UNBILLED", "DISCOUNT"]);
        add(1, `${name} por fecha de factura`, base);
        if (!timing.isZero()) add(1, `${name}: ajuste por criterio de imputación`, timing);
        if (!other.isZero()) add(1, `${name}: otros ajustes`, other);
        add(1, `${name} a distribuir`, base.plus(timing).plus(other), undefined, true);
    }

    // Pérdidas de los cinco años anteriores, primero la más vieja (ley, art. 25; decreto, art. 75).
    const lossesNotIndexed = new Set<string>();
    const applyLosses = (map: Record<string, string>, label: string, room: () => Dec, consume: (d: Dec) => void, module: TaxStep["module"] = 3) => {
        const rest: Record<string, string> = {};
        for (let y = year - 5; y < year; y++) {
            if (!map[y]) continue;
            const [from, to] = [indexes[y], indexes[year]], indexed = y >= 2025 && from && to;
            if (y >= 2025 && !indexed) lossesNotIndexed.add(String(y));
            const coefficient = indexed ? D(to).div(from) : D(1), current = roundMoney(D(map[y]).times(coefficient)), used = min(current, room());
            add(module, `${label} de ${y}`, used.negated(), [indexed && `Actualizada por IPC: $ ${formatMoney(current.toFixed(2))}`, used.lessThan(current) && "Hasta agotar la ganancia"].filter(Boolean).join(". ") || undefined);
            consume(used);
            // Lo que queda vuelve a pesos del año de origen: así se carga el año siguiente.
            if (used.lessThan(current)) rest[y] = roundMoney(current.minus(used).div(coefficient)).toFixed(2);
        }
        return rest;
    };

    // Módulo 2: resultado por categoría; los quebrantos de una se compensan con las otras.
    const left = new Map(ORDER.map((c) => [c, ZERO]));
    const of = (kinds: readonly IncomeKind[], field: "amount" | "expenses") => sum(data.incomes.filter((r) => kinds.includes(r.kind)).map((r) => r[field]));
    const wages = of(WAGES, "amount");
    let loss = ZERO;
    // Derivados que no son de cobertura (arts. 25 y 48 inc. j): sus pérdidas anteriores se restan dentro de la segunda categoría (ARCA, consulta 7527832).
    const derivatives = of(["DERIVATIVES"], "amount").minus(of(["DERIVATIVES"], "expenses"));
    let derivativeGain = positive(derivatives);
    const derivativeLossesLeft = applyLosses(data.derivativeLosses, "Pérdida de derivados", () => derivativeGain, (d) => { derivativeGain = derivativeGain.minus(d); }, 2);
    const derivativeUsed = positive(derivatives).minus(derivativeGain);
    if (!summary.categories.some((c) => c.category === 2)) loss = derivativeUsed;
    for (const c of summary.categories) {
        const amortization = sum(data.adjustments.filter((a) => a.reason === "AMORTIZATION" && a.category === c.category).map((a) => a.amount));
        if (c.category === 3) for (const [name, amount] of [["estático", summary.inflation.fixed], ["dinámico", summary.inflation.dynamic]] as const) if (!D(amount).isZero()) add(2, `Ajuste por inflación de la empresa: ${name}`, D(amount), "Ya incluido en el resultado de la tercera categoría");
        const own = c.category === 2 ? D(c.net).minus(derivativeUsed) : D(c.net);
        add(2, `Resultado neto · ${CATEGORY_LABEL[c.category]}`, own, [!D(c.other).isZero() && `Incluye otras rentas por $ ${formatMoney(c.other)}`, !amortization.isZero() && `Incluye amortizaciones por $ ${formatMoney(amortization.toFixed(2))}`, c.category === 2 && !derivativeUsed.isZero() && `Después de $ ${formatMoney(derivativeUsed.toFixed(2))} de pérdidas anteriores de derivados`].filter(Boolean).join(". ") || undefined);
        if (own.isNegative()) loss = loss.minus(own); else left.set(c.category, own);
    }
    left.set(WAGE, min(wages, left.get(4)!));
    left.set(4, left.get(4)!.minus(left.get(WAGE)!));
    const absorb = (amount: Dec) => { for (const c of ORDER) { const used = min(left.get(c)!, amount); left.set(c, left.get(c)!.minus(used)); amount = amount.minus(used); } };
    absorb(loss);
    const net = sum(summary.categories.map((c) => c.net)).minus(derivativeUsed);
    add(2, "Resultado neto del año", net, undefined, true);
    const foreignNet = of(["FOREIGN"], "amount").minus(of(["FOREIGN"], "expenses"));
    if (data.incomes.some((r) => r.kind === "FOREIGN")) add(2, "Resultado neto del exterior", foreignNet, foreignNet.isNegative() ? "No baja la ganancia argentina" : undefined, true);

    // Módulo 3: deducciones generales. El 5 % se calcula antes de restar las tres que lo usan (art. 85, último párrafo).
    const paid = (k: DeductionKey) => D(data.deductions[k] ?? 0);
    const cap: Partial<Record<DeductionKey, Dec>> = { LIFE_INSURANCE: D(table.insurance), RETIREMENT_INSURANCE: D(table.insurance), MORTGAGE: D(MORTGAGE_CAP), RENT: D(table.exempt), EDUCATION: roundMoney(D(table.exempt).times("0.4")), DOMESTIC: D(table.exempt) };
    let deductions = ZERO;
    const deduct = (k: DeductionKey, limit: Dec | undefined, limitName: string) => {
        if (paid(k).isZero()) return;
        const rate = { RENT: 40, MEDICAL_FEES: 40, RENT_TENTH: 10 }[k as string], base = rate ? roundMoney(paid(k).times(rate).div(100)) : paid(k);
        const amount = limit ? min(base, limit) : base;
        const notes = [rate && `${rate} % de lo pagado`, limit && amount.lessThan(base) && `Limitada al tope ${limitName}`].filter(Boolean).join(". ");
        add(3, DEDUCTION_LABEL[k], amount.negated(), notes || undefined);
        deductions = deductions.plus(amount);
    };
    const keys = Object.keys(DEDUCTION_LABEL) as DeductionKey[];
    const withheld = of(WAGES, "expenses");
    if (!withheld.isZero()) { add(3, "Aportes y descuentos del sueldo o la jubilación", withheld.negated()); deductions = deductions.plus(withheld); }
    for (const k of keys.filter((k) => !FIVE_PERCENT.includes(k))) deduct(k, cap[k], "del año");
    const five = roundMoney(positive(net.minus(deductions)).times("0.05"));
    for (const k of FIVE_PERCENT) deduct(k, five, "del 5 % de la ganancia neta");
    absorb(deductions);
    const result = net.minus(deductions);
    add(3, "Resultado después de deducciones generales", result, undefined, true);

    // Exterior (arts. 128 y 131): primero sus pérdidas; después la pérdida argentina del año y, si sobra ganancia, las anteriores.
    let abroad = positive(foreignNet);
    // Ventas del exterior al 15 % (art. 94, tercer párrafo): primero sus pérdidas (art. 132). Lo argentino las baja después que a las demás rentas del exterior, en el orden del F.2711.
    const abroadSales = of(["FOREIGN_SALES"], "amount").minus(of(["FOREIGN_SALES"], "expenses"));
    const abroadProperty = of(["FOREIGN_PROPERTY"], "amount").minus(of(["FOREIGN_PROPERTY"], "expenses"));
    const flatForeign = { FOREIGN_SALES: positive(abroadSales), FOREIGN_PROPERTY: positive(abroadProperty) };
    const flatForeignLeft = () => flatForeign.FOREIGN_SALES.plus(flatForeign.FOREIGN_PROPERTY);
    /** Resta de las rentas del exterior de la escala y después de las ventas. Devuelve lo restado de cada una. */
    const takeAbroad = (amount: Dec) => {
        const scale = min(amount, abroad), sales = min(amount.minus(scale), flatForeignLeft()), values = min(sales, flatForeign.FOREIGN_SALES);
        abroad = abroad.minus(scale);
        flatForeign.FOREIGN_SALES = flatForeign.FOREIGN_SALES.minus(values);
        flatForeign.FOREIGN_PROPERTY = flatForeign.FOREIGN_PROPERTY.minus(sales.minus(values));
        return { scale, sales };
    };
    // Deducciones generales del exterior (arts. 159 y 160): bajan las rentas del año antes que las pérdidas anteriores; lo que sobra es pérdida del exterior (art. 131).
    const foreignGeneral = sum(Object.values(data.foreignDeductions)), byForeign = takeAbroad(foreignGeneral), foreignExcess = foreignGeneral.minus(byForeign.scale).minus(byForeign.sales);
    for (const k of Object.keys(FOREIGN_DEDUCTION_LABEL) as ForeignDeductionKey[]) if (data.foreignDeductions[k]) add(3, FOREIGN_DEDUCTION_LABEL[k], D(data.foreignDeductions[k]).negated());
    if (!foreignGeneral.isZero()) add(3, "Deducciones generales del exterior", foreignGeneral.negated(), ([["contra dividendos, intereses, alquileres y otras", byForeign.scale], ["contra las ventas del exterior", byForeign.sales], ["queda como pérdida del exterior", foreignExcess]] as const).filter(([, v]) => !v.isZero()).map(([t, v]) => `$ ${formatMoney(v.toFixed(2))} ${t}`).join("; "), true);
    const foreignLossesLeft = applyLosses(data.foreign.losses, "Pérdida del exterior", () => abroad, (d) => { abroad = abroad.minus(d); });
    const foreignSalesLossesLeft = applyLosses(data.foreignSalesLosses, "Pérdida de ventas del exterior", () => flatForeign.FOREIGN_SALES, (d) => { flatForeign.FOREIGN_SALES = flatForeign.FOREIGN_SALES.minus(d); });
    const foreignPropertyLossesLeft = applyLosses(data.foreignPropertyLosses, "Pérdida de inmuebles del exterior", () => flatForeign.FOREIGN_PROPERTY, (d) => { flatForeign.FOREIGN_PROPERTY = flatForeign.FOREIGN_PROPERTY.minus(d); });
    const shortfall = positive(result.negated()), offset = takeAbroad(shortfall), yearLoss = shortfall.minus(offset.scale).minus(offset.sales);
    if (!offset.sales.isZero()) add(3, "Pérdida argentina del año contra las ventas del exterior", offset.sales.negated());
    const lossesLeft = applyLosses(data.losses, "Pérdida", () => sum(left.values()).plus(abroad).plus(flatForeignLeft()), (d) => { const local = min(d, sum(left.values())); absorb(local); takeAbroad(d.minus(local)); });
    const available = sum(left.values());

    // Deducciones personales (art. 30). La especial no supera lo que queda de las rentas que la habilitan (decreto, art. 98).
    // Apartado 1: autónomos y empresa. Apartado 2: sueldos y jubilaciones. Si hay de los dos, decreto, art. 98.
    const eligible = data.special.contributionsPaid ? left.get(4)!.plus(data.special.personalWork ? left.get(3)! : ZERO) : ZERO;
    const cap1 = D(data.special.newProfessional ? table.specialNew : table.special), wagesLeft = left.get(WAGE)!, byWages = wagesLeft.greaterThan(cap1);
    let special = byWages ? min(wagesLeft, D(table.specialWages)) : min(wagesLeft.plus(eligible), cap1);
    const family = data.family.map((r) => {
        const annual = { SPOUSE: table.spouse, CHILD: table.child, DISABLED_CHILD: table.disabledChild }[r.kind];
        return { ...r, amount: roundMoney(D(annual).times(r.months).div(12).times(r.share).div(100)) };
    });
    const twelfth = byWages ? roundMoney(sum([D(table.exempt), special, ...family.map((r) => r.amount)]).div(12)) : ZERO;
    // Jubilados: la deducción específica reemplaza a la ganancia no imponible y a la especial, si conviene y no tiene otros ingresos por encima del límite.
    const otherGross = sum([summary.regimeIncome, ...summary.activities.map((a) => a.amount), ...data.incomes.filter((r) => r.kind !== "PENSION").map((r) => r.amount)]);
    const specific = data.pensioner && !of(["PENSION"], "amount").isZero() && !otherGross.greaterThan(table.exempt) && D(table.pensioner).greaterThan(sum([D(table.exempt), special, twelfth]));
    let personal = D(specific ? table.pensioner : table.exempt);
    if (specific) special = ZERO;
    add(3, specific ? "Deducción específica de jubilados" : "Ganancia no imponible", personal.negated(), specific ? "Ocho veces los haberes mínimos del año. Reemplaza a la ganancia no imponible y a la especial" : undefined);
    for (const { amount, ...r } of family) {
        add(3, RELATIVE_LABEL[r.kind], amount.negated(), [r.months < 12 && `${r.months} ${r.months === 1 ? "mes" : "meses"}`, r.share === 50 && "50 %"].filter(Boolean).join(", ") || undefined);
        personal = personal.plus(amount);
    }
    if (!specific) add(3, "Deducción especial", special.negated(), byWages ? "Por sueldos o jubilaciones" : !data.special.contributionsPaid ? "No se computa sin los aportes de autónomos pagos" : data.special.newProfessional ? "Nuevo profesional o emprendedor" : undefined);
    if (!specific && !twelfth.isZero()) { add(3, "Deducción especial: doceava parte", twelfth.negated()); special = special.plus(twelfth); }
    const personalUsed = min(personal.plus(special), available);
    add(3, "Deducciones personales computables", personalUsed.negated(), personalUsed.lessThan(personal.plus(special)) ? "Hasta agotar la ganancia" : undefined, true);

    // La ganancia no imponible y las cargas de familia que superan a la ganancia argentina bajan la del exterior; la especial, no (art. 128).
    const exceeding = takeAbroad(positive((specific ? personal.minus(table.pensioner).plus(table.exempt) : personal).minus(available)));
    for (const [label, amount] of [["la ganancia", exceeding.scale], ["las ventas", exceeding.sales]] as const) if (!amount.isZero()) add(3, `Deducciones personales contra ${label} del exterior`, amount.negated(), "Lo que supera a la ganancia argentina, sin la deducción especial");

    // Módulo 4: impuesto y saldo.
    const local = available.minus(personalUsed), taxable = local.plus(abroad), { tax: scaled, from, fixed, rate } = scaleTax(taxable, table);
    add(4, "Ganancia neta sujeta a impuesto", taxable, abroad.isZero() ? undefined : `Incluye $ ${formatMoney(abroad.toFixed(2))} del exterior`, true);
    add(4, "Impuesto determinado", scaled, `$ ${formatMoney(D(fixed).toFixed(2))} más el ${rate} % de lo que supera $ ${formatMoney(D(from).toFixed(2))}`, true);
    // Impuesto cedular (arts. 95 a 100): alícuota propia, sin deducciones generales ni personales ni pérdidas de la escala. Las ventas del exterior ya llegan netas del módulo 3.
    const flats = (Object.keys(INCOME_KINDS) as IncomeKind[]).flatMap((kind) => {
        const rate = kindInfo(kind).flat, exempt = kind === "PROPERTY" && year >= 2026;
        return rate && data.incomes.some((r) => r.kind === kind) ? [{ kind, rate, exempt, net: exempt ? ZERO : of([kind], "amount").minus(of([kind], "expenses")) }] : [];
    });
    // Art. 98: las pérdidas del año y las de los cinco anteriores bajan las ganancias de la clase, en proporción si hay varias alícuotas.
    const market = flats.filter((f) => MARKET.includes(f.kind)), gains = market.filter((f) => f.net.isPositive() && !f.net.isZero()), gained = sum(gains.map((f) => f.net)), marketNet = sum(market.map((f) => f.net));
    if (!gained.isZero() && !marketNet.equals(gained)) add(4, "Pérdida del año en otras inversiones", min(gained, gained.minus(marketNet)).negated(), "Baja las demás ganancias por inversiones, en proporción");
    let pool = positive(marketNet);
    const investmentLossesLeft = applyLosses(data.investmentLosses, "Pérdida de inversiones", () => pool, (d) => { pool = pool.minus(d); }, 4);
    let undistributed = pool;
    const flat = flats.map((f) => {
        if (f.kind === "FOREIGN_SALES" || f.kind === "FOREIGN_PROPERTY") return { ...f, net: flatForeign[f.kind] };
        if (!MARKET.includes(f.kind)) return { ...f, net: positive(f.net) };
        if (!gains.includes(f)) return { ...f, net: ZERO };
        const net = f === gains.at(-1) ? undistributed : roundMoney(pool.times(f.net).div(gained));
        undistributed = undistributed.minus(net);
        return { ...f, net };
    });
    const investments = sum(flat.filter((f) => f.kind.startsWith("INVESTMENT")).map((f) => f.net)), relief = min(investments, D(table.exempt));
    let tax = scaled, flatAbroad = ZERO;
    for (const f of flat) {
        const share = f.kind.startsWith("INVESTMENT") && !investments.isZero() ? roundMoney(relief.times(f.net).div(investments)) : ZERO;
        const amount = roundMoney(f.net.minus(share).times(f.rate).div(100));
        add(4, kindInfo(f.kind).label, amount, f.exempt ? "Exenta desde 2026" : `Sobre $ ${formatMoney(f.net.minus(share).toFixed(2))}${share.isZero() ? "" : `, después de la deducción de $ ${formatMoney(share.toFixed(2))}`}`);
        tax = tax.plus(amount);
        if (f.kind === "FOREIGN_SALES" || f.kind === "FOREIGN_PROPERTY") flatAbroad = flatAbroad.plus(amount);
    }
    if (flat.length > 0) add(4, "Impuesto total", tax, undefined, true);
    // Impuesto de afuera: hasta lo que aumenta el argentino por esa ganancia (art. 1). El resto, cinco años, primero lo más viejo (art. 175).
    const foreignCreditsLeft: Record<string, string> = {}, foreignLimit = scaled.minus(scaleTax(local, table).tax).plus(flatAbroad);
    const paidAbroad = [...Array.from({ length: 5 }, (_, i) => year - 5 + i).map((y) => [y, data.foreign.credits[y] ?? "0"] as const), [year, data.credits.FOREIGN_TAX ?? "0"] as const];
    let room = foreignLimit;
    for (const [y, a] of paidAbroad) { const used = min(D(a), room); room = room.minus(used); if (used.lessThan(a)) foreignCreditsLeft[y] = D(a).minus(used).toFixed(2); }
    const abroadUsed = foreignLimit.minus(room), abroadTotal = sum(paidAbroad.map(([, a]) => a));
    if (!abroadTotal.isZero()) add(4, PERSON_CREDIT_LABEL.FOREIGN_TAX, abroadUsed.negated(), abroadUsed.lessThan(abroadTotal) ? `Hasta lo que aumenta el impuesto por la ganancia del exterior: $ ${formatMoney(foreignLimit.toFixed(2))}` : undefined);
    let balance = tax.minus(abroadUsed), bankTaxCarried = ZERO;
    // El impuesto integrado posterior a la exclusión es pago a cuenta (Ley 24.977, art. 21). Va antes que lo que genera saldo a favor.
    const { BANK_TAX, ...others } = CREDIT_LABEL, credits = { BANK_TAX, MONOTRIBUTO: PERSON_CREDIT_LABEL.MONOTRIBUTO, ...others };
    for (const k of Object.keys(credits) as (keyof typeof credits)[]) {
        const credit = D(data.credits[k] ?? 0);
        if (credit.isZero()) continue;
        // Decreto 380/2001, art. 13: el remanente pasa a otros años, no genera saldo a favor.
        const used = k === "BANK_TAX" || k === "MONOTRIBUTO" ? min(credit, balance) : credit;
        if (k === "BANK_TAX") bankTaxCarried = credit.minus(used);
        add(4, credits[k], used.negated(), used.lessThan(credit) ? "Hasta el impuesto determinado" : undefined);
        balance = balance.minus(used);
    }
    add(4, balance.isNegative() ? "Saldo a favor" : "Saldo a pagar", balance.abs(), undefined, true);
    // Lo que el período movió de patrimonio: todas las rentas con su signo, sin pérdidas de otros años ni deducciones personales.
    const flatNet = sum(flats.filter((f) => !f.exempt).map((f) => of([f.kind], "amount").minus(of([f.kind], "expenses"))));
    // Para repartir gastos compartidos con rentas argentinas (decreto, art. 303): parte del exterior en los ingresos brutos cargados.
    const abroadGross = of(["FOREIGN", "FOREIGN_SALES", "FOREIGN_PROPERTY"], "amount"), foreignShare = abroadGross.isZero() ? null : abroadGross.times(100).div(otherGross.plus(of(["PENSION"], "amount")));
    const periodResult = sum([result, derivativeUsed, min(derivatives, ZERO), foreignNet, foreignGeneral.negated(), flatNet]);
    return { steps, result: result.toFixed(2), periodResult: periodResult.toFixed(2), deducted: deductions.minus(withheld).toFixed(2), tax: tax.toFixed(2), balance: balance.toFixed(2), bankTaxCarried: bankTaxCarried.toFixed(2), lossesLeft, lossesNotIndexed: [...lossesNotIndexed], yearLoss: yearLoss.toFixed(2), foreignLoss: positive(foreignNet.negated()).plus(foreignExcess).toFixed(2), foreignShare: foreignShare?.toFixed(2) ?? null, foreignLossesLeft, foreignCreditsLeft, investmentLoss: positive(marketNet.negated()).toFixed(2), investmentLossesLeft, derivativeLoss: positive(derivatives.negated()).toFixed(2), derivativeLossesLeft, foreignSalesLoss: positive(abroadSales.negated()).toFixed(2), foreignSalesLossesLeft, foreignPropertyLoss: positive(abroadProperty.negated()).toFixed(2), foreignPropertyLossesLeft };
}
export type IncomeTax = NonNullable<ReturnType<typeof computeTax>>;
