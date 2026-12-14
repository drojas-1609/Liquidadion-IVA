import Link from "next/link";
import prisma from "@/lib/prisma";
import { guardPage, requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole } from "@/lib/auth/authz";
import { ROLES_CONFIG, ROLES_READ, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { listAuditors } from "@/lib/eecc/auditors";
import { RecordList } from "@/app/(app)/client/[id]/eecc/eecc-forms";

export const dynamic = "force-dynamic";

// Configuración → Contadores que firman: datos del contador del estudio para
// el informe del auditor. Lo ven todos; lo modifican propietario y administración.
export default async function AuditorsSettingsPage() {
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId } = await resolveActiveOrganization(profileId);
        const { role } = await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        return { auditors: await listAuditors(prisma, organizationId), canEdit: roleAllows(ROLES_CONFIG, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { auditors, canEdit } = guard.data;
    return (
        <div className="container" style={{ maxWidth: "1000px" }}>
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href="/settings" style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                    &larr; Volver a Configuración
                </Link>
                <h1>Contadores que firman</h1>
                <p className="muted">Se imprimen al pie del informe del auditor tal como los cargues. Para dejar de usar a alguien, desmarcá «Activo».</p>
            </div>
            <RecordList formId="auditors" title="Contadores del estudio" baseUrl="/api/organization/auditors" canEdit={canEdit} allowDelete={false}
                empty="Todavía no hay contadores cargados."
                rows={auditors.map((a) => ({ ...a, email: a.email ?? "" }))}
                columns={[{ label: "Nombre", field: "fullName" }, { label: "Título", field: "title" }, { label: "Matrícula", field: "registration" }, { label: "CUIT", field: "cuit" }, { label: "Correo", field: "email" }, { label: "Activo", field: "active", bool: true }]}
                fields={[
                    { name: "fullName", label: "Nombre y apellido", type: "text", required: true, width: 260 },
                    { name: "title", label: "Título (como se imprime)", type: "text", required: true, width: 260, placeholder: "Contador Público (U.N.)" },
                    { name: "registration", label: "Matrícula (como se imprime)", type: "text", required: true, width: 300, placeholder: "C.P.C.E.S.C. – Mat. T° I F° 1" },
                    { name: "cuit", label: "CUIT", type: "text", required: true, width: 140 },
                    { name: "email", label: "Correo (recibe el aviso si se reabre un ejercicio que firma)", type: "text", width: 300 },
                    { name: "active", label: "Activo", type: "checkbox", defaultValue: true },
                ]} />
        </div>
    );
}
