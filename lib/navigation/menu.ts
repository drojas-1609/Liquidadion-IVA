/**
 * Menú lateral por módulos (estilo «módulos del cliente»): funciones puras, sin
 * React, para poder probarlas. El componente sólo las dibuja.
 */

export interface MenuItem {
    label: string;
    href: string;
    /** Subtítulo dentro del grupo (p. ej. «IVA» e «Ingresos Brutos» en Impuestos). */
    section?: string;
}

export interface MenuGroup {
    key: "cliente" | "impuestos" | "comprobantes" | "bancos" | "contabilidad" | "sueldos";
    label: string;
    items: MenuItem[];
}

export interface RouteContext {
    clientId: string | null;
    periodId: string | null;
    /** Sub-pantalla del período (p. ej. "liquidation"); null en la pantalla del período. */
    periodPage: string | null;
}

/** Lee cliente, período y sub-pantalla desde la ruta actual. */
export function parseRoute(pathname: string): RouteContext {
    const m = /^\/client\/([^/?#]+)(?:\/period\/([^/?#]+)(?:\/([^/?#]+))?)?/.exec(pathname);
    if (!m) return { clientId: null, periodId: null, periodPage: null };
    const periodId = m[2] && m[2] !== "new" ? m[2] : null;
    return { clientId: m[1], periodId, periodPage: periodId ? m[3] ?? null : null };
}

/** Pantallas de un período que el selector de período conserva al cambiarlo. */
export const PERIOD_PAGES = ["sales", "purchases", "liquidation", "iibb-liquidation", "iibb-activities", "taxes", "presentation", "import"] as const;

export function periodHref(clientId: string, periodId: string, page: string | null): string {
    const base = `/client/${clientId}/period/${periodId}`;
    return page && (PERIOD_PAGES as readonly string[]).includes(page) ? `${base}/${page}` : base;
}

/** Cada tarea figura una sola vez, en el módulo donde se la busca: lo del mes en Impuestos, lo de todos los meses en Comprobantes. */
export function buildClientMenu(opts: { clientId: string; periodId: string | null; hasIva: boolean }): MenuGroup[] {
    const c = `/client/${opts.clientId}`;
    const p = opts.periodId && `${c}/period/${opts.periodId}`;
    const groups: MenuGroup[] = [
        {
            key: "cliente",
            label: "Cliente",
            items: [
                { label: "Resumen", href: `${c}/dashboard` },
                { label: "Datos del cliente", href: `${c}/edit` },
                { label: "Respaldos en Drive", href: `${c}/backups` },
            ],
        },
    ];
    if (opts.hasIva) {
        groups.push(
            {
                key: "impuestos",
                label: "Impuestos",
                items: [
                    ...(p
                        ? [
                              { label: "Resumen del período", href: p },
                              { section: "Datos del mes", label: "Importar Libro IVA Digital", href: `${p}/import` },
                              { section: "Datos del mes", label: "Ventas del mes", href: `${p}/sales` },
                              { section: "Datos del mes", label: "Compras del mes", href: `${p}/purchases` },
                              { section: "Datos del mes", label: "Retenciones y percepciones", href: `${p}/taxes` },
                              { section: "IVA", label: "Liquidación de IVA", href: `${p}/liquidation` },
                              { section: "IVA", label: "Presentación en ARCA", href: `${p}/presentation` },
                              { section: "Ingresos Brutos", label: "Ventas por actividad", href: `${p}/iibb-activities` },
                              { section: "Ingresos Brutos", label: "Liquidación de IIBB", href: `${p}/iibb-liquidation` },
                          ]
                        : [{ label: "Crear el primer período", href: `${c}/period/new` }]),
                    { section: "Ingresos Brutos", label: "Alícuotas e ingresos anuales", href: `${c}/iibb` },
                    { section: "Ingresos Brutos", label: "Ventas por jurisdicción (CM)", href: `${c}/iibb/cm-ventas` },
                    { section: "Ganancias", label: "Ganancias: resumen anual", href: `${c}/ganancias` },
                    { section: "Pagos", label: "Pago de IVA e IIBB", href: `${c}/pago-impuestos` },
                ],
            },
            {
                key: "comprobantes",
                label: "Comprobantes",
                items: [
                    { label: "Emitir comprobantes", href: `${c}/emision` },
                    { section: "Todos los períodos", label: "Ventas", href: `${c}/comprobantes?libro=ventas` },
                    { section: "Todos los períodos", label: "Compras", href: `${c}/comprobantes?libro=compras` },
                    { section: "Fichas", label: "Fichas de clientes", href: `${c}/contrapartes?tipo=clientes` },
                    { section: "Fichas", label: "Fichas de proveedores", href: `${c}/contrapartes?tipo=proveedores` },
                ],
            },
        );
    }
    groups.push(
        {
            key: "bancos",
            label: opts.hasIva ? "Bancos, cobros y pagos" : "Bancos",
            items: [
                { label: "Extractos bancarios", href: `${c}/extractos` },
                { label: "Conciliación bancaria", href: `${c}/conciliacion` },
                ...(opts.hasIva
                    ? [
                          { label: "Cobranzas a clientes", href: `${c}/cobranzas` },
                          { label: "Pagos a proveedores", href: `${c}/pagos` },
                      ]
                    : []),
            ],
        },
        {
            key: "contabilidad",
            label: "Contabilidad",
            items: [
                { label: "Libro diario", href: `${c}/journal` },
                { label: "Plan de cuentas", href: `${c}/accounts` },
                { label: "Reglas de cuentas", href: `${c}/accounts/reglas` },
                { label: "Bienes de uso", href: `${c}/bienes-de-uso` },
                { label: "Ejercicios contables", href: `${c}/accounts/ejercicios` },
                { label: "Estados contables", href: `${c}/eecc` },
            ],
        },
        { key: "sueldos", label: "Sueldos", items: [{ label: "F.931 y boletas sindicales", href: `${c}/payroll` }] },
    );
    return groups;
}

/**
 * El ítem activo es el de ruta más larga que es prefijo de la actual (por segmentos).
 * Si dos comparten la ruta (ventas y compras), decide el parámetro de la dirección.
 */
export function activeItem(pathname: string, search: string, groups: MenuGroup[]): { group: MenuGroup; item: MenuItem } | null {
    const params = new URLSearchParams(search);
    let best: { group: MenuGroup; item: MenuItem; rank: number } | null = null;
    for (const group of groups)
        for (const item of group.items) {
            const [path, query] = item.href.split("?");
            if (pathname !== path && !pathname.startsWith(`${path}/`)) continue;
            const wanted = [...new URLSearchParams(query ?? "")];
            if (wanted.some(([k, v]) => params.has(k) && params.get(k) !== v)) continue;
            const rank = path.length * 2 + (wanted.length > 0 && wanted.every(([k, v]) => params.get(k) === v) ? 1 : 0);
            if (!best || rank > best.rank) best = { group, item, rank };
        }
    return best;
}
