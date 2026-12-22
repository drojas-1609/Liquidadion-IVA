import Link from "next/link";
import prisma from "@/lib/prisma";
import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    clientScopeWhere,
    guardPage,
} from "@/lib/auth/authz";
import { ROLES_CREATE, ROLES_READ, ROLES_UPDATE, ROLES_CLIENT_CREATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { CompleteAllArca } from "./_components/complete-all-arca";

export const dynamic = "force-dynamic";

export default async function ClientsPage() {
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId } = await resolveActiveOrganization(profileId);
        const access = await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        // Sólo los clientes del alcance de la persona.
        const clients = await prisma.client.findMany({
            where: clientScopeWhere(access),
            orderBy: { name: "asc" },
        });
        const canCreate =
            roleAllows(ROLES_CLIENT_CREATE, access.role) && access.modules.includes("CLIENTS") && access.clientScope === "ALL";
        // Mismos permisos que «Completar datos desde ARCA» de cada cliente (arca-sync + canLookupArcaPadron).
        const canComplete = roleAllows(ROLES_UPDATE, access.role) && roleAllows(ROLES_CREATE, access.role) && access.modules.includes("IVA") && access.modules.includes("ARCA_PADRON");
        const withRecords = canComplete
            ? new Set((await prisma.clientCounterparty.findMany({ where: { organizationId, docType: 80, clientId: { in: clients.map((c) => c.id) } }, distinct: ["clientId"], select: { clientId: true } })).map((r) => r.clientId))
            : new Set<string>();
        return { clients, canCreate, toComplete: clients.filter((c) => withRecords.has(c.id)).map((c) => ({ id: c.id, name: c.name })) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clients, canCreate, toComplete } = guard.data;

    return (
        <div className="container">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "var(--spacing-lg)", flexWrap: "wrap", gap: "var(--spacing-md)" }}>
                <div>
                    <h1>Clientes</h1>
                    <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>Gestiona tus clientes y sus liquidaciones de IVA e IIBB.</p>
                </div>
                {canCreate && (
                    <div style={{ display: "flex", gap: "var(--spacing-sm)" }}>
                        <Link href="/clients/new" className="btn btn-primary">
                            + Nuevo Cliente
                        </Link>
                    </div>
                )}
            </div>

            {toComplete.length > 0 && <CompleteAllArca clients={toComplete} />}

            <div className="card" style={{ padding: 0, overflow: "hidden" }}>
                <table className="table">
                    <thead>
                        <tr>
                            <th>Nombre</th>
                            <th>CUIT</th>
                            <th>Condición</th>
                            <th>Acciones</th>
                        </tr>
                    </thead>
                    <tbody>
                        {clients.length === 0 ? (
                            <tr>
                                <td colSpan={4} style={{ textAlign: "center", padding: "var(--spacing-xl)" }}>
                                    <div style={{ color: "var(--secondary)", marginBottom: "var(--spacing-md)" }}>
                                        {canCreate ? "No hay clientes registrados aún." : "No tenés clientes asignados."}
                                    </div>
                                    {canCreate && (
                                        <div style={{ display: "flex", justifyContent: "center", gap: "var(--spacing-md)" }}>
                                            <Link href="/clients/new" className="btn btn-primary">
                                                Crear Nuevo Cliente
                                            </Link>
                                        </div>
                                    )}
                                </td>
                            </tr>
                        ) : (
                            clients.map((client) => (
                                <tr key={client.id}>
                                    <td style={{ fontWeight: 500 }}>{client.name}</td>
                                    <td>{client.cuit}</td>
                                    <td>
                                        <span className="badge">{client.condition}</span>
                                    </td>
                                    <td>
                                        <Link href={`/client/${client.id}/dashboard`} className="btn btn-secondary" style={{ padding: "0.25rem 0.75rem", fontSize: "0.875rem" }}>
                                            Gestionar Liquidación
                                        </Link>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
