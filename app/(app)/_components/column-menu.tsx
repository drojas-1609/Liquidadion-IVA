"use client";

import { useEffect, useRef, useState } from "react";
import type { FilterKind } from "@/lib/table-filter";

export type Sorted = "asc" | "desc" | null;
const ORDER: Record<FilterKind, [string, string]> = {
    text: ["Ordenar de A a Z", "Ordenar de Z a A"],
    options: ["Ordenar de A a Z", "Ordenar de Z a A"],
    amount: ["Ordenar de menor a mayor", "Ordenar de mayor a menor"],
    date: ["Ordenar de más antigua a más nueva", "Ordenar de más nueva a más antigua"],
};
const HINT: Record<FilterKind, string> = { text: "Contiene…", options: "Buscar", amount: "Importe, >1000 o <1000", date: "dd/mm/aaaa o una parte" };

/**
 * Título de columna con menú como el filtro de Excel: ordenar y filtrar.
 * Sólo muestra y avisa; quien la usa decide si filtra en pantalla o en el servidor.
 * Panel con posición fija: la tabla tiene desplazamiento horizontal y lo recortaría.
 */
export function ColumnMenu({ label, kind = "text", value, options = [], sorted, filterable = true, placeholder, align = "left", onFilter, onSort, onClear }: {
    label: string; kind?: FilterKind; value: string; options?: { value: string; label: string }[]; sorted: Sorted; filterable?: boolean; placeholder?: string; align?: "left" | "right";
    onFilter: (value: string) => void; onSort: (sorted: Sorted) => void; onClear: () => void;
}) {
    const button = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
    const [text, setText] = useState("");
    const active = value !== "" || sorted !== null;

    useEffect(() => {
        if (!pos) return;
        const close = (e: Event) => { if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setPos(null); };
        const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setPos(null); button.current?.focus(); } };
        // Se cierra si el título se movió de lugar; no por el teclado del teléfono, ni por desplazar la propia lista o el final de un envión.
        const at = button.current?.getBoundingClientRect();
        const off = () => {
            const now = button.current?.getBoundingClientRect();
            const typing = document.activeElement instanceof HTMLInputElement && panel.current?.contains(document.activeElement);
            if (!typing && (!at || !now || Math.abs(now.top - at.top) + Math.abs(now.left - at.left) > 24)) setPos(null);
        };
        document.addEventListener("mousedown", close);
        document.addEventListener("keydown", esc);
        window.addEventListener("resize", off);
        window.addEventListener("scroll", off, true);
        return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); window.removeEventListener("resize", off); window.removeEventListener("scroll", off, true); };
    }, [pos]);

    const open = () => {
        if (pos) return setPos(null);
        const r = button.current!.getBoundingClientRect();
        setText(kind === "options" ? "" : value);
        // Cerca del borde de abajo, el panel sube para que entre.
        const top = Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 260));
        setPos({ top, left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), maxHeight: window.innerHeight - top - 8 });
    };
    const done = (action: () => void) => { setPos(null); action(); };
    const listed = options.filter((o) => o.label.toLocaleLowerCase("es-AR").includes(text.toLocaleLowerCase("es-AR")));

    return (
        <>
            <button ref={button} type="button" onClick={open} className={`col-menu${active ? " is-active" : ""}`} data-align={align} aria-haspopup="dialog" aria-expanded={pos !== null}
                aria-label={`Ordenar y filtrar ${label}${active ? " (activo)" : ""}`} title={active ? "Filtro u orden aplicado" : "Ordenar y filtrar"}>
                <span>{label}</span>
                <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M1 2h14l-5.5 6.5V14l-3-1.5v-4z" /></svg>
            </button>
            {pos && (
                <div ref={panel} role="dialog" aria-label={`Ordenar y filtrar ${label}`} className="col-menu-panel" style={pos}>
                    <button type="button" aria-pressed={sorted === "asc"} onClick={() => done(() => onSort("asc"))}>↑ {ORDER[kind][0]}</button>
                    <button type="button" aria-pressed={sorted === "desc"} onClick={() => done(() => onSort("desc"))}>↓ {ORDER[kind][1]}</button>
                    {filterable && <hr />}
                    {filterable && kind !== "options" && (
                        <form onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); done(() => onFilter(text.trim())); }}>
                            <input autoFocus type="search" value={text} maxLength={60} onChange={(e) => setText(e.target.value)} placeholder={placeholder ?? HINT[kind]} aria-label={`Filtrar ${label}`} />
                            <button type="submit" className="btn btn-primary">Filtrar</button>
                        </form>
                    )}
                    {filterable && kind === "options" && (
                        <>
                            {options.length > 8 && <input autoFocus type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar" aria-label={`Buscar en ${label}`} />}
                            <ul role="listbox" aria-label={label}>
                                {listed.map((o) => (
                                    <li key={o.value} role="option" aria-selected={o.value === value}>
                                        <button type="button" aria-pressed={o.value === value} onClick={() => done(() => onFilter(o.value))}>{o.value === value ? "✓ " : ""}{o.label}</button>
                                    </li>
                                ))}
                                {listed.length === 0 && <li className="muted">Sin coincidencias</li>}
                            </ul>
                        </>
                    )}
                    {active && <><hr /><button type="button" className="col-menu-clear" onClick={() => done(onClear)}>Quitar {value ? "filtro" : "orden"}{value && sorted ? " y orden" : ""}</button></>}
                </div>
            )}
        </>
    );
}
