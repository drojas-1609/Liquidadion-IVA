import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadInvestments } from "@/lib/eecc/investments-service";
import { InvestmentsEditor } from "./investments-editor";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Inversiones del ejercicio: tenencia a la cotización de cierre y asiento de valuación contra resultados por tenencia. */
export default async function InvestmentsPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const view = await prisma.$transaction((tx) => loadInvestments(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
            return { clientName: client.name, view, canEdit: roleAllows(ROLES_UPDATE, role) };
        } catch (e) {
            if (e instanceof NotFoundError) return null;
            throw e;
        }
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    if (!guard.data) notFound();
    const { clientName, view, canEdit } = guard.data;
    const fy = view.fiscalYear;
    return (
        <div className="container">
            <Link href={`/client/${id}/accounts/ejercicios/${fy.id}`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; {fy.name}</Link>
            <h1>Inversiones</h1>
            <p className="muted">{clientName} · {fy.name}, del {dmy(fy.startDate)} al {dmy(fy.endDate)}. La tenencia al cierre sale de la planilla del cliente con la cotización de cierre (cantidad × cotización, por el tipo de cambio si está en moneda extranjera). El asiento lleva cada cuenta de inversiones a ese valor contra la cuenta de resultados financieros y por tenencia, en el libro histórico al cierre. El ajuste por inflación no reexpresa las inversiones no monetarias (fondos, títulos: ya están a valores de cierre) y pasa la diferencia al mismo resultado; los plazos fijos en pesos son monetarios.</p>
            <InvestmentsEditor key={`${view.saved?.computedAt ?? "none"}|${view.source?.importedAt ?? "none"}`} clientId={id} view={view} canEdit={canEdit} />
        </div>
    );
}
