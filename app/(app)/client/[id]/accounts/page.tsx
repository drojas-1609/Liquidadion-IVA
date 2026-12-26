import { FinancialLinks } from "./financial-links";
import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { CHART_MODEL_LABEL, OWNER_ACCOUNT, SAVINGS_ACCOUNT, suggestedChartModel, type ChartModel } from "@/lib/accounting/chart-models";
import { isOwnerAccount } from "@/lib/income-tax/inflation-books";
import { isHumanCuit } from "@/lib/income-tax/types";
import { idcbComputablePercent, type MipymeCategory } from "@/lib/accounting/profile";
import { AccountingProfileForm } from "./accounting-profile-form";
import { ChartEditor } from "./chart-editor";
import { ChartImport } from "./chart-import";

export const dynamic = "force-dynamic";

export default async function AccountsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const client = await prisma.client.findFirst({
            where: { id, organizationId },
            select: {
                id: true, name: true, cuit: true, chartModel: true, mipymeCategory: true, mipymeManufacturing: true, mipymeValidUntil: true,
                activities: { select: { nomenclator: true, code: true }, orderBy: { createdAt: "asc" } },
                chartAccounts: { select: { id: true, code: true, name: true, imputable: true, active: true, role: true, legacyCode: true }, orderBy: { code: "asc" } },
            },
        });
        if (!client) throw new NotFoundError();
        // Movimientos del libro diario por cuenta (para ofrecer pasarlos a la primera subcuenta).
        const moves = client.chartAccounts.length
            ? await prisma.journalLine.groupBy({ by: ["accountId"], where: { organizationId, account: { clientId: id } }, _count: { _all: true } })
            : [];
        const movesBy = new Map(moves.map((m) => [m.accountId, m._count._all]));
        const accounts = client.chartAccounts.map((a) => ({ ...a, movements: movesBy.get(a.id) ?? 0 }));
        const links=await prisma.financialAccount.findMany({
            where:{organizationId,clientId:id,kind:{in:["BANK","WALLET"]}},
            select:{id:true,format:true,label:true,accountRef:true,chartAccountCode:true,bankKey:true,currency:true,accountType:true,updatedAt:true,_count:{select:{statements:true}}},
            orderBy:{label:"asc"}
        });
        return { links:links.map(({updatedAt,_count,...l})=>({...l,version:updatedAt.toISOString(),hasStatements:!!_count.statements})), client, accounts, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, accounts, canEdit } = guard.data;
    const until = client.mipymeValidUntil ? client.mipymeValidUntil.toISOString().slice(0, 10) : null;
    const today = new Date().toISOString().slice(0, 10);
    const idcb = idcbComputablePercent({ mipymeCategory: client.mipymeCategory as MipymeCategory | null, mipymeManufacturing: client.mipymeManufacturing, mipymeValidUntil: until }, today);
    const suggested = suggestedChartModel(client.activities.find((a) => a.nomenclator === "ARCA")?.code ?? null);

    const missing = [
        ...(accounts.some((a) => a.code === "1.01") && !accounts.some((a) => a.code === SAVINGS_ACCOUNT.code || /cajas? de ahorro/i.test(a.name)) ? [SAVINGS_ACCOUNT] : []),
        // Retiros y aportes de la empresa unipersonal, para el ajuste por inflación de Ganancias.
        ...(isHumanCuit(client.cuit) && accounts.some((a) => a.code === "3.01") && !accounts.some((a) => a.code === OWNER_ACCOUNT.code || (a.code.startsWith("3.") && isOwnerAccount(a.name))) ? [OWNER_ACCOUNT] : []),
    ];

    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Plan de cuentas · {client.name}</h1>
                    <p className="subtitle">
                        {client.chartModel ? `Modelo aplicado: ${CHART_MODEL_LABEL[client.chartModel as ChartModel]}.` : "Todavía no tiene plan de cuentas."}
                        {" "}Impuesto a los débitos y créditos computable en Ganancias hoy: <strong>{idcb.percent} %</strong> ({idcb.reason}).
                    </p>
                    {client.chartAccounts.length > 0 && (
                        <p className="text-sm">Exportar el plan: <a href={`/api/clients/${id}/accounts/export?format=xlsx`}>Excel</a> · <a href={`/api/clients/${id}/accounts/export?format=pdf`}>PDF</a></p>
                    )}
                </div>
            </header>
            <AccountingProfileForm
                clientId={id}
                canEdit={canEdit}
                hasAccounts={client.chartAccounts.length > 0}
                suggested={suggested}
                initial={{ mipymeCategory: client.mipymeCategory ?? "", mipymeManufacturing: client.mipymeManufacturing, mipymeValidUntil: until ?? "" }}
            />
            {!!accounts.length&&<FinancialLinks clientId={id}
                missing={missing} links={guard.data.links} canEdit={canEdit}
                options={accounts.filter(a=>a.active&&a.imputable&&a.code.startsWith("1.01.")).map(a=>({code:a.code,name:a.name}))}/>}
            {canEdit && <ChartImport clientId={id} hasAccounts={client.chartAccounts.length > 0} />}
            {client.chartAccounts.length > 0 && <ChartEditor clientId={id} canEdit={canEdit} accounts={accounts} />}
        </div>
    );
}
