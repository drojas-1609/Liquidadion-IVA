"use client";

import Link from "next/link";
import { useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { SidebarClient } from "@/lib/navigation/sidebar-data";
import { activeItem, buildClientMenu, parseRoute, periodHref } from "@/lib/navigation/menu";
import { rememberClient } from "./remember-client";

/** Cliente activo, período del menú y pantalla actual, según la ruta (o el último cliente elegido, en la cookie). */
function useClientMenu(clients: SidebarClient[], hasIva: boolean, rememberedId: string | null) {
    const pathname = usePathname() ?? "/";
    const search = useSearchParams()?.toString() ?? "";
    const route = parseRoute(pathname);
    const client = clients.find((c) => c.id === (route.clientId ?? rememberedId)) ?? null;
    if (!client) return null;
    const period = client.periods.find((p) => p.id === route.periodId) ?? client.periods[0] ?? null;
    const groups = buildClientMenu({ clientId: client.id, periodId: period?.id ?? null, hasIva });
    return { client, route, period, groups, current: activeItem(pathname, search, groups) };
}

/** Módulos del cliente activo en la barra lateral. Queda abierto el módulo de la pantalla actual; el resto se despliega al tocarlo. */
export function ClientMenu({ clients, hasIva, rememberedId }: { clients: SidebarClient[]; hasIva: boolean; rememberedId: string | null }) {
    const router = useRouter();
    const menu = useClientMenu(clients, hasIva, rememberedId);
    const routeClientId = menu?.route.clientId ?? null;

    // Recordar el cliente que se está viendo, para volver a él desde otras secciones.
    useEffect(() => {
        if (routeClientId && routeClientId !== rememberedId) rememberClient(routeClientId);
    }, [routeClientId, rememberedId]);

    if (!menu) return null;
    const { client, route, period, groups, current } = menu;
    const openKey = !current || current.group.key === "cliente" ? "impuestos" : current.group.key;

    return (
        <nav className="client-menu" aria-label="Módulos del cliente">
            <Link href={`/client/${client.id}/dashboard`} className="client-menu-head" title={`${client.name} · ${client.cuit}`}>
                <strong>{client.name}</strong>
                <span>{client.cuit}</span>
            </Link>
            {groups.map((g) => (
                <details key={g.key} className="menu-group" open={g.key === openKey || g === current?.group}>
                    <summary>{g.label}</summary>
                    {g.key === "impuestos" && period && client.periods.length > 1 && (
                        <label className="menu-period">
                            <span>Período</span>
                            <select
                                className="input"
                                value={period.id}
                                onChange={(e) => router.push(periodHref(client.id, e.target.value, route.periodId ? route.periodPage : "liquidation"))}
                            >
                                {client.periods.map((p) => (
                                    <option key={p.id} value={p.id}>
                                        {p.label}
                                        {p.closed ? " · cerrado" : ""}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    {g.key === "impuestos" && period && client.periods.length === 1 && <p className="menu-period">Período {period.label}</p>}
                    {g.items.map((it, i) => [
                        it.section && it.section !== g.items[i - 1]?.section && (
                            <p key={`s-${it.section}`} className="menu-section">{it.section}</p>
                        ),
                        <Link key={it.label} href={it.href} className="menu-item" aria-current={it === current?.item ? "page" : undefined}>
                            {it.label}
                        </Link>,
                    ])}
                </details>
            ))}
        </nav>
    );
}

/** Dónde estoy: módulo, sección y pantalla, arriba del contenido (en el teléfono el menú está plegado). */
export function MenuTrail({ clients, hasIva, rememberedId }: { clients: SidebarClient[]; hasIva: boolean; rememberedId: string | null }) {
    const menu = useClientMenu(clients, hasIva, rememberedId);
    if (!menu?.current || !menu.route.clientId) return null;
    const { group, item } = menu.current;
    return (
        <p className="menu-trail">
            {group.label} <span aria-hidden="true">›</span> <Link href={item.href}>{item.label}</Link>
            {menu.route.periodId && menu.period && <span className="badge badge-plain">{menu.period.label}{menu.period.closed ? " · cerrado" : ""}</span>}
        </p>
    );
}
