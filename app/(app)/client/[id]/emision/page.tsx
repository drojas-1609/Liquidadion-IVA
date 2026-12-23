import Link from "next/link";
import { AccessNotice } from "@/app/_components/access-notice";
import { certificateCuit } from "@/lib/arca-billing/issuer-check";
import { issuerViews } from "@/lib/arca-billing/issuer";
import { guardPage, requireAuthenticatedProfile, requireClientAccess } from "@/lib/auth/authz";
import { VAT_CONDITION_RI } from "@/lib/arca/catalogs";
import { clientConditionCode } from "@/lib/client-condition";
import { ROLES_BILLING, ROLES_READ, roleAllows } from "@/lib/auth/roles";
import { IssuerSetup } from "./issuer-setup";

export const dynamic = "force-dynamic";

// Emisión electrónica: alta del cliente como emisor. Todavía no emite comprobantes.
export default async function BillingIssuerPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: "IVA" });
        const issuers = await issuerViews({ organizationId, clientId: id, targetCuit: client.cuit.replace(/\D/g, "") });
        return { client, issuers, canEdit: roleAllows(ROLES_BILLING, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, issuers, canEdit } = guard.data;
    const condition = clientConditionCode(client.condition);
    return (
        <div className="container" style={{ maxWidth: "860px" }}>
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/dashboard`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Volver al cliente</Link>
                <h1>Emisión electrónica</h1>
                <p className="muted">{client.name} · CUIT {client.cuit} · {client.condition}. Acá se habilita al cliente en ARCA. Todavía no se emiten comprobantes.</p>
            </div>
            <IssuerSetup clientId={id} representative={certificateCuit()} initial={issuers} canEdit={canEdit}
                letters={condition === VAT_CONDITION_RI ? "A y B" : condition === null ? "A, B o C" : "C"} />
        </div>
    );
}
