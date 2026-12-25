/** Venta de bienes de uso: lo que carga el estudio. Sin cálculo: también lo usa la pantalla. */

/** Art. 92 inc. l): costo máximo amortizable por auto. Importe nominal, sin actualizar. */
export const CAR_COST = 20_000;

/** Inversión en una obra o mejora: fecha e importe sin actualizar. */
export interface Work { date: string; cost: string }
/** Inmueble vendido. land: parte del costo que es terreno, sin amortización. used: desde cuándo estuvo afectado. works: construcciones y mejoras, aparte del costo. */
export interface Property { land: string; used: string; works: Work[] }
/** Inmueble de reemplazo. building: obra, con finished vacío si no terminó; acquired y cost son del terreno o inmueble comprado, si lo hubo. */
export interface NewProperty { land: string; building: { started: string; finished: string; works: Work[] } | null }
/** car: auto con tope, que casi no se amortiza. */
export interface Replacement { name: string; acquired: string; cost: string; years: number; car: boolean; property: NewProperty | null }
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
    /** Sólo inmuebles (arts. 63 y 87). */
    property: Property | null;
}

/** Años después; el 29 de febrero vence el 28 si ese año no lo tiene. */
export const plusYear = (d: string, years = 1) => { const y = Number(d.slice(0, 4)) + years, rest = d.slice(4); return `${y}${rest === "-02-29" && y % 4 !== 0 ? "-02-28" : rest}`; };
export const dmy = (d: string) => d.split("-").reverse().join("/");
export const mapSales = (sales: readonly AssetSale[], fn: (v: string) => string): AssetSale[] => sales.map((s) => {
    const works = (list: Work[]) => list.map((w) => ({ ...w, cost: fn(w.cost) })), r = s.replacement;
    return { ...s, cost: fn(s.cost), price: fn(s.price), booked: s.booked.trim() && fn(s.booked), property: s.property && { ...s.property, land: fn(s.property.land), works: works(s.property.works) },
        replacement: r && { ...r, cost: fn(r.cost), property: r.property && { land: fn(r.property.land), building: r.property.building && { ...r.property.building, works: works(r.property.building.works) } } } };
});

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAmount = (v: unknown): v is string => typeof v === "string" && /^\d{1,16}(\.\d{1,2})?$/.test(v);
export const isDate = (v: unknown): v is string => typeof v === "string" && /^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) && new Date(`${v}T00:00:00.000Z`).toISOString().slice(0, 10) === v;
const isName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 300;
const isLife = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 50;

/** Obras con fecha válida e importe mayor que cero, dentro de [from, to]. */
const parseWorks = (raw: unknown, from: string, to: string): Work[] | null => {
    if (!Array.isArray(raw) || raw.length > 100) return null;
    const works = raw.map((w) => (isObject(w) && isDate(w.date) && isAmount(w.cost) && Number(w.cost) > 0 && w.date >= from && w.date <= to ? { date: w.date, cost: w.cost } : null));
    return works.every((w) => w !== null) ? works : null;
};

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
        let property: Property | null = null;
        if (s.property) {
            const p = s.property, works = isObject(p) ? parseWorks(p.works, s.acquired, s.sold) : null;
            if (!isObject(p) || !works || !isAmount(p.land) || Number(p.land) > Number(s.cost) || !isDate(p.used) || p.used < s.acquired || p.used > s.sold) return bad(`${s.name.trim()}: revisá el terreno (no puede superar el costo), la fecha en que empezó a usarse y las obras, entre la compra y la venta.`);
            if (s.category !== 3) return bad(`${s.name.trim()}: los inmuebles de una profesión no van acá; pagan el impuesto del 15 % o están exentos (art. 99).`);
            if (s.replace && plusYear(p.used, 2) > s.sold) return bad(`${s.name.trim()}: para optar por el reemplazo, el inmueble tiene que haber estado afectado dos años antes de venderlo (art. 71).`);
            property = { land: p.land, used: p.used, works };
        }
        let r = s.replace ? s.replacement : null, newProperty: NewProperty | null = null;
        if (property && r !== null) {
            const p = isObject(r) ? r.property : null, b = isObject(p) ? p.building : null;
            if (!isObject(r) || !isObject(p) || !isAmount(r.cost) || !isAmount(p.land) || Number(p.land) > Number(r.cost)) return bad(`${s.name.trim()}: revisá el costo del inmueble nuevo y la parte que es terreno.`);
            if (b !== null) {
                if (!isObject(b) || !isDate(b.started) || !(b.finished === "" || (isDate(b.finished) && b.finished >= b.started))) return bad(`${s.name.trim()}: revisá las fechas de inicio y de fin de la obra.`);
                const [first, last] = [s.sold, b.started].sort();
                if (last > plusYear(first)) return bad(`${s.name.trim()}: entre la venta y el inicio de la obra no puede pasar más de un año (decreto, art. 159).`);
                if (b.finished && (b.finished as string) > plusYear(b.started, 4)) return bad(`${s.name.trim()}: la obra tiene que terminar dentro de los cuatro años de iniciada (decreto, art. 159).`);
                const works = parseWorks(b.works, "1900-01-01", (b.finished as string) || "2099-12-31");
                if (!works || (b.finished && works.length === 0)) return bad(`${s.name.trim()}: cada inversión de la obra lleva fecha, hasta el fin de la obra, e importe.`);
                newProperty = { land: p.land, building: { started: b.started, finished: b.finished as string, works } };
                // Sin compra: construyó sobre un terreno que ya tenía.
                if (Number(r.cost) === 0) r = { ...r, acquired: b.started };
            } else newProperty = { land: p.land, building: null };
        }
        if (r !== null) {
            if (!isObject(r) || !isName(r.name) || !isDate(r.acquired) || !isAmount(r.cost) || (Number(r.cost) === 0 && !newProperty?.building) || !isLife(r.years) || typeof r.car !== "boolean") return bad(`${s.name.trim()}: completá el nombre, la fecha, el costo y la vida útil del bien de reemplazo.`);
            const [first, last] = [s.sold, r.acquired].sort();
            if (last > plusYear(first)) return bad(`${s.name.trim()}: entre la venta y la compra del reemplazo no puede pasar más de un año (art. 71).`);
        }
        value.push({ id: s.id, name: s.name.trim(), acquired: s.acquired, cost: s.cost, years: s.years, sold: s.sold, price: s.price, booked: s.booked, category: s.category, from: s.from, replace: s.replace, property,
            replacement: r && { name: (r.name as string).trim(), acquired: r.acquired as string, cost: r.cost as string, years: r.years as number, car: !property && (r.car as boolean), property: newProperty } });
    }
    return { ok: true, value };
}
