"use client";

import { Fragment, useState, type ReactNode } from "react";
import { formatMoney } from "@/lib/format";
import { columnOptions, filterRows, isFiltered, NO_FILTERS, parseAmount, type FilterColumn, type FilterKind } from "@/lib/table-filter";
import { ColumnMenu } from "./column-menu";

/** Filtros por columna de una tabla que ya tiene todas sus filas en pantalla. */
export function useColumnFilters<R>(all: readonly R[], columns: readonly FilterColumn<R>[]) {
    const [state, setState] = useState(NO_FILTERS);
    const rows = filterRows(all, columns, state);
    const head = (key: string, align?: "left" | "right") => {
        const c = columns.find((x) => x.key === key)!;
        const { [key]: value = "", ...others } = state.values;
        const sorted = state.sort === key ? (state.desc ? "desc" : "asc") : null;
        return <ColumnMenu label={c.label} kind={c.kind} align={align} value={value} sorted={sorted} options={c.kind === "options" ? columnOptions(all, c) : undefined}
            onFilter={(v) => setState({ ...state, values: v ? { ...others, [key]: v } : others })}
            onSort={(s) => setState({ ...state, sort: s && key, desc: s === "desc" })}
            onClear={() => setState({ values: others, sort: sorted ? null : state.sort, desc: sorted ? false : state.desc })} />;
    };
    const bar = (note = "") => isFiltered(state) && (
        <p className="filter-bar" role="status">Mostrando {rows.length} de {all.length}. {note} <button type="button" className="btn btn-secondary btn-sm" onClick={() => setState(NO_FILTERS)}>Quitar filtros</button></p>
    );
    return { rows, head, bar };
}

/** Lo mismo como componente, para tablas dentro de una condición o una repetición. */
export function ColumnFilters<R>({ rows, columns, children }: { rows: readonly R[]; columns: readonly FilterColumn<R>[]; children: (f: ReturnType<typeof useColumnFilters<R>>) => ReactNode }) {
    return children(useColumnFilters(rows, columns));
}

export interface FilterTableRow { id: string; cells: Record<string, string>; node: ReactNode }

/** Tabla armada en el servidor (filas ya dibujadas) con filtros por columna en pantalla. */
export function FilterTable({ columns, rows, empty, className = "table", label, total }: {
    columns: { key: string; label: string; kind?: FilterKind; num?: boolean; plain?: boolean }[]; rows: FilterTableRow[]; empty?: string; className?: string; label?: string;
    /** Columna de importe que se suma cuando hay filtros. */
    total?: string;
}) {
    const f = useColumnFilters(rows, columns.filter((c) => !c.plain).map((c) => ({ key: c.key, label: c.label, kind: c.kind, text: (r: FilterTableRow) => r.cells[c.key] ?? "" })));
    return (
        <>
            {f.bar(total && `${columns.find((c) => c.key === total)!.label}: $ ${formatMoney(String(f.rows.reduce((n, r) => n + Math.round((parseAmount(r.cells[total] ?? "") ?? 0) * 100), 0) / 100))}.`)}
            <table className={className} aria-label={label}>
                <thead><tr>{columns.map((c) => c.plain ? <th key={c.key}>{c.label}</th> : <th key={c.key} className={c.num ? "num" : undefined}>{f.head(c.key, c.num ? "right" : "left")}</th>)}</tr></thead>
                <tbody>
                    {f.rows.length === 0 && <tr><td colSpan={columns.length} style={{ textAlign: "center", color: "var(--secondary)" }}>{rows.length === 0 ? empty : "Ninguna fila cumple los filtros."}</td></tr>}
                    {f.rows.map((r) => <Fragment key={r.id}>{r.node}</Fragment>)}
                </tbody>
            </table>
        </>
    );
}
