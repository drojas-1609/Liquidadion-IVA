import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { EspGroup } from "../eecc/catalog";
import { formatMoney } from "../format";
import { advancesTotal } from "./company-advances";
import { ADVANCE_KIND, addMonths, COMPANY_ADJUSTMENT_LABEL, isBankTax, MOVEMENT, EMPTY_COMPANY, type Car, type CompanyAdjustment, type CompanyData, type Movement } from "./company-types";
import { CREDIT_LABEL, type CreditKey } from "./types";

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
/** Art. 92 inc. l): costo máximo amortizable por auto; RG (AFIP) 94/98: gastos por auto y por año. Importes nominales, sin actualizar. */
const CAR_COST = 20_000, CAR_EXPENSES = 7_200;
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
    /** Impuesto a los débitos y créditos del ejercicio, según el libro histórico: lo que quedó como gasto y lo que fue al activo. */
    bankTax: { expense: string; asset: string };
}
export interface CompanyStep { module: 1 | 4 | 5 | 6; label: string; amount: string; note?: string; total?: true }

export function computeCompany(input: CompanyInput, data: CompanyData) {
    const close = input.endDate.slice(0, 7), simple = input.simple && !data.opted;
    const notes: string[] = [];
    const money = (d: Dec) => `$ ${formatMoney(d.toFixed(2))}`;

    // Ajuste por inflación impositivo: sólo si el índice acumuló más del 100 % en 36 meses (art. 106).
    const at = (m: string) => (input.indexes[m] ? D(input.indexes[m]) : null);
    const closeIndex = at(close), base36 = at(addMonths(close, -36)), prior = at(addMonths(input.startDate.slice(0, 7), -1));
    const accumulated = closeIndex && base36 ? closeIndex.div(base36).minus(1).times(100) : null;
    const applies = accumulated ? accumulated.greaterThan(100) : null;
    const accounts = (input.opening ?? []).map((a) => { const d = defaultExposure(a); return { ...a, review: d.review, exposed: data.exposed[a.id] ?? d.exposed }; });
    const exposed = sum(accounts.filter((a) => a.exposed).map((a) => a.amount)).plus(data.soldAssets);
    let fixed = ZERO, dynamic = ZERO;
    if (applies === null) notes.push(`Falta el índice de ${close} o de ${addMonths(close, -36)}: no se puede saber si corresponde el ajuste por inflación impositivo.`);
    if (applies) {
        if (!input.opening) notes.push("El ejercicio no tiene apertura histórica: falta el ajuste estático, que sale de los saldos del cierre anterior. Si es el primer ejercicio, no corresponde.");
        else if (!prior) notes.push("Falta el índice del cierre anterior: el ajuste estático quedó sin calcular.");
        // Más activo que pasivo expuesto: la inflación da pérdida.
        else fixed = roundMoney(exposed.times(closeIndex!.div(prior).minus(1))).negated();
        for (const m of data.movements) {
            const index = at(m.month);
            if (!index) { notes.push(`Falta el índice de ${m.month}: ese movimiento quedó fuera del ajuste dinámico.`); continue; }
            dynamic = dynamic.plus(roundMoney(D(m.amount).times(closeIndex!.div(index).minus(1))).times(MOVEMENT[m.kind].positive ? 1 : -1));
        }
    }

    const preTax = D(input.adjusted.preTax), accountingInflation = D(input.historic.preTax).minus(preTax);
    const manual = sum(data.adjustments.map((a) => D(a.amount).times(a.sign === "ADD" ? 1 : -1)));
    // Cada auto con su propio tope: lo que le sobra a uno no cubre a otro.
    const over = (spent: string, cap: Dec) => max(D(spent).minus(cap), ZERO);
    const carDepreciation = sum(data.cars.map((c) => over(c.depreciation, roundMoney(D(CAR_COST).div(c.years))))), carExpenses = sum(data.cars.map((c) => over(c.expenses, D(CAR_EXPENSES))));
    const representationCap = roundMoney(D(data.representation.wages).times(REPRESENTATION_PERCENT).div(100)), representation = over(data.representation.amount, representationCap);
    const donations = D(data.donations), fees = simple ? ZERO : D(data.directors.amount);
    const beforeFees = D(input.historic.preTax).plus(manual).plus(carDepreciation).plus(carExpenses).plus(representation).plus(fixed).plus(dynamic).plus(donations).plus(data.directors.booked ? fees : ZERO);

    // Pérdidas anteriores: cinco años; las de ejercicios iniciados desde 2025 se actualizan por IPC (art. 25).
    const losses = simple ? [] : Object.entries(data.losses).sort(([a], [b]) => a.localeCompare(b)).filter(([m]) => m < close && addMonths(m, 60) >= close).map(([month, amount]) => {
        const from = at(month), indexed = month >= "2025-12" && from && closeIndex;
        if (month >= "2025-12" && !indexed) notes.push(`La pérdida de ${month} va sin actualizar: falta un índice.`);
        const coefficient = indexed ? closeIndex.div(from) : D(1);
        return { month, coefficient, indexed: !!indexed, current: roundMoney(D(amount).times(coefficient)) };
    });
    const scale = COMPANY_SCALE[Number(input.startDate.slice(0, 4))];
    const determine = (feesAllowed: Dec) => {
        const net = beforeFees.minus(feesAllowed);
        const donationsAllowed = min(donations, roundMoney(max(net, ZERO).times("0.05")));
        const result = net.minus(donationsAllowed);
        const taxable = max(result.minus(sum(losses.map((l) => l.current))), ZERO);
        const row = scale?.findLast(([from]) => taxable.greaterThan(from)) ?? scale?.[0];
        return { net, donationsAllowed, result, taxable, row, tax: row ? roundMoney(taxable.minus(row[0]).times(row[2]).div(100).plus(row[1])) : ZERO };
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
    if (!accountingInflation.isZero()) add(4, "Se saca el ajuste por inflación contable", accountingInflation, "Diferencia entre el libro ajustado y el histórico");
    for (const a of data.adjustments) add(4, COMPANY_ADJUSTMENT_LABEL[a.kind], D(a.amount).times(a.sign === "ADD" ? 1 : -1), a.note || undefined);
    if (!carDepreciation.isZero()) add(4, "Autos: amortización y alquiler por encima del tope", carDepreciation, `Se deduce lo que corresponde a un auto de ${money(D(CAR_COST))}`);
    if (!carExpenses.isZero()) add(4, "Autos: gastos por encima del tope", carExpenses, `Tope: ${money(D(CAR_EXPENSES))} por auto`);
    if (!representation.isZero()) add(4, "Gastos de representación por encima del tope", representation, `Deducibles: ${money(representationCap)}, el 1,5 % de los sueldos pagados`);
    if (applies) {
        add(4, "Ajuste por inflación impositivo: estático", fixed, `Capital expuesto al inicio: ${money(exposed)}`);
        add(4, "Ajuste por inflación impositivo: dinámico", dynamic);
    }
    if (!fees.isZero()) add(4, "Honorarios de directores o socios administradores", (data.directors.booked ? fees : ZERO).minus(feesAllowed), `Deducibles: ${money(feesAllowed)} de ${money(fees)}. Tope: 25 % de la utilidad contable antes de los honorarios y después del impuesto, o $ 12.500 por persona`);
    if (!donations.isZero()) add(4, "Donaciones", donations.minus(t.donationsAllowed), `Deducibles: ${money(t.donationsAllowed)} de ${money(donations)}. Tope: 5 % de la ganancia neta`);
    add(4, "Resultado impositivo", t.result, undefined, true);

    const lossesLeft: Record<string, string> = {};
    let shares: { cuit: string; name: string; percent: string; amount: string; withdrawals: string; total: string }[] | null = null;
    let balance: Dec | null = null, advanceBase: Dec | null = null, bankTaxCarried = ZERO;
    if (simple) {
        // Art. 54: todo el resultado, ganancia o pérdida, va a los socios. No hay impuesto de la sociedad.
        const percent = sum(input.partners.map((p) => p.percent ?? 0));
        if (input.partners.length === 0 || !percent.equals(100)) notes.push(`Las participaciones de los socios suman ${percent.toString()} %: completalas en los datos de la entidad para repartir el resultado.`);
        else {
            let rest = t.result;
            shares = input.partners.map((p, i) => {
                const amount = i === input.partners.length - 1 ? rest : roundMoney(t.result.times(p.percent!).div(100));
                rest = rest.minus(amount);
                const own = D(data.withdrawals[p.cuit] ?? 0);
                return { cuit: p.cuit, name: p.name, percent: p.percent!, amount: amount.toFixed(2), withdrawals: own.toFixed(2), total: amount.plus(own).toFixed(2) };
            });
        }
    } else {
        let available = max(t.result, ZERO);
        for (const l of losses) {
            const used = min(l.current, available);
            add(5, `Pérdida del cierre ${l.month.slice(5)}/${l.month.slice(0, 4)}`, used.negated(), [l.indexed && `Actualizada por IPC: ${money(l.current)}`, used.lessThan(l.current) && "Hasta agotar la ganancia"].filter(Boolean).join(". ") || undefined);
            available = available.minus(used);
            if (used.lessThan(l.current)) lossesLeft[l.month] = roundMoney(l.current.minus(used).div(l.coefficient)).toFixed(2);
        }
        add(5, "Ganancia neta sujeta a impuesto", t.taxable, undefined, true);
        if (t.row) {
            add(5, "Impuesto determinado", t.tax, `$ ${formatMoney(D(t.row[1]).toFixed(2))} más el ${t.row[2]} % de lo que supera $ ${formatMoney(D(t.row[0]).toFixed(2))}`, true);
            balance = t.tax;
            // De la base de los anticipos se restan retenciones y percepciones; no el impuesto a los débitos ni el saldo a favor (RG 5211, art. 3).
            advanceBase = max(t.tax.minus(data.credits.WITHHOLDING ?? 0).minus(data.credits.PERCEPTION ?? 0), ZERO);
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
        if (t.result.isNegative()) notes.push(`El ejercicio da pérdida impositiva de ${money(t.result.abs())}. Cargala en los próximos como pérdida del cierre ${close.slice(5)}/${close.slice(0, 4)}: vale cinco años.`);
        const left = Object.entries(lossesLeft).filter(([m]) => addMonths(m, 60) > close);
        if (left.length > 0) notes.push(`Quedan pérdidas para el próximo ejercicio, en pesos de su cierre: ${left.map(([m, a]) => `${m.slice(5)}/${m.slice(0, 4)}, $ ${formatMoney(a)}`).join("; ")}.`);
        if (!bankTaxCarried.isZero()) notes.push(`Quedan ${money(bankTaxCarried)} del impuesto a los débitos y créditos para usar en otros ejercicios.`);
        if (feesAllowed.lessThan(fees)) notes.push("Hay honorarios por encima del tope. Esa parte puede ser no computable para quien los cobró (decreto, art. 223).");
    }
    // Lo tomado como pago a cuenta no se deduce (decreto 380/2001, art. 13; ley 27.264, art. 6): lo que el crédito supera al activo salió del gasto.
    const bankTaxTwice = simple ? ZERO : max(min(D(data.credits.BANK_TAX ?? 0).plus(advancesTotal(data, "BANK_TAX")).minus(input.bankTax.asset), D(input.bankTax.expense)), ZERO);
    return { simple, steps, notes, shares, bankTaxTwice: bankTaxTwice.toFixed(2), result: t.result.toFixed(2), tax: simple || !t.row ? null : t.tax.toFixed(2), balance: balance?.toFixed(2) ?? null, advanceBase: advanceBase?.toFixed(2) ?? null, lossesLeft,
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
    const { opted, adjustments, directors, donations, exposed, soldAssets, movements, losses, credits, withdrawals, advances = EMPTY_COMPANY.advances, cars = EMPTY_COMPANY.cars, representation = EMPTY_COMPANY.representation } = body;
    if (typeof opted !== "boolean" || !Array.isArray(adjustments) || !isObject(directors) || !isObject(exposed) || !Array.isArray(movements) || !isObject(losses) || !isObject(credits) || !isObject(withdrawals)) return bad("Datos inválidos.");
    if (adjustments.length > 200 || movements.length > 1000 || Object.keys(exposed).length > 5000 || Object.keys(losses).length > 20 || Object.keys(withdrawals).length > 200) return bad("Hay demasiados datos.");
    if (!adjustments.every((a) => isObject(a) && typeof a.kind === "string" && Object.hasOwn(COMPANY_ADJUSTMENT_LABEL, a.kind) && (a.sign === "ADD" || a.sign === "SUBTRACT") && isPositive(a.amount) && isNote(a.note))) return bad("Cada ajuste lleva un importe mayor que cero: elegí si suma o resta.");
    if (!movements.every((m) => isObject(m) && typeof m.kind === "string" && Object.hasOwn(MOVEMENT, m.kind) && typeof m.month === "string" && MONTH.test(m.month) && isPositive(m.amount) && isNote(m.note))) return bad("Cada movimiento lleva su mes y un importe mayor que cero.");
    if (!isAmount(directors.amount) || !Number.isInteger(directors.people) || Number(directors.people) < 0 || Number(directors.people) > 100 || typeof directors.booked !== "boolean") return bad("Revisá los honorarios de directores.");
    if (!isAmount(donations) || !isAmount(soldAssets)) return bad("Revisá las donaciones y el valor de los bienes vendidos.");
    if (!Object.entries(exposed).every(([k, v]) => /^\w{1,40}$/.test(k) && typeof v === "boolean")) return bad("Revisá las cuentas del ajuste estático.");
    if (!Object.entries(losses).every(([m, a]) => MONTH.test(m) && isPositive(a))) return bad("Cada pérdida anterior lleva su mes de cierre y un importe mayor que cero.");
    if (!Object.entries(credits).every(([k, a]) => Object.hasOwn(CREDIT_LABEL, k) && isPositive(a))) return bad("Cada pago a cuenta lleva un importe mayor que cero.");
    if (!Object.entries(withdrawals).every(([k, a]) => /^\d{2}-\d{8}-\d$/.test(k) && isPositive(a))) return bad("Revisá los retiros de los socios.");
    if (!Array.isArray(cars) || cars.length > 500 || !cars.every((c) => isObject(c) && typeof c.assetId === "string" && /^\w{0,40}$/.test(c.assetId) && isNote(c.name) && isAmount(c.depreciation) && isAmount(c.expenses) && Number.isInteger(c.years) && Number(c.years) >= 1 && Number(c.years) <= 50)) return bad("Revisá los autos: cada uno lleva sus importes y una vida útil de 1 a 50 años.");
    if (!isObject(representation) || !isAmount(representation.amount) || !isAmount(representation.wages)) return bad("Revisá los gastos de representación.");
    const paid = isObject(advances) && isObject(advances.paid) ? advances.paid : null;
    if (!isObject(advances) || !paid || !(advances.base === "" || isAmount(advances.base)) || !Object.entries(paid).every(([n, p]) => /^[1-9]$/.test(n) && isObject(p) && Object.entries(p).every(([k, a]) => Object.hasOwn(ADVANCE_KIND, k) && isPositive(a)))) return bad("Revisá la base y los importes de los anticipos.");
    return { ok: true, value: {
        cars: (cars as Car[]).map(({ assetId, name, depreciation, years, expenses }) => ({ assetId, name: name.trim(), depreciation, years, expenses })),
        representation: { amount: representation.amount, wages: representation.wages },
        advances: { base: advances.base as string, paid: Object.fromEntries(Object.entries(paid).map(([n, p]) => [n, { ...(p as object) }])) },
        opted, donations, soldAssets, exposed: { ...exposed } as CompanyData["exposed"], losses: { ...losses } as CompanyData["losses"], credits: { ...credits } as CompanyData["credits"], withdrawals: { ...withdrawals } as CompanyData["withdrawals"],
        directors: { amount: directors.amount, people: Number(directors.people), booked: directors.booked },
        adjustments: (adjustments as CompanyAdjustment[]).map(({ kind, sign, amount, note }) => ({ kind, sign, amount, note: note.trim() })),
        movements: (movements as Movement[]).map(({ kind, month, amount, note }) => ({ kind, month, amount, note: note.trim() })),
    } };
}
