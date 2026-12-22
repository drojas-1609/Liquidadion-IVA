import prisma from "@/lib/prisma";
import { supplierAccountCuit } from "@/lib/supplier-purchase-account";
import { purchaseText } from "@/lib/account-rules";
import { PURCHASE_SOURCE_LABEL, resolvePurchaseAccount } from "@/lib/accounting/book-accounts";
import { arcaActivitiesOf } from "@/lib/counterparty-profile";
import { PurchaseAccountForm } from "../../../_components/purchase-account-form";
import { InvoiceNoteForm } from "../../../_components/invoice-note-form";
import { guardPage } from "@/lib/auth/authz";
import { loadInvoiceEditContext } from "@/lib/invoice-form-context";
import { AccessNotice } from "@/app/_components/access-notice";
import { InvoiceEditUnavailable, InvoiceForm } from "../../../_components/invoice-form";
import { PeriodClosedNotice } from "../../../_components/period-closed-notice";
import { ImportedInvoiceForm } from "../../../_components/imported-invoice-form";

export const dynamic = "force-dynamic";

// Edición de compra: OWNER / ADMIN / ACCOUNTANT / OPERATOR (ROLES_UPDATE). VIEWER ve el aviso
// de permisos; organización, cliente, período, categoría o comprobante que no
// coinciden -> 404. Fila propia no editable -> aviso estable, sin formulario.
export default async function EditPurchasePage({
    params,
}: {
    params: Promise<{ id: string; periodId: string; invoiceId: string }>;
}) {
    const { id, periodId, invoiceId } = await params;

    const guard = await guardPage(() => loadInvoiceEditContext(id, periodId, invoiceId, "PURCHASES"));
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { edit, periodClosed, ...form } = guard.data;
    // Período cerrado: aviso en lugar del formulario (la API rechaza igual).
    if (periodClosed) return <PeriodClosedNotice clientId={id} periodId={periodId} />;

    const purchase = await prisma.invoice.findFirst({
        where: { id: invoiceId, periodId, category: "PURCHASES", period: { clientId: id } },
        select: { organizationId: true, purchaseAccount: true, workNote: true, updatedAt: true, counterpartyDocType: true, counterpartyDocNumber: true },
    });
    const supplierCuit = purchase && supplierAccountCuit(purchase.counterpartyDocType, purchase.counterpartyDocNumber ?? null);
    const rule = purchase && supplierCuit ? await prisma.supplierPurchaseAccount.findUnique({
        where: { organizationId_clientId_supplierCuit: { organizationId: purchase.organizationId, clientId: id, supplierCuit } },
        select: { account: true },
    }) : null;
    const client = purchase && { organizationId: purchase.organizationId, clientId: id };
    const [plan, clientRules, record, provider] = client ? await Promise.all([
        prisma.chartAccount.findMany({ where: { ...client, imputable: true, active: true }, select: { code: true, name: true, role: true }, orderBy: { code: "asc" } }),
        prisma.clientAccountRule.findMany({ where: client, select: { category: true, activityPrefix: true, field: true, accountCode: true } }),
        purchase.counterpartyDocType !== null && purchase.counterpartyDocNumber
            ? prisma.clientCounterparty.findFirst({ where: { ...client, docType: purchase.counterpartyDocType, docNumber: purchase.counterpartyDocNumber }, select: { arcaActivities: true } })
            : null,
        supplierCuit ? prisma.clientIibbProvider.findFirst({ where: { ...client, cuit: supplierCuit }, select: { id: true } }) : null,
    ]) : [[], [], null, null];
    // La cuenta que usaría el libro si el comprobante no tuviera una propia.
    const auto = resolvePurchaseAccount({ invoiceText: null, supplierText: rule?.account ?? null, activities: arcaActivitiesOf(record?.arcaActivities), clientRules, provider: provider !== null, accounts: plan });
    const autoAccount = plan.find((a) => a.code === auto.code);
    const automatic = autoAccount ? `${purchaseText(autoAccount)} (${PURCHASE_SOURCE_LABEL[auto.source].toLowerCase()})` : null;
    const noteForm = purchase && <InvoiceNoteForm key={`note-${purchase.updatedAt.toISOString()}`} periodId={periodId} invoiceId={invoiceId} updatedAt={purchase.updatedAt.toISOString()} current={purchase.workNote} />;
    const accountForm = purchase && <PurchaseAccountForm key={`account-${invoiceId}-${purchase.updatedAt.toISOString()}`} periodId={periodId} invoiceId={invoiceId} updatedAt={purchase.updatedAt.toISOString()} canSaveRule={supplierCuit !== null} current={purchase.purchaseAccount} automatic={automatic} accounts={plan.map((a) => ({ code: a.code, name: a.name }))} />;

    if (edit.status === "IMPORTED") {
        if (!purchase) throw new Error("Compra no disponible");
        const scope = { organizationId: purchase.organizationId, periodId, invoiceId };
        const [tax, jurisdictions] = await Promise.all([
            prisma.taxRecord.findFirst({ where: { ...scope, type: "PERCEPCION IIBB" },
                select: { jurisdictionCode: true, updatedAt: true, fromInvoice: true, importSource: true, review: true } }),
            prisma.clientJurisdiction.findMany({ where: { organizationId: scope.organizationId, clientId: id },
                select: { jurisdictionCode: true, isHeadquarters: true }, orderBy: { jurisdictionCode: "asc" } }),
        ]);
        const iibb = {
            codes: jurisdictions.map(j => j.jurisdictionCode),
            current: tax?.jurisdictionCode ?? "",
            version: tax?.updatedAt.toISOString() ?? null,
            locked: !!tax && (!tax.fromInvoice || !!tax.importSource || tax.review === "REPORTED"),
        };
        // Importado: formulario detallado (todas las alícuotas e importes); key con el token para remontar tras recargar.
        return <>{noteForm}{accountForm}<ImportedInvoiceForm key={`detail-${invoiceId}-${edit.detail.updatedAt}`} clientId={id} periodId={periodId} clientName={form.clientName} period={form.period} detail={edit.detail} iibb={iibb} /></>;
    }
    if (edit.status === "NOT_EDITABLE") {
        return <InvoiceEditUnavailable direction="PURCHASES" clientId={id} periodId={periodId} clientName={form.clientName} period={form.period} message={edit.message} />;
    }
    // key: un updatedAt nuevo (p. ej. tras "Recargar datos") remonta el formulario con los datos actuales.
    return <>{noteForm}{accountForm}<InvoiceForm key={`manual-${invoiceId}-${edit.form.updatedAt}`} direction="PURCHASES" clientId={id} periodId={periodId} {...form} edit={edit.form} /></>;
}
