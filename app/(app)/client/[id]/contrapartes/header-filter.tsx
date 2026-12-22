"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

type Filter = { kind: "text"; param: string; placeholder: string } | { kind: "options"; param: string; options: { value: string; label: string }[] };

/**
 * Título de columna con menú como el filtro de Excel: ordenar A→Z / Z→A y
 * filtrar (texto u opciones). Cambia la URL (GET): el servidor filtra y pagina.
 * Panel con posición fija: la tabla tiene desplazamiento horizontal y lo recortaría.
 */
export function HeaderFilter({ label, sortKey, filter, align = "left" }: { label: string; sortKey: string; filter?: Filter; align?: "left" | "right" }) {
    const router = useRouter();
    const pathname = usePathname();
    const params = useSearchParams();
    const button = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const [text, setText] = useState("");
    const current = filter ? params.get(filter.param) ?? "" : "";
    const sorted = params.get("orden") === sortKey ? (params.get("dir") === "desc" ? "desc" : "asc") : null;
    const active = current !== "" || sorted !== null;

    useEffect(() => {
        if (!pos) return;
        const close = (e: Event) => { if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setPos(null); };
        const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setPos(null); button.current?.focus(); } };
        const off = () => setPos(null);
        document.addEventListener("mousedown", close);
        document.addEventListener("keydown", esc);
        window.addEventListener("resize", off);
        window.addEventListener("scroll", off, true);
        return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); window.removeEventListener("resize", off); window.removeEventListener("scroll", off, true); };
    }, [pos]);

    const go = (changes: Record<string, string | null>) => {
        const next = new URLSearchParams(params.toString());
        for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
        next.delete("page");
        setPos(null);
        router.push(`${pathname}?${next.toString()}`);
    };
    const open = () => {
        if (pos) return setPos(null);
        const r = button.current!.getBoundingClientRect();
        setText(filter?.kind === "text" ? current : "");
        setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 268)) });
    };
    const options = filter?.kind === "options" ? filter.options.filter((o) => o.label.toLocaleLowerCase("es-AR").includes(text.toLocaleLowerCase("es-AR"))) : [];
    const item: React.CSSProperties = { display: "block", width: "100%", textAlign: "left", padding: "0.35rem 0.5rem", background: "none", border: 0, borderRadius: "var(--radius-sm)", color: "var(--foreground)", cursor: "pointer", fontSize: "0.875rem" };

    return (
        <span style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", justifyContent: align === "right" ? "flex-end" : "flex-start", width: "100%" }}>
            <span>{label}</span>
            <button ref={button} type="button" onClick={open} aria-haspopup="dialog" aria-expanded={pos !== null} aria-label={`Ordenar y filtrar ${label}${active ? " (activo)" : ""}`}
                title={active ? "Filtro u orden aplicado" : "Ordenar y filtrar"}
                style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "1.5rem", height: "1.5rem", padding: 0, borderRadius: "var(--radius-sm)", cursor: "pointer",
                    border: `1px solid ${active ? "var(--primary)" : "var(--border)"}`, background: active ? "var(--primary-soft)" : "transparent", color: active ? "var(--primary)" : "var(--text-muted)" }}>
                <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M1 2h14l-5.5 6.5V14l-3-1.5v-4z" /></svg>
            </button>
            {pos && (
                <div ref={panel} role="dialog" aria-label={`Ordenar y filtrar ${label}`}
                    style={{ position: "fixed", top: pos.top, left: pos.left, zIndex: 50, width: "260px", maxHeight: "60vh", overflowY: "auto", padding: "var(--spacing-sm)",
                        background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: "var(--radius-md)", boxShadow: "var(--shadow-lg)",
                        textTransform: "none", letterSpacing: "normal", fontWeight: "normal", textAlign: "left" }}>
                    <button type="button" style={{ ...item, fontWeight: sorted === "asc" ? 600 : 400 }} onClick={() => go({ orden: sortKey, dir: null })}>↑ Ordenar de A a Z</button>
                    <button type="button" style={{ ...item, fontWeight: sorted === "desc" ? 600 : 400 }} onClick={() => go({ orden: sortKey, dir: "desc" })}>↓ Ordenar de Z a A</button>
                    {filter && <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "var(--spacing-xs) 0" }} />}
                    {filter?.kind === "text" && (
                        <form onSubmit={(e) => { e.preventDefault(); go({ [filter.param]: text.trim() || null }); }}>
                            <input autoFocus type="search" value={text} maxLength={60} onChange={(e) => setText(e.target.value)} placeholder={filter.placeholder} aria-label={`Contiene (${label})`} style={{ width: "100%" }} />
                            <button type="submit" className="btn btn-primary" style={{ marginTop: "var(--spacing-xs)", width: "100%" }}>Filtrar</button>
                        </form>
                    )}
                    {filter?.kind === "options" && (
                        <>
                            {filter.options.length > 8 && <input autoFocus type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar" aria-label={`Buscar en ${label}`} style={{ width: "100%", marginBottom: "var(--spacing-xs)" }} />}
                            <ul role="listbox" aria-label={label} style={{ listStyle: "none", margin: 0, padding: 0 }}>
                                {options.map((o) => (
                                    <li key={o.value} role="option" aria-selected={o.value === current}>
                                        <button type="button" style={{ ...item, background: o.value === current ? "var(--primary-soft)" : "none" }} onClick={() => go({ [filter.param]: o.value })}>
                                            {o.value === current ? "✓ " : ""}{o.label}
                                        </button>
                                    </li>
                                ))}
                                {options.length === 0 && <li className="muted" style={{ padding: "0.35rem 0.5rem", fontSize: "0.875rem" }}>Sin coincidencias</li>}
                            </ul>
                        </>
                    )}
                    {active && (
                        <>
                            <hr style={{ border: 0, borderTop: "1px solid var(--border)", margin: "var(--spacing-xs) 0" }} />
                            <button type="button" style={{ ...item, color: "var(--primary)" }} onClick={() => go({ ...(filter ? { [filter.param]: null } : {}), ...(sorted ? { orden: null, dir: null } : {}) })}>Quitar filtro{sorted ? " y orden" : ""}</button>
                        </>
                    )}
                </div>
            )}
        </span>
    );
}
