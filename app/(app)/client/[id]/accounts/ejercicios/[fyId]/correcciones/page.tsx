import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadAdjustments } from "@/lib/eecc/adjustments-service";
import { AdjustmentsEditor } from "./adjustments-editor";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** EECC E7a: hoja de correcciones del auditor (asientos de ajuste propuestos, aceptados o rechazados). */
export default async function AdjustmentsPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const view = await prisma.$transaction((tx) => loadAdjustments(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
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
            <h1>Correcciones del auditor</h1>
            <p className="muted">{clientName} · {fy.name}, cierre al {dmy(fy.endDate)}. Cada corrección es un asiento de ajuste propuesto con su motivo. Al aceptarla se registra en el libro diario a la fecha de cierre; al rechazarla queda el motivo. Mientras haya correcciones propuestas sin resolver, los estados no se pueden marcar como revisados ni emitir.</p>
            <AdjustmentsEditor clientId={id} view={view} canEdit={canEdit} />
        </div>
    );
}
