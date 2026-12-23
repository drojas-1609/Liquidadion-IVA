import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { obligations } from "@/lib/accounting/receipts";
import { pendingDues } from "@/lib/tax-due";
import { ReceiptPanel } from "../receipt-panel";
import { TaxPaymentForm } from "./tax-payment-form";

export const dynamic = "force-dynamic";

/** Pagos de IVA e Ingresos Brutos: comprobantes, débitos del extracto y asiento del pago. */
export default async function TaxPaymentsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const scope = { organizationId, clientId: id };
        const [periods, accounts, debts, dues] = await Promise.all([
            prisma.period.findMany({ where: scope, select: { id: true, month: true, year: true }, orderBy: [{ year: "desc" }, { month: "desc" }] }),
            prisma.chartAccount.findMany({ where: { ...scope, imputable: true, active: true, code: { startsWith: "1.01." } }, select: { id: true, code: true, name: true, role: true }, orderBy: { code: "asc" } }),
            obligations(prisma, scope, ["VAT_POSITION", "IIBB_POSITION"]),
            pendingDues(organizationId, { id }),
        ]);
        return { clientName: client.name, periods, accounts, debts, uploads: dues.flatMap((d) => d.uploads.map((u) => ({ ...u, periodId: d.periodId, tax: d.tax }))), canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, periods, accounts, debts, uploads, canEdit } = guard.data;
    const payAccounts = accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, role: a.role }));
    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Pago de IVA e Ingresos Brutos</h1>
                    <p className="subtitle">{clientName}. Al registrar un pago se genera su asiento en el <Link href={`/client/${id}/journal`}>libro diario</Link>.</p>
                </div>
            </header>
            <ReceiptPanel clientId={id} debts={debts} periods={periods.map((p) => ({ id: p.id, label: `${String(p.month).padStart(2, "0")}/${p.year}` }))} accounts={payAccounts} canEdit={canEdit} uploads={uploads} />
            {canEdit && <TaxPaymentForm clientId={id} payAccounts={payAccounts} />}
        </div>
    );
}
