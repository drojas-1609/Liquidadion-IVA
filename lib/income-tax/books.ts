import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { accumulatedAfter, fiscalYearsBetween } from "../eecc/fixed-assets";
import { formatMoney } from "../format";
import { CAR_COST } from "./asset-sales-types";
import { looksLikeCar } from "./company-types";
import type { BookChoice, Category, YearData } from "./types";
import { autoCredits, type AutoCreditKey, type CreditBooks } from "./withholdings";

type Dec = Prisma.Decimal;
/** Cuenta de resultados con lo registrado en el año fuera de los libros de compras y ventas. balance: debe menos haber. */
export interface BookAccount { id: string; code: string; name: string; income: boolean; nature: string | null; incomeTax: boolean; balance: Dec }
export interface BookAsset { id: string; name: string; category: string; acquired: string; disposed: string | null; cost: Dec; years: number;
    /** Parte del costo que ya tiene su factura de compra asociada. */
    linked: Dec;
    /** Tope de los autos indicado en el bien; null: se pregunta acá. */
    carCap: boolean | null }
export interface BooksInput {
    accounts: readonly BookAccount[]; assets: readonly BookAsset[];
    /** Impuesto a los débitos y créditos computable a cuenta, según los libros. */
    bankTax: Dec;
    credits: CreditBooks;
    /** Percepciones nacionales de las compras: el comprobante no dice de qué impuesto son. */
    nationalPerceptions: Dec;
    employees: boolean; pendingMovements: number; stock: boolean; monthsWithoutIibb: readonly number[];
    /** Compras de bienes de uso del año que ningún bien tiene asociadas. */
    capitalGoods: Dec;
}
export const WAGES_KEY = "WAGES";
export interface BookItem {
    key: string; source: "BOOKS" | "ASSETS" | "MISSING"; name: string;
    /** Lo que calcula la app y lo que se usa, ya con la corrección del estudio. */
    auto: string; used: string; category: Category | 0 | null; corrected: boolean; car: boolean; note?: string;
}

const AUTONOMOS = /aut[oó]nom[oa]s?\b/i, NOT_DEDUCTIBLE = /multa|punitori|bienes personales|monotributo/i;
const quarter = (date: string) => Number(date.slice(0, 4)) * 4 + Math.floor((Number(date.slice(5, 7)) - 1) / 3);

/** Amortización impositiva del año, actualizada por IPC si se compró desde 2018 (ley, arts. 87, 88 y 93). El año de baja no se amortiza; los edificios van por trimestre. */
export function yearDepreciation(a: BookAsset, year: number, indexes: Readonly<Record<string, string>>) {
    const start = `${year}-01-01`, end = `${year}-12-31`;
    if (a.years <= 0 || a.acquired > end || (a.disposed && a.disposed < start)) return null;
    let own: Dec;
    if (/inmueble|edificio/i.test(a.category)) {
        const from = quarter(a.acquired), last = a.disposed && a.disposed <= end ? quarter(a.disposed) : (year + 1) * 4;
        own = accumulatedAfter(a.cost, a.years * 4, last - from).minus(accumulatedAfter(a.cost, a.years * 4, Math.max(year * 4 - from, 0)));
    } else {
        const n = fiscalYearsBetween(a.acquired, start);
        own = a.disposed && a.disposed <= end ? ZERO : accumulatedAfter(a.cost, a.years, n + 1).minus(accumulatedAfter(a.cost, a.years, n));
    }
    if (a.acquired < "2018-01-01" || own.lessThanOrEqualTo(0)) return { amount: own.isNegative() ? ZERO : own, indexed: true };
    const [x, y] = [indexes[a.acquired.slice(0, 7)], indexes[`${year}-12`]];
    return x && y ? { amount: roundMoney(own.times(y).div(x)), indexed: true } : { amount: own, indexed: false };
}

/**
 * Lo que la declaración toma sola de la contabilidad y de los bienes de uso. Entra como ajuste, igual que si lo hubiera
 * cargado el estudio; lo que el estudio corrige manda, aunque después cambien los libros.
 * defaultExpense: categoría de los gastos sin decisión propia. generalMonths: meses del régimen general (decreto 1/2010, art. 42).
 */
export function applyBooks(data: YearData, input: BooksInput, { year, indexes, defaultExpense, monotributo, generalMonths }: { year: number; indexes: Readonly<Record<string, string>>; defaultExpense: Category | null; monotributo: boolean; generalMonths: number }) {
    const items: BookItem[] = [], missing: string[] = [], pending: Dec[] = [], adjustments = [...data.adjustments];
    const wagesTyped = data.books[WAGES_KEY]?.amount !== undefined, has = (nature: string) => input.accounts.some((a) => a.nature === nature && !a.balance.isZero());
    const take = (item: Pick<BookItem, "key" | "source" | "name" | "note"> & { car?: boolean }, auto: Dec, reason: "UNBILLED" | "AMORTIZATION", initial: 0 | null = null) => {
        const choice: BookChoice = data.books[item.key] ?? {}, category = choice.category ?? initial ?? (monotributo ? 0 : defaultExpense);
        const used = choice.amount === undefined ? auto : D(choice.amount);
        items.push({ car: false, ...item, auto: auto.toFixed(2), used: used.toFixed(2), category, corrected: choice.amount !== undefined });
        if (used.isZero() || category === 0) return;
        if (category === null) { pending.push(used); return; }
        adjustments.push({ side: "EXPENSE", category, reason: used.isNegative() ? "DISCOUNT" : reason, amount: used.abs().toFixed(2), note: item.name });
    };

    let selfEmployed = ZERO, otherIncome = ZERO;
    for (const a of input.accounts) {
        if (a.balance.isZero()) continue;
        if (a.income) { otherIncome = otherIncome.minus(a.balance); continue; }
        // Los aportes de autónomos no son gasto de una categoría: son deducción general (art. 85).
        if (AUTONOMOS.test(a.name)) { selfEmployed = selfEmployed.plus(a.balance); continue; }
        // La amortización sale de los bienes de uso, actualizada; la del balance se usa sólo si no están cargados.
        if (a.nature === "DEPRECIATION" && input.assets.length > 0) continue;
        if (a.nature === "SALARIES" && wagesTyped) continue;
        const no = a.incomeTax || NOT_DEDUCTIBLE.test(a.name);
        take({ key: `A:${a.id}`, source: "BOOKS", name: `${a.code} ${a.name}`, ...(no ? { note: "No se deduce, salvo que lo cambies" } : a.nature === "INTEREST" && /recargo|fiscal/i.test(a.name) ? { note: "Sólo los intereses resarcitorios: los punitorios y las multas no se deducen" } : {}) }, a.balance, a.nature === "DEPRECIATION" ? "AMORTIZATION" : "UNBILLED", no ? 0 : null);
    }
    if (wagesTyped || (input.employees && !has("SALARIES"))) {
        take({ key: WAGES_KEY, source: "MISSING", name: "Sueldos brutos del año", note: "Con aguinaldos y sin las cargas sociales" }, sum(input.accounts.filter((a) => a.nature === "SALARIES").map((a) => a.balance)), "UNBILLED");
        if (!wagesTyped && !monotributo) missing.push("Hay cargas sociales y no hay sueldos en la contabilidad: cargá el total bruto del año.");
    }
    const noIndex: string[] = [];
    for (const asset of input.assets) {
        const r = yearDepreciation(asset, year, indexes), key = `F:${asset.id}`, choice = data.books[key];
        if (!r || r.amount.isZero()) continue;
        if (!r.indexed) noIndex.push(asset.name);
        const car = asset.carCap === null && looksLikeCar(`${asset.category} ${asset.name}`), share = D(generalMonths).div(12), limit = choice?.car ?? (asset.carCap === null ? undefined : asset.carCap ? "CAPPED" : "FULL");
        // Tope de los automóviles: lo que corresponde a uno de $ 20.000 (art. 92 inc. l).
        const cap = roundMoney(D(CAR_COST).div(asset.years)), full = limit === "CAPPED" && r.amount.greaterThan(cap) ? cap : r.amount;
        const undecided = car && !limit && choice?.category !== 0 && choice?.amount === undefined;
        if (undecided && !monotributo) missing.push(`${asset.name}: indicá si lleva el tope de los automóviles. Mientras tanto su amortización no está sumada.`);
        take({ key, source: "ASSETS", name: `Amortización de ${asset.name}`, car, ...(limit === "CAPPED" ? { note: "Con tope. Los gastos de ese auto también tienen uno, de $ 7.200 por año: si lo superan, restalos en «Ajustes»" } : {}) }, undecided ? ZERO : roundMoney(full.times(share)), "AMORTIZATION");
    }

    if (pending.length > 0) missing.unshift(`Elegí la categoría general de los gastos: hay ${pending.length} ${pending.length === 1 ? "concepto" : "conceptos"} de la contabilidad sin sumar, por $ ${formatMoney(sum(pending).toFixed(2))}.`);

    const credits = { ...data.credits }, deductions = { ...data.deductions };
    const free = input.bankTax.minus(input.credits.bankTaxUsed), bankTax = free.isNegative() ? ZERO : free, auto = autoCredits(data.withholdings, monotributo ? null : input.credits);
    if (!credits.BANK_TAX && bankTax.greaterThan(0) && !monotributo) credits.BANK_TAX = bankTax.toFixed(2);
    for (const [k, a] of Object.entries(auto) as [AutoCreditKey, { amount: string }][]) credits[k] ??= a.amount;
    if (!deductions.SELF_EMPLOYED && selfEmployed.greaterThan(0)) deductions.SELF_EMPLOYED = selfEmployed.toFixed(2);

    if (input.nationalPerceptions.greaterThan(0) && credits.PERCEPTION === undefined) missing.push(`En las compras hay $ ${formatMoney(input.nationalPerceptions.toFixed(2))} de percepciones nacionales: importá «Mis Retenciones» para tomar las de Ganancias.`);
    if (!monotributo) {
        if (input.pendingMovements > 0) missing.push(`Hay ${input.pendingMovements} movimientos de banco o tarjeta sin confirmar: sus gastos no están sumados.`);
        if (input.monthsWithoutIibb.length > 0) missing.push(`No hay asiento de Ingresos Brutos en ${input.monthsWithoutIibb.map((m) => String(m).padStart(2, "0")).join(", ")}: si es contribuyente, cerrá esos meses para que se sumen.`);
        const added = sum(input.assets.filter((a) => a.acquired.startsWith(`${year}-`)).map((a) => a.cost.minus(a.linked)));
        if (input.capitalGoods.greaterThan(added)) missing.push("Hay compras de bienes de uso sin dar de alta en «Bienes de uso»: hasta entonces, su amortización no está sumada.");
        if (noIndex.length > 0) missing.push(`Falta un índice para actualizar la amortización de ${noIndex.join(", ")}: va a valor de compra.`);
        if (input.stock) missing.push("La contabilidad tiene un ajuste por existencias: la app no lo suma acá. Cargalo en «Ajustes».");
    }
    if (!otherIncome.isZero()) missing.push(`La contabilidad tiene ingresos que no vienen de facturas ($ ${formatMoney(otherIncome.toFixed(2))}): si corresponde, cargalos en «Otras rentas».`);
    if (data.adjustments.some((a) => a.reason === "AMORTIZATION") && items.some((i) => i.source === "ASSETS" && i.category && Number(i.used) !== 0)) missing.push("Hay amortizaciones cargadas en «Ajustes» y también calculadas por la app: revisá que no estén dos veces.");
    return { full: { ...data, adjustments, credits, deductions }, view: { items, missing, credits: auto, bankTax: bankTax.toFixed(2), selfEmployed: selfEmployed.toFixed(2) } };
}
export type BooksView = ReturnType<typeof applyBooks>["view"];
