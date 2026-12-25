/** Venta de bienes de uso muebles: lo que carga el estudio. Sin cálculo: también lo usa la pantalla. */

/** Art. 92 inc. l): costo máximo amortizable por auto. Importe nominal, sin actualizar. */
export const CAR_COST = 20_000;

/** car: auto con tope, que casi no se amortiza. */
export interface Replacement { name: string; acquired: string; cost: string; years: number; car: boolean }
export interface AssetSale {
    /** El del bien de uso si salió de los libros; si no, uno propio. */
    id: string;
    name: string;
    acquired: string;
    /** Costo de origen, sin actualizar. */
    cost: string;
    years: number;
    sold: string;
    price: string;
    /** Sociedades: resultado que ya está en el balance, con signo; vacío, precio menos valor residual contable. Personas: neto ya sumado entre las ventas de la app. */
    booked: string;
    /** Personas: categoría de la actividad a la que está afectado. */
    category: 3 | 4;
    /** Venta anterior cuya ganancia se afectó a este bien: baja su costo. */
    from: string;
    /** Opción de venta y reemplazo (art. 71). replacement null: todavía no lo compró. */
    replace: boolean;
    replacement: Replacement | null;
}

/** Un año después; el 29 de febrero vence el 28. */
export const plusYear = (d: string) => { const y = Number(d.slice(0, 4)) + 1, rest = d.slice(4); return `${y}${rest === "-02-29" ? "-02-28" : rest}`; };
export const dmy = (d: string) => d.split("-").reverse().join("/");
export const mapSales = (sales: readonly AssetSale[], fn: (v: string) => string): AssetSale[] => sales.map((s) => ({ ...s, cost: fn(s.cost), price: fn(s.price), booked: s.booked.trim() && fn(s.booked), replacement: s.replacement && { ...s.replacement, cost: fn(s.replacement.cost) } }));

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAmount = (v: unknown): v is string => typeof v === "string" && /^\d{1,16}(\.\d{1,2})?$/.test(v);
const isDate = (v: unknown): v is string => typeof v === "string" && /^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) && new Date(`${v}T00:00:00.000Z`).toISOString().slice(0, 10) === v;
const isName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 300;
const isLife = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 50;

export function parseSales(raw: unknown): { ok: true; value: AssetSale[] } | { ok: false; error: string } {
    const bad = (error: string) => ({ ok: false as const, error });
    if (!Array.isArray(raw) || raw.length > 200) return bad("Revisá las ventas de bienes de uso.");
    const value: AssetSale[] = [];
    for (const s of raw as unknown[]) {
        if (!isObject(s) || typeof s.id !== "string" || !/^\w{1,40}$/.test(s.id) || value.some((x) => x.id === s.id)) return bad("Revisá las ventas de bienes de uso.");
        if (!isName(s.name) || !isDate(s.acquired) || !isDate(s.sold) || !isLife(s.years)) return bad("Cada venta lleva el nombre del bien, las fechas de compra y de venta, y una vida útil de 1 a 50 años.");
        if (s.sold < s.acquired) return bad(`${s.name.trim()}: la venta no puede ser anterior a la compra.`);
        if (!isAmount(s.cost) || Number(s.cost) === 0 || !isAmount(s.price)) return bad(`${s.name.trim()}: revisá el costo y el precio de venta.`);
        if (typeof s.booked !== "string" || !(s.booked === "" || isAmount(s.booked.replace(/^-/, "")))) return bad(`${s.name.trim()}: revisá el resultado ya registrado.`);
        if ((s.category !== 3 && s.category !== 4) || typeof s.from !== "string" || !/^\w{0,40}$/.test(s.from) || s.from === s.id || typeof s.replace !== "boolean") return bad(`${s.name.trim()}: revisá los datos de la venta.`);
        const r = s.replace ? s.replacement : null;
        if (r !== null) {
            if (!isObject(r) || !isName(r.name) || !isDate(r.acquired) || !isAmount(r.cost) || Number(r.cost) === 0 || !isLife(r.years) || typeof r.car !== "boolean") return bad(`${s.name.trim()}: completá el nombre, la fecha, el costo y la vida útil del bien de reemplazo.`);
            const [first, last] = [s.sold, r.acquired].sort();
            if (last > plusYear(first)) return bad(`${s.name.trim()}: entre la venta y la compra del reemplazo no puede pasar más de un año (art. 71).`);
        }
        value.push({ id: s.id, name: s.name.trim(), acquired: s.acquired, cost: s.cost, years: s.years, sold: s.sold, price: s.price, booked: s.booked, category: s.category, from: s.from, replace: s.replace,
            replacement: r && { name: (r.name as string).trim(), acquired: r.acquired as string, cost: r.cost as string, years: r.years as number, car: r.car as boolean } });
    }
    return { ok: true, value };
}
