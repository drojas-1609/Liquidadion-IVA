import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { formatMoney } from "../format";
import { advancesTotal } from "./company-advances";
import { isBankTax, MOVEMENT, type CompanyAdjustment, type CompanyData, type Movement } from "./company-types";
import { CAP_NOTE } from "./monotributo-cap-types";
import { autoCredits, type AutoCreditKey, type CreditBooks } from "./withholdings";

type Dec = Prisma.Decimal;
/** review: el asiento también toca cuentas de resultados y puede ser el cierre del ejercicio; no se computa solo. */
export interface BookMovement extends Movement { key: string; review: boolean }
export interface CompanyAsset { id: string; name: string; car: boolean; years: number; depreciation: string; /** Lo que la actualización por IPC suma a la amortización del balance. */ update: string; noIndex: boolean }
export interface CompanyBooks {
    movements: readonly BookMovement[]; assets: readonly CompanyAsset[];
    /** Compras a monotributistas por encima del tope. */
    capExcess: string;
    bankTax: { expense: string; asset: string };
    credits: CreditBooks;
    representation: string; wages: string;
    simple: boolean;
    /** Hay bienes de uso y el ejercicio no tiene registrado el asiento de amortizaciones. */
    withoutDepreciation: boolean;
}
export interface CompanyAutoItem { key: string; movement: boolean; name: string; note?: string; adds: boolean; /** Lo que calcula la app y lo que se usa. */ auto: string; used: string; corrected: boolean }

/**
 * Lo que el papel de una sociedad toma solo de los libros, de los bienes de uso y de las compras. Entra como ajuste o
 * movimiento, igual que si lo hubiera cargado el estudio. La corrección manda, y lo ya cargado a mano no se repite.
 */
export function applyCompanyAuto(data: CompanyData, books: CompanyBooks) {
    const items: CompanyAutoItem[] = [], missing: string[] = [], adjustments = [...data.adjustments], movements = [...data.movements];
    const take = (item: Pick<CompanyAutoItem, "key" | "name" | "note" | "adds"> & { movement?: boolean }, auto: Dec, pending = false) => {
        const typed = data.auto[item.key], used = typed === undefined ? (pending ? ZERO : auto) : D(typed);
        if (typed !== undefined || !auto.isZero()) items.push({ movement: false, ...item, auto: auto.toFixed(2), used: used.toFixed(2), corrected: typed !== undefined });
        return used;
    };
    const adjust = (kind: CompanyAdjustment["kind"], key: string, name: string, note: string, adds: boolean, auto: Dec) => {
        const used = take({ key, name, note, adds }, auto);
        if (!used.isZero()) adjustments.push({ kind, sign: adds ? "ADD" : "SUBTRACT", amount: used.toFixed(2), note: name });
    };
    const manual = (match: (a: CompanyAdjustment) => boolean) => sum(data.adjustments.filter((a) => a.sign === "ADD" && match(a)).map((a) => a.amount));
    const left = (d: Dec) => (d.isNegative() ? ZERO : d);

    // Los autos van con su tope (art. 92 inc. l): la actualización por IPC no los alcanza.
    const capped = new Set(data.cars.map((c) => c.assetId)), waiting = books.assets.filter((a) => a.car && !capped.has(a.id) && !data.uncapped.includes(a.id));
    const updated = books.assets.filter((a) => !capped.has(a.id) && !waiting.includes(a)), update = sum(updated.map((a) => a.update));
    if (!data.adjustments.some((a) => a.kind === "DEPRECIATION")) adjust("DEPRECIATION", "DEPRECIATION", "Amortización actualizada por IPC", "Diferencia con la del balance, en bienes comprados desde 2018", update.isNegative(), update.abs());
    adjust("NOT_DEDUCTIBLE", "CAP", CAP_NOTE, "Según las compras cargadas. Si una parte quedó en existencias o es de otro ejercicio, corregila", true, left(D(books.capExcess).minus(manual((a) => a.note.startsWith(CAP_NOTE)))));

    // Lo que los libros llevaron al activo es lo computable; lo usado en los anticipos no se repite.
    const byHand = !advancesTotal(data).isZero(), inAdvances = books.simple ? ZERO : byHand ? advancesTotal(data, "BANK_TAX") : D(books.credits.bankTaxUsed), bankTax = left(D(books.bankTax.asset).minus(inAdvances)), credits = { ...data.credits };
    if (credits.BANK_TAX === undefined && !bankTax.isZero()) credits.BANK_TAX = bankTax.toFixed(2);
    // La sociedad simple no tiene anticipos. Los cargados uno por uno mandan sobre los de los libros.
    const auto = autoCredits(data.withholdings, books.credits);
    if (books.simple || byHand) delete auto.ADVANCE;
    for (const [k, a] of Object.entries(auto) as [AutoCreditKey, { amount: string }][]) credits[k] ??= a.amount;
    // Lo tomado como pago a cuenta no se deduce (decreto 380/2001, anexo, art. 13): lo que supera al activo salió del gasto.
    const twice = left(D(credits.BANK_TAX ?? 0).plus(inAdvances).minus(books.bankTax.asset)), expense = left(D(books.bankTax.expense));
    adjust("NOT_DEDUCTIBLE", "BANK_TAX", "Impuesto a los débitos y créditos tomado como pago a cuenta", "Sigue como gasto en el balance. Si una parte viene de otro ejercicio, corregila", true, left((twice.lessThan(expense) ? twice : expense).minus(manual((a) => isBankTax(a.note)))));

    const loaded = [...data.movements];
    for (const m of books.movements) {
        const i = loaded.findIndex((x) => x.month === m.month && D(x.amount).equals(m.amount) && MOVEMENT[x.kind].positive === MOVEMENT[m.kind].positive);
        if (i >= 0) { loaded.splice(i, 1); continue; }
        const used = take({ key: m.key, movement: true, name: `${m.month.slice(5)}/${m.month.slice(0, 4)} · ${MOVEMENT[m.kind].label}`, note: [m.note.trim(), m.review && "También mueve resultados: si es un movimiento con los socios, escribí el importe"].filter(Boolean).join(". "), adds: MOVEMENT[m.kind].positive }, D(m.amount), m.review);
        if (!used.isZero()) movements.push({ kind: m.kind, month: m.month, amount: used.toFixed(2), note: m.note.trim() });
    }

    for (const a of waiting) missing.push(`${a.name}: indicá en «Autos» si lleva el tope. Mientras tanto se deduce la amortización del balance, sin actualizar.`);
    if (books.withoutDepreciation) missing.push("Hay bienes de uso y falta registrar el asiento de amortizaciones del ejercicio: la actualización por IPC no está sumada.");
    if (Number(books.credits.national) > 0 && credits.PERCEPTION === undefined) missing.push(`En los libros hay $ ${formatMoney(books.credits.national)} de percepciones nacionales: importá «Mis Retenciones» para tomar las de Ganancias.`);
    const noIndex = updated.filter((a) => a.noIndex);
    if (noIndex.length > 0) missing.push(`Falta un índice para actualizar la amortización de ${noIndex.map((a) => a.name).join(", ")}: va la del balance.`);
    const representation = { amount: data.representation.amount || books.representation, wages: data.representation.wages || books.wages };
    if (D(representation.amount).greaterThan(0) && D(representation.wages).isZero()) missing.push("Hay gastos de representación y no hay sueldos: el tope es el 1,5 % de los sueldos, así que no se deduce nada. Cargá los sueldos pagados.");
    return { full: { ...data, adjustments, movements, credits, representation: { amount: left(D(representation.amount)).toFixed(2), wages: left(D(representation.wages)).toFixed(2) } }, view: { items, missing, waiting: waiting.map((a) => a.id), credits: auto, bankTax: bankTax.toFixed(2) } };
}
export type CompanyAuto = ReturnType<typeof applyCompanyAuto>["view"];
