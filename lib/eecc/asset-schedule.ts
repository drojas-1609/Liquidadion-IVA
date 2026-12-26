import type { Prisma } from "@prisma/client";
import { D, roundMoney, ZERO } from "../decimal";
import { CAR_COST } from "../income-tax/asset-sales-types";
import { yearDepreciation } from "../income-tax/books";
import { accumulatedAfter, computeFixedAssets, fiscalYearsBetween, type FaAsset } from "./fixed-assets";

type Dec = Prisma.Decimal;
/** adjusted: en moneda de cierre. tax: lo que se deduce en Ganancias. null: falta un índice. */
export interface ScheduleRow { close: string; depreciation: string; accumulated: string; residual: string; adjusted: { depreciation: string; residual: string } | null; tax: string | null }

/** Primer día del ejercicio que contiene la fecha, con ejercicios que cierran a fin de closeMonth. */
export function yearStart(date: string, closeMonth: number) {
    const [y, m] = date.split("-").map(Number), first = closeMonth % 12 + 1;
    return `${m >= first ? y : y - 1}-${String(first).padStart(2, "0")}-01`;
}
const yearEnd = (start: string) => new Date(Date.UTC(Number(start.slice(0, 4)) + 1, Number(start.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);

/**
 * Amortización de un bien, ejercicio por ejercicio, desde el alta hasta hoy o hasta su baja. person: Ganancias por año
 * calendario (yearDepreciation); una sociedad deduce la del balance, actualizada si el bien es de 2018 en adelante.
 */
export function assetSchedule(asset: FaAsset & { carCap: boolean | null }, { closeMonth, today, person, indices }: { closeMonth: number; today: string; person: boolean; indices: ReadonlyMap<string, Dec> }): ScheduleRow[] {
    if (asset.usefulLifeYears === 0 || asset.acquisitionDate > today) return [];
    const last = [today, ...(asset.disposalDate ? [asset.disposalDate] : [])].sort()[0], monthly = Object.fromEntries([...indices].map(([m, v]) => [m, v.toString()]));
    const cap = roundMoney(D(CAR_COST).div(asset.usefulLifeYears)), capped = (d: Dec) => (asset.carCap && d.greaterThan(cap) ? cap : d);
    const rows: ScheduleRow[] = [];
    for (let start = yearStart(asset.acquisitionDate, person ? 12 : closeMonth), n = 0; start <= last && n < asset.usefulLifeYears + 1; start = `${Number(start.slice(0, 4)) + 1}${start.slice(4)}`, n++) {
        const close = yearEnd(start), d = computeFixedAssets({ fiscalYear: { startDate: start, endDate: close }, assets: [asset], accounts: [], indices, ledgerBalances: new Map() }).details[0];
        let tax: Dec | null;
        if (person) { const r = yearDepreciation({ id: asset.id, name: asset.description, category: asset.category, acquired: asset.acquisitionDate, disposed: asset.disposalDate, cost: asset.cost, years: asset.usefulLifeYears, linked: ZERO, carCap: asset.carCap }, Number(close.slice(0, 4)), monthly); tax = !r ? ZERO : r.indexed ? capped(r.amount) : null; }
        else tax = asset.carCap || asset.acquisitionDate < "2018-01-01" ? capped(d.historic.depreciation) : d.restated?.depreciation ?? null;
        if (n === asset.usefulLifeYears && d.historic.depreciation.isZero() && (tax === null || tax.isZero()) && !asset.disposalDate) break;
        rows.push({ close, depreciation: d.historic.depreciation.toFixed(2), accumulated: d.historic.accumEnd.toFixed(2), residual: d.historic.netEnd.toFixed(2), adjusted: d.restated && { depreciation: d.restated.depreciation.toFixed(2), residual: d.restated.netEnd.toFixed(2) }, tax: tax && tax.toFixed(2) });
    }
    return rows;
}

/** Resultado contable de la venta: precio menos valor residual al inicio del ejercicio de la baja. */
export function saleResult(asset: Pick<FaAsset, "acquisitionDate" | "cost" | "usefulLifeYears" | "disposalDate">, price: Dec, closeMonth: number) {
    const start = yearStart(asset.disposalDate!, closeMonth);
    return price.minus(asset.cost).plus(accumulatedAfter(asset.cost, asset.usefulLifeYears, Math.max(fiscalYearsBetween(asset.acquisitionDate, start), 0)));
}
