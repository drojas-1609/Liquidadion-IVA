import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadInventory } from "@/lib/eecc/inventory-service";
import { InventoryEditor } from "./inventory-editor";

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Bienes de cambio del ejercicio: recuento al cierre, Anexo III y asiento de existencia final contra el costo de ventas. */
export default async function InventoryPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        try {
            const view = await prisma.$transaction((tx) => loadInventory(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 });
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
            <h1>Bienes de cambio</h1>
            <p className="muted">{clientName} · {fy.name}, del {dmy(fy.startDate)} al {dmy(fy.endDate)}. La existencia final sale del recuento del cliente al cierre, valuado al costo de la última compra (cantidad × costo unitario). El asiento lleva cada cuenta de bienes de cambio a ese valor contra el costo de las mercaderías vendidas, en el libro histórico al cierre. El ajuste por inflación no reexpresa esas cuentas (ya están a valores de cierre) y pasa la diferencia al costo.</p>
            <InventoryEditor key={`${view.saved?.computedAt ?? "none"}|${view.source?.importedAt ?? "none"}`} clientId={id} view={view} canEdit={canEdit} />
        </div>
    );
}
