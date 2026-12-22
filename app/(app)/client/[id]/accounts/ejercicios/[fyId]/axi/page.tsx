import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadAxi } from "@/lib/eecc/axi-service";
import { AxiEditor } from "./axi-editor";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Ajuste por inflación del ejercicio (RT 54): papel de trabajo y asiento propuesto en el libro ajustado. */
export default async function AxiPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const view = await prisma.$transaction((tx) => loadAxi(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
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
            <h1>Ajuste por inflación</h1>
            <p className="muted">{clientName} · {fy.name}, del {dmy(fy.startDate)} al {dmy(fy.endDate)}. Método integral de la RT 54 con el índice FACPCE: las partidas no monetarias se reexpresan desde su mes de origen; el RECPAM surge por diferencia y se controla contra el calculado por partidas monetarias. El asiento va al libro ajustado y se puede volver a registrar mientras el ejercicio no esté cerrado.</p>
            <AxiEditor key={`${view.saved?.computedAt ?? "none"}|${fy.recpamTolerance}`} clientId={id} view={view} canEdit={canEdit && view.editable} />
        </div>
    );
}
