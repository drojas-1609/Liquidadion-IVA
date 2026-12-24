import Link from "next/link";
import { InvoiceLogo } from "@/app/_components/invoice-logo";
import { AccessNotice } from "@/app/_components/access-notice";
import { certificateCuit } from "@/lib/arca-billing/issuer-check";
import { issuerViews } from "@/lib/arca-billing/issuer";
import { guardPage, requireAuthenticatedProfile, requireClientAccess } from "@/lib/auth/authz";
import { VAT_CONDITION_RI } from "@/lib/arca/catalogs";
import { clientConditionCode } from "@/lib/client-condition";
import { portalView } from "@/lib/billing-portal";
import { mailboxView } from "@/lib/client-mail";
import { ROLES_BILLING, ROLES_CONFIG, ROLES_READ, roleAllows } from "@/lib/auth/roles";
import { billingActivities, productViews } from "@/lib/arca-billing/products";
import { issuedViews, lastCbu } from "@/lib/arca-billing/issue";
import { today } from "@/lib/client-dispatch";
import { IssuerSetup } from "./issuer-setup";
import { Mailbox } from "./mailbox";
import { PortalAccess } from "./portal-access";
import { Products } from "./products";
import { Vouchers } from "./vouchers";

export const dynamic = "force-dynamic";

// Emisión electrónica: alta del cliente como emisor, sus productos y servicios, y los comprobantes por resolver.
export default async function BillingIssuerPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ comprobante?: string | string[] }> }) {
    const { id } = await params;
    // Desde Ventas se abre un comprobante puntual para su nota, su envío o sus actividades.
    const wanted = (await searchParams)?.comprobante, voucherId = typeof wanted === "string" && /^[0-9a-f-]{36}$/.test(wanted) ? wanted : null;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: "IVA" });
        const scope = { organizationId, clientId: id };
        const [issuers, products, activities, vouchers, mailbox, portal, cbu] = await Promise.all([
            issuerViews({ ...scope, targetCuit: client.cuit.replace(/\D/g, "") }), productViews(scope), billingActivities(scope), issuedViews(scope, voucherId), mailboxView(scope), portalView(scope), lastCbu(scope),
        ]);
        return { client, issuers, products, activities, vouchers, mailbox, portal, cbu, canManage: roleAllows(ROLES_CONFIG, role), canEdit: roleAllows(ROLES_BILLING, role), isOwner: role === "OWNER", today: today() };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, issuers, products, activities, vouchers, mailbox, portal, cbu, canManage, canEdit, isOwner, today: date } = guard.data;
    const services = issuers.filter((i) => i.enabled).map((i) => i.service), enabled = services.length > 0, print = issuers.find((i) => i.print)?.print;
    const condition = clientConditionCode(client.condition);
    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/dashboard`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Volver al cliente</Link>
                <h1>Emitir comprobantes</h1>
                <p className="muted">{client.name} · CUIT {client.cuit} · {client.condition}. {enabled ? "La emisión está activada: lo que emitas acá es válido ante ARCA." : "La emisión está apagada."}</p>
            </div>
            <Vouchers key={voucherId} clientId={id} enabled={enabled} services={services} cbu={cbu} canEdit={canEdit} products={products} activities={activities} initial={vouchers} today={date} mailbox={mailbox.email} />
            <Products clientId={id} initial={products} activities={activities} canEdit={canEdit} />
            {print && <InvoiceLogo url={`/api/clients/${id}/billing-logo`} initial={print.logo ?? null} canEdit={canEdit} />}
            <PortalAccess clientId={id} initial={portal} canManage={canManage} enabled={enabled} hasProducts={products.some((p) => p.active)} />
            <Mailbox clientId={id} initial={mailbox} canManage={canManage} />
            <IssuerSetup clientId={id} isOwner={isOwner} client={{ name: client.name, address: client.address ?? "" }} representative={certificateCuit()} initial={issuers} canEdit={canEdit}
                letters={condition === VAT_CONDITION_RI ? "A y B" : condition === null ? "A, B o C" : "C"} />
        </div>
    );
}
