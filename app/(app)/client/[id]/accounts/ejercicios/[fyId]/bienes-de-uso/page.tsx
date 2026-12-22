import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { listFixedAssets, loadDepreciation } from "@/lib/eecc/fixed-assets-service";
import { FixedAssetsEditor } from "./fixed-assets-editor";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Bienes de uso e intangibles del ejercicio: registro de bienes, Anexos I y II y asiento de amortizaciones. */
export default async function FixedAssetsPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const [view, list] = await prisma.$transaction(async (tx) => [await loadDepreciation(tx, { organizationId, clientId: id }, fyId), await listFixedAssets(tx, { organizationId, clientId: id })] as const, { timeout: 30_000, maxWait: 5_000 });
            return { clientName: client.name, view, list, canEdit: roleAllows(ROLES_UPDATE, role) };
        } catch (e) {
            if (e instanceof NotFoundError) return null;
            throw e;
        }
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    if (!guard.data) notFound();
    const { clientName, view, list, canEdit } = guard.data;
    const fy = view.fiscalYear;
    return (
        <div className="container">
            <Link href={`/client/${id}/accounts/ejercicios/${fy.id}`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; {fy.name}</Link>
            <h1>Bienes de uso e intangibles</h1>
            <p className="muted">{clientName} · {fy.name}, del {dmy(fy.startDate)} al {dmy(fy.endDate)}. Amortización lineal por la vida útil, con año completo en el ejercicio de alta y nada en el de baja. El asiento va al libro histórico al cierre; el ajuste por inflación lo reexpresa desde el mes de alta de cada bien.</p>
            <FixedAssetsEditor key={`${view.saved?.computedAt ?? "none"}|${list.assets.length}`} clientId={id} view={view} list={list} canEdit={canEdit} />
        </div>
    );
}
