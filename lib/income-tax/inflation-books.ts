import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import type { EspGroup } from "../eecc/catalog";
import { formatMoney } from "../format";
import type { BookAsset } from "./books";
import { defaultExposure } from "./company";
import { MOVEMENT, type Movement } from "./company-types";
import type { AutoRow, Category, OpeningKey, YearData } from "./types";

type Dec = Prisma.Decimal;
/** amount: debe menos haber al cierre anterior. */
export interface ClosingAccount { code: string; name: string; group: EspGroup | null; amount: Dec }
/** Movimiento con el titular según los libros. review: puede ser el cierre del ejercicio; no se computa solo. */
export interface OwnerMovement extends Movement { key: string; review: boolean }
export interface InflationBooks {
    /** null: no hay asiento de apertura, así que los saldos de los libros están incompletos. */
    closing: ClosingAccount[] | null;
    /** Las compras del año anterior están en existencias sin el asiento que las ajusta al cierre. */
    stockPending: boolean;
    /** Movimientos de banco o tarjeta del año anterior sin confirmar. */
    pendingPrior: number;
    movements: readonly OwnerMovement[];
}

/** Cuenta del titular dentro del patrimonio o del pasivo: no es una deuda con terceros. */
export const isOwnerAccount = (name: string) => /particular(es)?\b|retiros?\b.*(titular|due[ñn]o|socio)|^retiros?$/i.test(name.trim());

const KEY: Partial<Record<EspGroup, OpeningKey>> = {
    CASH_BANKS: "CASH", TRADE_RECEIVABLES: "RECEIVABLES", OTHER_RECEIVABLES: "RECEIVABLES", TAX_CREDITS: "RECEIVABLES", INVENTORIES: "INVENTORY", INVESTMENTS: "OTHER_ASSETS",
    TRADE_PAYABLES: "TRADE", LOANS: "BANK", TAX_PAYABLES: "TAX_SOCIAL", PAYROLL_PAYABLES: "TAX_SOCIAL", OTHER_PAYABLES: "OTHER_LIABILITIES",
};
const LIABILITIES: readonly OpeningKey[] = ["TRADE", "BANK", "TAX_SOCIAL", "OTHER_LIABILITIES"];

/** Reparte los saldos en los renglones del ajuste estático. Un saldo al revés pasa al otro lado: un banco en descubierto es deuda. */
export function openingFromBooks(accounts: readonly ClosingAccount[], stockPending = false) {
    const totals = new Map<OpeningKey, Dec>(), unclassified: string[] = [], excluded: string[] = [];
    const add = (key: OpeningKey, v: Dec) => { if (!v.isZero()) totals.set(key, (totals.get(key) ?? ZERO).plus(v)); };
    let vat = ZERO;
    for (const a of accounts) {
        if (a.amount.isZero() || isOwnerAccount(a.name) || a.group === "RESULT" || a.group?.startsWith("EQ_")) continue;
        if (!a.group) { unclassified.push(`${a.code} ${a.name}`); continue; }
        // El débito y el crédito fiscal se compensan entre sí; lo ya determinado a pagar es deuda.
        if (/\biva\b/i.test(a.name) && !/a pagar/i.test(a.name)) { vat = vat.plus(a.amount); continue; }
        const key = KEY[a.group];
        if (!key || !defaultExposure({ group: a.group, name: a.name, related: false }).exposed) { if (a.group === "PROVISIONS" || a.group === "INVESTMENTS") excluded.push(`${a.code} ${a.name}`); continue; }
        if (key === "INVENTORY" && stockPending) continue;
        const debt = LIABILITIES.includes(key), v = debt ? a.amount.negated() : a.amount;
        if (v.isPositive()) add(key, v);
        else add(debt ? "RECEIVABLES" : key === "CASH" ? "BANK" : "OTHER_LIABILITIES", v.abs());
    }
    add(vat.isNegative() ? "TAX_SOCIAL" : "VAT", vat.abs());
    return { amounts: Object.fromEntries([...totals].map(([k, v]) => [k, v.toFixed(2)])) as Partial<Record<OpeningKey, string>>, unclassified, excluded };
}

/**
 * Lo que el ajuste por inflación de la empresa unipersonal toma solo de los libros y de los bienes de uso. Lo que carga
 * el estudio manda. defaultExpense: categoría de un bien sin decisión propia; sólo entran los de la empresa (tercera).
 */
export function applyInflationBooks(data: YearData, books: InflationBooks, assets: readonly BookAsset[], year: number, defaultExpense: Category | null) {
    const typed = data.inflation, items: AutoRow[] = [], missing: string[] = [], movements = [...typed.movements], loaded = [...typed.movements];
    const opening = books.closing ? openingFromBooks(books.closing, books.stockPending) : null, total = !D(typed.drawings).isZero();
    const take = (key: string, m: Movement, name: string, note: string, off: boolean) => {
        const i = loaded.findIndex((x) => x.month === m.month && D(x.amount).equals(m.amount) && MOVEMENT[x.kind].positive === MOVEMENT[m.kind].positive);
        if (i >= 0) { loaded.splice(i, 1); return; }
        const own = typed.auto[key], used = own === undefined ? (off ? ZERO : D(m.amount)) : D(own);
        items.push({ key, name: `${m.month.slice(5)}/${m.month.slice(0, 4)} · ${name}`, ...(note && { note }), adds: MOVEMENT[m.kind].positive, auto: m.amount, used: used.toFixed(2), corrected: own !== undefined });
        if (!used.isZero()) movements.push({ kind: m.kind, month: m.month, amount: used.toFixed(2), note: m.note });
    };
    for (const m of books.movements) {
        // El total del año manda: sumar además cada retiro lo contaría dos veces.
        if (m.kind === "WITHDRAWAL" && total) continue;
        take(m.key, m, m.kind === "WITHDRAWAL" ? "Retiro del titular" : "Aporte del titular", [m.note, m.review && "También mueve resultados: si es un movimiento con el titular, escribí el importe"].filter(Boolean).join(". "), m.review);
    }
    for (const a of assets) {
        if (!a.acquired.startsWith(`${year}-`) || (a.disposed && a.disposed <= `${year}-12-31`) || (data.books[`F:${a.id}`]?.category ?? defaultExpense) !== 3) continue;
        take(`F:${a.id}`, { kind: "PURCHASE", month: a.acquired.slice(0, 7), amount: a.cost.toFixed(2), note: a.name }, `Compra de ${a.name}`, "", false);
    }
    items.sort((a, b) => a.name.slice(0, 2).localeCompare(b.name.slice(0, 2)));

    const last = `31/12/${year - 1}`;
    if (!opening) { if (Object.keys(typed.opening).length === 0) missing.push(`Ajuste por inflación: faltan los saldos de la empresa al ${last}. Cargá la apertura en «Ejercicios contables» y se completan solos, o escribilos en «Ajuste por inflación de la empresa». Si empezó en ${year}, no hacen falta.`); }
    else {
        if (opening.unclassified.length > 0) missing.push(`Ajuste por inflación: no se sabe a qué rubro van ${opening.unclassified.join(", ")}. Sus saldos al ${last} no están sumados: elegí el rubro en «Plan de cuentas».`);
        if (opening.excluded.length > 0) missing.push(`Ajuste por inflación: quedaron afuera ${opening.excluded.join(", ")}. Si corresponde computar alguna, sumala a mano.`);
        if (books.stockPending && !typed.opening.INVENTORY) missing.push(`Ajuste por inflación: falta la mercadería al ${last}. Los libros tienen las compras y no el ajuste de existencias: cargá el importe.`);
        if (books.pendingPrior > 0) missing.push(`Ajuste por inflación: hay ${books.pendingPrior} movimientos de banco o tarjeta de ${year - 1} sin confirmar, así que los saldos al ${last} pueden cambiar.`);
    }
    const skipped = total ? sum(books.movements.filter((m) => m.kind === "WITHDRAWAL" && !m.review).map((m) => m.amount)) : ZERO;
    if (skipped.greaterThan(0)) missing.push(`Ajuste por inflación: se usa el total de retiros que cargaste. La contabilidad tiene $ ${formatMoney(skipped.toFixed(2))}: borrá el tuyo para tomar los de los libros.`);
    return { inflation: { ...typed, opening: { ...opening?.amounts, ...typed.opening }, movements }, view: { opening: opening?.amounts ?? {}, items, missing } };
}
