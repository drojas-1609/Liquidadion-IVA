/**
 * Filtros y orden por columna, como los de Excel. Lógica pura: la usan las
 * tablas que filtran en pantalla y las listas paginadas que filtra el servidor.
 */
export type FilterKind = "text" | "options" | "amount" | "date";

export interface FilterColumn<R> {
    key: string;
    label: string;
    /** Por defecto, texto. */
    kind?: FilterKind;
    /** Lo que se ve en la celda. */
    text: (row: R) => string;
    /** Valor para ordenar, si no alcanza con el texto. */
    sort?: (row: R) => string | number;
}

export interface TableState { values: Record<string, string>; sort: string | null; desc: boolean }
export const NO_FILTERS: TableState = { values: {}, sort: null, desc: false };

const plain = (s: string) => s.toLocaleLowerCase("es-AR").normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim();
const collator = new Intl.Collator("es-AR", { numeric: true, sensitivity: "base" });

/** Importe en pantalla («$ 1.234,56», «1234.56») → número; null si no lo es. */
export function parseAmount(text: string): number | null {
    const t = text.replace(/[$\s]/g, "");
    if (!/^-?[\d.]*\d(,\d+)?$/.test(t)) return null;
    const n = Number(t.includes(",") || /^-?\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t);
    return Number.isFinite(n) ? n : null;
}

function matches(text: string, kind: FilterKind | undefined, wanted: string): boolean {
    if (kind === "options") return text === wanted;
    if (kind === "amount") {
        const limit = /^([<>])\s*(.+)$/.exec(wanted);
        const than = limit && parseAmount(limit[2]);
        if (limit) {
            const n = parseAmount(text);
            // Un límite mal escrito no oculta nada.
            return typeof than !== "number" || (n !== null && (limit[1] === ">" ? n > than : n < than));
        }
        const n = parseAmount(wanted);
        return (n !== null && parseAmount(text) === n) || text.replace(/[$\s]/g, "").includes(wanted.replace(/[$\s]/g, ""));
    }
    return plain(text).includes(plain(wanted));
}

function sortValue<R>(column: FilterColumn<R>, row: R): string | number | null {
    if (column.sort) return column.sort(row);
    const text = column.text(row);
    if (column.kind === "amount") return parseAmount(text);
    if (column.kind === "date") return text.replace(/^(\d{2})\/(\d{2})\/(\d{4})/, "$3-$2-$1");
    return text;
}

export function isFiltered(state: TableState): boolean {
    return state.sort !== null || Object.keys(state.values).length > 0;
}

/** Filas que cumplen todos los filtros, en el orden pedido (sin orden, el original). */
export function filterRows<R>(rows: readonly R[], columns: readonly FilterColumn<R>[], state: TableState): R[] {
    const active = columns.filter((c) => state.values[c.key]);
    const shown = rows.filter((r) => active.every((c) => matches(c.text(r), c.kind, state.values[c.key])));
    const by = columns.find((c) => c.key === state.sort);
    if (!by) return shown;
    const dir = state.desc ? -1 : 1;
    // Lo que no tiene valor va siempre al final.
    const empty = (v: string | number | null) => v === null || v === "" || v === "—";
    return shown.map((row) => ({ row, v: sortValue(by, row) })).sort((a, b) => {
        if (empty(a.v) || empty(b.v)) return Number(empty(a.v)) - Number(empty(b.v));
        return dir * (typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : collator.compare(String(a.v), String(b.v)));
    }).map((x) => x.row);
}

/** Valores distintos de una columna, para elegir de una lista. */
export function columnOptions<R>(rows: readonly R[], column: FilterColumn<R>): { value: string; label: string }[] {
    return [...new Set(rows.map(column.text))].filter((v) => v !== "").sort(collator.compare).map((v) => ({ value: v, label: v }));
}

type Raw = string | string[] | undefined;
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v) ?? "";
export const filterParam = (key: string) => `f_${key}`;

/** Filtros de columna de la URL. Una columna que no existe se ignora. */
export function parseTableState(sp: Record<string, Raw> | undefined, columns: readonly { key: string }[]): TableState {
    const values: Record<string, string> = {};
    for (const { key } of columns) {
        const v = one(sp?.[filterParam(key)]).trim().slice(0, 120);
        if (v) values[key] = v;
    }
    const orden = one(sp?.orden);
    const sort = columns.some((c) => c.key === orden) ? orden : null;
    return { values, sort, desc: sort !== null && one(sp?.dir) === "desc" };
}

/** Los mismos parámetros, para conservarlos al paginar o buscar. */
export function tableParams(state: TableState): Record<string, string> {
    return {
        ...Object.fromEntries(Object.entries(state.values).map(([k, v]) => [filterParam(k), v])),
        ...(state.sort ? { orden: state.sort } : {}),
        ...(state.sort && state.desc ? { dir: "desc" } : {}),
    };
}
