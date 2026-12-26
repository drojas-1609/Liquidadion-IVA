import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadAssetRegister } from "@/lib/eecc/fixed-assets-service";
import { AssetRegisterView } from "./asset-register";

export const dynamic = "force-dynamic";

/** Bienes de uso del cliente: altas y bajas con su factura, y amortización año por año. No depende de un ejercicio. */
export default async function AssetsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const register = await prisma.$transaction((tx) => loadAssetRegister(tx, { organizationId, clientId: id }), { timeout: 30_000, maxWait: 5_000 });
        return { clientName: client.name, register, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, register, canEdit } = guard.data;
    return (
        <div className="container stack">
            <h1>Bienes de uso</h1>
            <p>{clientName}. Lo que cargás acá lo usan los estados contables y Ganancias. {!register.person && <>Los anexos y el asiento de amortizaciones están en cada <Link href={`/client/${id}/accounts/ejercicios`}>ejercicio contable</Link>.</>}</p>
            {register.accounts.length === 0
                ? <section className="card"><p>Para dar de alta bienes hace falta el plan de cuentas del cliente. <Link href={`/client/${id}/accounts`}>Ir a «Plan de cuentas»</Link></p></section>
                : <AssetRegisterView clientId={id} register={register} canEdit={canEdit} />}
        </div>
    );
}
