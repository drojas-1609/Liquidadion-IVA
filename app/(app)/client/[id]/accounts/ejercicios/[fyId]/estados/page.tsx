import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadStatements } from "@/lib/eecc/statements-service";
import { StatementsView } from "./statements-view";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Estados básicos del ejercicio: situación patrimonial, resultados, notas de composición y de RFyT, comparativo y controles. */
export default async function StatementsPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const view = await prisma.$transaction((tx) => loadStatements(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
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
            <h1>Estados contables</h1>
            <p className="muted">{clientName} · {fy.name}, del {dmy(fy.startDate)} al {dmy(fy.endDate)}. Situación patrimonial y resultados en moneda homogénea, desde el libro ajustado (apertura ajustada, movimientos del ejercicio y asiento de ajuste por inflación) y la clasificación de cada cuenta en el plan. Las cifras del ejercicio anterior se reexpresan con los índices FACPCE. El PDF para la firma se arma en la etapa siguiente.</p>
            <StatementsView key={`${view.comparative.record?.importedAt ?? "none"}|${view.comparative.record?.status ?? ""}`} clientId={id} view={view} canEdit={canEdit} />
        </div>
    );
}
