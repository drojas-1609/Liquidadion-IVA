import { normalizeSearch } from "./invoice-search";

/**
 * Filtros del módulo Comprobantes (parámetros de la URL). Función pura: todo
 * valor inválido se descarta (sin filtro), nunca se adivina.
 *  - libro: "ventas" | "compras" (por defecto ventas);
 *  - desde / hasta: mes «AAAA-MM» del período IVA (inclusive);
 *  - tipo: código de comprobante de ARCA (1 a 999);
 *  - origen: "manual" | "importado";
 *  - q: la búsqueda del detalle del período (lib/invoice-search).
 */
export interface ClientInvoiceFilters {
    category: "SALES" | "PURCHASES";
    /** Clave AAAAMM, o null sin límite. */
    from: number | null;
    to: number | null;
    voucherCode: number | null;
    source: "MANUAL" | "IMPORT" | null;
    query: string;
}

type Raw = string | string[] | undefined;
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v) ?? "";

export function periodKey(year: number, month: number): number {
    return year * 100 + month;
}

/** «AAAA-MM» → AAAAMM; otro formato o mes inexistente → null. */
export function parseMonth(raw: Raw): number | null {
    const m = /^(\d{4})-(\d{2})$/.exec(one(raw).trim());
    if (!m) return null;
    const month = Number(m[2]);
    if (month < 1 || month > 12) return null;
    return periodKey(Number(m[1]), month);
}

/** AAAAMM → «AAAA-MM» (para volver a escribir la URL). */
export function monthParam(key: number | null): string {
    if (key === null) return "";
    return `${Math.floor(key / 100)}-${String(key % 100).padStart(2, "0")}`;
}

export function parseClientInvoiceFilters(sp: Record<string, Raw> | undefined): ClientInvoiceFilters {
    const s = sp ?? {};
    const category = one(s.libro) === "compras" ? "PURCHASES" : "SALES";
    let from = parseMonth(s.desde);
    let to = parseMonth(s.hasta);
    if (from !== null && to !== null && from > to) [from, to] = [to, from];
    const tipo = one(s.tipo).trim();
    const voucherCode = /^\d{1,3}$/.test(tipo) && Number(tipo) > 0 ? Number(tipo) : null;
    const origen = one(s.origen);
    const source = origen === "manual" ? "MANUAL" : origen === "importado" ? "IMPORT" : null;
    return { category, from, to, voucherCode, source, query: normalizeSearch(s.q) };
}

/** Parámetros de la URL para los filtros (sin los vacíos), más extras (p. ej. page). */
export function clientInvoiceQuery(f: ClientInvoiceFilters, extra: Record<string, string> = {}): string {
    const p = new URLSearchParams();
    p.set("libro", f.category === "PURCHASES" ? "compras" : "ventas");
    if (f.from !== null) p.set("desde", monthParam(f.from));
    if (f.to !== null) p.set("hasta", monthParam(f.to));
    if (f.voucherCode !== null) p.set("tipo", String(f.voucherCode));
    if (f.source !== null) p.set("origen", f.source === "MANUAL" ? "manual" : "importado");
    if (f.query) p.set("q", f.query);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return p.toString();
}
