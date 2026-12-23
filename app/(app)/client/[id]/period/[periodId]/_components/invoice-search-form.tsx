import Link from "next/link";

/**
 * Buscador del detalle de ventas o compras: formulario GET (sin estado del
 * cliente). Busca en todo el período: razón social, CUIT, comprobante
 * («PV-número» o número) o importe total. lib/invoice-search interpreta el texto.
 */
export function InvoiceSearchForm({ basePath, query, noun, matches, extra = {} }: { basePath: string; query: string; noun: string; matches: number; extra?: Record<string, string> }) {
    return (
        <form method="get" action={basePath} role="search" aria-label={`Buscar ${noun}`} className="toolbar invoice-search">
            {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <input
                type="search"
                name="q"
                defaultValue={query}
                maxLength={60}
                placeholder="Razón social, CUIT, comprobante (7-13442) o importe (909.799,99)"
                aria-label={`Buscar ${noun}`}
                className="input"
            />
            <button type="submit" className="btn btn-primary">Buscar</button>
            {(query || Object.keys(extra).length > 0) && <Link href={basePath} className="btn btn-secondary">{query ? "Limpiar" : "Quitar filtros"}</Link>}
            {query && (
                <span className="muted text-sm" role="status">
                    {matches === 0 ? `Ninguna ${noun.replace(/s$/, "")} coincide con «${query}».` : `${matches.toLocaleString("es-AR")} coincidencias con «${query}».`}
                </span>
            )}
        </form>
    );
}
