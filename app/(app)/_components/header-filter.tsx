"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { FilterKind } from "@/lib/table-filter";
import { ColumnMenu } from "./column-menu";

type Filter = { kind: Exclude<FilterKind, "options">; param: string; placeholder?: string } | { kind: "options"; param: string; options: { value: string; label: string }[] };

/** Título de columna de una lista paginada: cambia la URL y el servidor filtra, ordena y pagina. */
export function HeaderFilter({ label, sortKey, filter, align }: { label: string; sortKey: string; filter?: Filter; align?: "left" | "right" }) {
    const router = useRouter();
    const pathname = usePathname();
    const params = useSearchParams();
    const go = (changes: Record<string, string | null>) => {
        const next = new URLSearchParams(params.toString());
        for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
        next.delete("page");
        next.delete("pagina");
        router.push(`${pathname}?${next.toString()}`, { scroll: false });
    };
    const sorted = params.get("orden") === sortKey ? (params.get("dir") === "desc" ? "desc" : "asc") : null;
    return <ColumnMenu label={label} align={align} sorted={sorted} filterable={!!filter} kind={filter?.kind}
        value={filter ? params.get(filter.param) ?? "" : ""} options={filter?.kind === "options" ? filter.options : undefined}
        placeholder={filter && filter.kind !== "options" ? filter.placeholder : undefined}
        onFilter={(v) => go({ [filter!.param]: v })}
        onSort={(s) => go({ orden: s && sortKey, dir: s === "desc" ? "desc" : null })}
        onClear={() => go({ ...(filter ? { [filter.param]: null } : {}), ...(sorted ? { orden: null, dir: null } : {}) })} />;
}
