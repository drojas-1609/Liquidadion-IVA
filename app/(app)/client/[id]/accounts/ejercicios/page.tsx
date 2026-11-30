import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { listFiscalYears } from "@/lib/accounting/fiscal-years";
import { NewFiscalYear } from "./new-fiscal-year";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/**
 * Contabilidad → Ejercicios contables: ejercicios del cliente (el primero puede
 * ser irregular) y sus asientos de apertura a valores históricos y ajustados
 * por inflación.
 */
export default async function FiscalYearsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        return { clientName: client.name, years: await listFiscalYears(prisma, { organizationId, clientId: id }), canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, years, canEdit } = guard.data;
    return (
        <div className="container">
            <h1>Ejercicios contables</h1>
            <p className="muted">{clientName} · cada ejercicio tiene su asiento de apertura con los saldos al inicio: a valores históricos y, en un libro aparte, ajustados por inflación (del balance ajustado anterior). Sirve para empresas que vienen de otro estudio o sistema y para sociedades nuevas con primer ejercicio irregular.</p>
            {canEdit && <NewFiscalYear clientId={id} />}
            {years.length === 0 ? <p className="muted" style={{ marginTop: "var(--spacing-lg)" }}>Todavía no hay ejercicios.</p> : (
                <table className="table" style={{ marginTop: "var(--spacing-lg)" }}>
                    <thead><tr><th>Ejercicio</th><th>Desde</th><th>Hasta</th><th>Apertura histórica</th><th>Apertura ajustada (AXI)</th></tr></thead>
                    <tbody>
                        {years.map((y) => (
                            <tr key={y.id}>
                                <td><Link href={`/client/${id}/accounts/ejercicios/${y.id}`}>{y.name}</Link></td>
                                <td>{dmy(y.startDate)}</td>
                                <td>{dmy(y.endDate)}</td>
                                <td>{y.openings.HISTORIC ? `Asiento N° ${y.openings.HISTORIC.number}` : <span className="muted">sin cargar</span>}</td>
                                <td>{y.openings.ADJUSTED ? `Asiento N° ${y.openings.ADJUSTED.number}` : <span className="muted">sin cargar</span>}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
