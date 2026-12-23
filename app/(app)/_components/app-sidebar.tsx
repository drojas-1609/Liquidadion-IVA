"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";

/** Barra lateral. En el teléfono queda la marca con el botón «Menú» y se pliega sola al cambiar de pantalla. */
export function AppSidebar({ brand, children }: { brand: React.ReactNode; children: React.ReactNode }) {
    const pathname = usePathname();
    const [openOn, setOpenOn] = useState<string | null>(null);
    const open = openOn !== null && openOn === pathname;
    return (
        <aside className="app-sidebar">
            <div className="app-sidebar-head">
                {brand}
                <button type="button" className="btn btn-secondary app-menu-toggle" aria-expanded={open} aria-controls="app-menu" onClick={() => setOpenOn(open ? null : pathname)}>
                    {open ? "Cerrar" : "Menú"}
                </button>
            </div>
            <div id="app-menu" className={open ? "app-sidebar-body is-open" : "app-sidebar-body"}>{children}</div>
        </aside>
    );
}
