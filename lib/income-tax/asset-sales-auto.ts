import { D } from "../decimal";
import { accumulatedAfter, fiscalYearsBetween } from "../eecc/fixed-assets";
import type { AssetSale } from "./asset-sales-types";

/** Bien dado de baja en el período, según «Bienes de uso». invoiced: lo ya sumado entre las ventas de la app. otherYear: hay una factura de venta de otro año. */
export interface SoldAsset { id: string; name: string; rubro: string; acquired: string; cost: string; years: number; sold: string; price: string | null; invoiced: string; otherYear: boolean }

export const isProperty = (rubro: string) => /inmueble|edificio/i.test(rubro);

/**
 * Ventas que entran solas a la declaración. La que carga el estudio con el mismo bien manda. categoryOf: categoría de la
 * actividad del bien; 0, no se computa; null, falta. replaced: hubo una opción de reemplazo antes y este bien puede ser el nuevo.
 */
export function autoSales(assets: readonly SoldAsset[], loaded: readonly AssetSale[], { categoryOf, person, replaced }: { categoryOf: (id: string) => 1 | 2 | 3 | 4 | 0 | null; person: boolean; replaced: boolean }) {
    const sales: AssetSale[] = [], missing: string[] = [];
    for (const a of assets.filter((x) => !loaded.some((s) => s.id === x.id))) {
        const category = categoryOf(a.id), manual = "Cargala en «Venta de bienes de uso»";
        if (category === 0) continue;
        if (a.price === null) missing.push(`${a.name}: está dado de baja sin precio. Si se vendió, cargá el precio en «Bienes de uso».`);
        else if (isProperty(a.rubro) || a.years === 0) missing.push(`${a.name}: la venta de un inmueble necesita la parte del terreno. ${manual}.`);
        else if (replaced) missing.push(`${a.name}: puede haber reemplazado a otro bien. ${manual} e indicá si es así.`);
        else if (category !== 3 && category !== 4) missing.push(`${a.name}: la venta no está sumada. Elegí la categoría general de los gastos o cargala en «Venta de bienes de uso».`);
        else if (person && a.otherYear) missing.push(`${a.name}: la baja y la factura de venta son de años distintos. ${manual}.`);
        else sales.push({ id: a.id, name: a.name.slice(0, 300), acquired: a.acquired, cost: a.cost, years: Math.min(a.years, 50), sold: a.sold, price: a.price, booked: person ? a.invoiced : "", category, from: "", replace: false, replacement: null, property: null });
    }
    return { sales, missing };
}

/** Lo que muestra la pantalla de ventas de cada bien dado de baja. auto: ya está sumado. */
export const disposedAsset = (a: SoldAsset, start: string, auto: boolean) => ({
    id: a.id, name: a.name, property: isProperty(a.rubro), acquired: a.acquired, cost: a.cost, years: a.years, sold: a.sold, price: a.price, invoiced: a.invoiced, auto,
    residual: D(a.cost).minus(accumulatedAfter(D(a.cost), a.years, Math.max(fiscalYearsBetween(a.acquired, start), 0))).toFixed(2),
});
export type DisposedAsset = ReturnType<typeof disposedAsset>;
