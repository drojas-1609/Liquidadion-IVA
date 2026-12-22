import Link from "next/link";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { attributesFromRow } from "@/lib/eecc/attributes";
import { AttributesEditor } from "./attributes-editor";

export const dynamic = "force-dynamic";

/**
 * Estados contables → Atributos del plan: a qué rubro, renglón y anexo va cada
 * cuenta imputable. La app los propone a partir del plan; el estudio los revisa.
 */
export default async function EeccPlanPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const [rows, partners, corporate] = await Promise.all([
            prisma.chartAccount.findMany({ where: { clientId: id, organizationId, imputable: true }, orderBy: { code: "asc" } }),
            prisma.clientPartner.findMany({ where: { clientId: id, organizationId }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true } }),
            prisma.clientCorporate.findFirst({ where: { clientId: id, organizationId }, select: { nonProfit: true } }),
        ]);
        const accounts = rows.map((r) => ({ id: r.id, code: r.code, name: r.name, active: r.active, attributes: attributesFromRow(r), partnerId: r.eeccPartnerId }));
        return { clientName: client.name, accounts, partners, nonProfit: corporate?.nonProfit ?? false, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, accounts, partners, nonProfit, canEdit } = guard.data;
    // Al cambiar lo guardado (guardar o completar con la sugerencia) el editor se vuelve a montar con lo nuevo.
    const version = createHash("sha256").update(JSON.stringify(accounts.map((a) => [a.attributes, a.partnerId]))).digest("hex").slice(0, 16);
    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/eecc`}>← Estados contables</Link></p>
                    <h1>Atributos del plan para los EECC · {clientName}</h1>
                    {nonProfit && <p className="text-sm"><strong>Entidad sin fines de lucro (modelo CENCyA 28):</strong> los rubros y renglones son los del estado de recursos y gastos. Cada cuenta de recursos lleva su tipo (fines generales, específicos, diversos o subsidios) y cada gasto ordinario su destino.</p>}
                    <p className="subtitle">Rubro del estado de situación patrimonial, plazo, si la partida es monetaria (para el ajuste por inflación), renglón del estado de resultados, función y naturaleza del gasto (Anexo IV), anexo, flujo de efectivo y partes relacionadas (con el socio de cada cuenta, para el Anexo V). «Completar con la sugerencia» sólo llena las cuentas sin rubro; nunca cambia lo ya cargado.</p>
                </div>
            </header>
            {accounts.length === 0
                ? <p className="muted">El cliente no tiene cuentas imputables. Armá el plan en <Link href={`/client/${id}/accounts`}>Plan de cuentas</Link>.</p>
                : <AttributesEditor key={`${version}-${nonProfit ? "esfl" : "fl"}`} clientId={id} accounts={accounts} partners={partners} canEdit={canEdit} nonProfit={nonProfit} />}
        </div>
    );
}
