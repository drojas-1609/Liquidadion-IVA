import type { Metadata } from "next";
import { InvoiceLogo } from "@/app/_components/invoice-logo";
import { FilesAside } from "@/app/(app)/_components/files-aside";
import { certificateCuit } from "@/lib/arca-billing/issuer-check";
import { issuerViews } from "@/lib/arca-billing/issuer";
import { lastCbu, portalVouchers } from "@/lib/arca-billing/issue";
import { billingActivities, productViews } from "@/lib/arca-billing/products";
import { guardPage } from "@/lib/auth/authz";
import { requirePortal } from "@/lib/billing-portal";
import { today } from "@/lib/client-dispatch";
import { Portal } from "./portal";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Mis comprobantes", robots: { index: false, follow: false } };

// Acceso del cliente: emite sus comprobantes y baja sus PDF. Fuera de la barra lateral del estudio.
export default async function PortalPage() {
    const guard = await guardPage(async () => {
        const { scope, client } = await requirePortal();
        const [issuers, products, activities, vouchers, cbu] = await Promise.all([issuerViews({ ...scope, targetCuit: client.cuit.replace(/\D/g, "") }, certificateCuit()), productViews(scope), billingActivities(scope), portalVouchers(scope), lastCbu(scope)]);
        const active = issuers.filter((i) => i.enabled);
        return {
            client, vouchers, discriminatesVat: activities.discriminatesVat, enabled: active.length > 0, services: active.map((i) => i.service), cbu, logo: active[0]?.print?.logo ?? null,
            // Las actividades son del estudio: no viajan a la pantalla del cliente.
            products: products.filter((p) => p.active).map((p) => ({ ...p, activityCode: null, iibbActivityCode: null })),
        };
    });
    return (
        <main className="app-main">
            <FilesAside />
            <div className="container">
                <header style={{ display: "flex", flexWrap: "wrap", gap: "var(--spacing-md)", justifyContent: "space-between", alignItems: "start", marginBottom: "var(--spacing-lg)" }}>
                    <div><h1>Mis comprobantes</h1>{guard.ok && <p className="muted">{guard.data.client.name} · CUIT {guard.data.client.cuit}</p>}</div>
                    <form action="/logout" method="post"><button className="btn btn-secondary">Cerrar sesión</button></form>
                </header>
                {guard.ok ? <><Portal initial={guard.data.vouchers} products={guard.data.products} discriminatesVat={guard.data.discriminatesVat} enabled={guard.data.enabled} services={guard.data.services} cbu={guard.data.cbu} today={today()} />{guard.data.enabled && <div style={{ marginTop: "var(--spacing-lg)" }}><InvoiceLogo url="/api/facturacion/logo" initial={guard.data.logo} canEdit /></div>}</>
                    : <section className="card"><p>{guard.notice === "misconfigured" ? "El servicio no está disponible en este momento. Probá de nuevo más tarde." : "Esta cuenta no tiene acceso para emitir comprobantes. Consultá al estudio."}</p></section>}
            </div>
        </main>
    );
}
