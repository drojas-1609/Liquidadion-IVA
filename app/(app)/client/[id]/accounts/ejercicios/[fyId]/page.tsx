import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_PERIOD_REOPEN, ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { listReopenings } from "@/lib/accounting/fiscal-year-reopen";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { listFiscalYears, loadOpeningLines } from "@/lib/accounting/fiscal-years";
import { OpeningEditor, type EditorLine } from "./opening-editor";
import { CloseYearButton } from "./close-year";
import { ReopenYearButton, ReopeningHistory } from "./reopen-year";

const STATUS_LABEL: Record<string, string> = { OPEN: "Abierto", CLOSING: "En cierre", CLOSED: "Cerrado", ISSUED: "Estados contables emitidos" };

export const dynamic = "force-dynamic";
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Ejercicio contable: apertura a valores históricos y apertura ajustada por inflación (libro aparte). */
export default async function FiscalYearPage({ params }: { params: Promise<{ id: string; fyId: string }> }) {
    const { id, fyId } = await params;
    if (!/^[a-z0-9]{10,40}$/.test(fyId)) notFound();
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const scope = { organizationId, clientId: id };
        const fy = (await listFiscalYears(prisma, scope)).find((y) => y.id === fyId);
        if (!fy) return null;
        const [accounts, historic, adjusted, signer, reopenings] = await Promise.all([
            prisma.chartAccount.findMany({ where: { organizationId, clientId: id, imputable: true, active: true, OR: [{ code: { startsWith: "1." } }, { code: { startsWith: "2." } }, { code: { startsWith: "3." } }] }, select: { code: true, name: true, role: true }, orderBy: { code: "asc" } }),
            loadOpeningLines(prisma, scope, fyId, "HISTORIC"),
            loadOpeningLines(prisma, scope, fyId, "ADJUSTED"),
            prisma.fiscalYear.findFirst({ where: { id: fyId, organizationId, clientId: id }, select: { auditor: { select: { fullName: true, email: true } } } }),
            listReopenings(prisma, scope, fyId),
        ]);
        const toEditor = (ls: typeof historic): EditorLine[] => ls.map((l) => ({ accountCode: l.accountCode, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2), cuit: l.cuit, name: l.name }));
        return { clientName: client.name, fy, accounts, historic: toEditor(historic), adjusted: toEditor(adjusted), canEdit: roleAllows(ROLES_UPDATE, role), canReopen: roleAllows(ROLES_PERIOD_REOPEN, role),
            auditor: signer?.auditor ? { name: signer.auditor.fullName, hasEmail: Boolean(signer.auditor.email) } : null, reopenings };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    if (!guard.data) notFound();
    const { clientName, fy, accounts, historic, adjusted, canEdit, canReopen, auditor, reopenings } = guard.data;
    return (
        <div className="container">
            <Link href={`/client/${id}/accounts/ejercicios`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Ejercicios contables</Link>
            <h1>{fy.name}</h1>
            <p><span className="badge">{STATUS_LABEL[fy.status] ?? fy.status}</span></p>
            {fy.status === "OPEN" || fy.status === "CLOSING"
                ? (canEdit && <CloseYearButton clientId={id} fiscalYearId={fy.id} name={fy.name} />)
                : <>
                    <p className="hint">{fy.status === "ISSUED" ? "Estados contables emitidos: el ejercicio no se reabre." : "Ejercicio cerrado: sus fechas no admiten asientos nuevos, cambios ni bajas."}</p>
                    {fy.status === "CLOSED" && canReopen && <ReopenYearButton clientId={id} fiscalYearId={fy.id} name={fy.name} auditor={auditor} />}
                </>}
            <p className="muted">Contador firmante: {auditor ? auditor.name : <>sin asignar (<Link href={`/client/${id}/eecc?fy=${fy.id}`}>asignarlo en Datos para EECC</Link>)</>}</p>
            <ReopeningHistory clientId={id} fiscalYearId={fy.id} rows={reopenings} canRetry={canReopen} />
            <p className="muted">{clientName} · del {dmy(fy.startDate)} al {dmy(fy.endDate)}. La apertura lleva los saldos de activo, pasivo y patrimonio neto al inicio del ejercicio; Proveedores y Deudores se pueden detallar por ficha (CUIT) para que los pagos y cobros los cancelen.</p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/bienes-de-uso`}>Bienes de uso e intangibles (Anexos I y II, amortizaciones y asiento) &rarr;</Link></p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/bienes-de-cambio`}>Bienes de cambio (recuento al cierre, Anexo III y costo de ventas) &rarr;</Link></p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/inversiones`}>Inversiones (tenencia a la cotización de cierre y resultado por tenencia) &rarr;</Link></p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/axi`}>Ajuste por inflación del ejercicio (papel de trabajo y asiento) &rarr;</Link></p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/correcciones`}>Correcciones del auditor (asientos de ajuste propuestos, aceptados o rechazados) &rarr;</Link></p>
            <p><Link href={`/client/${id}/accounts/ejercicios/${fy.id}/estados`}>Estados contables (situación patrimonial, resultados, evolución del patrimonio neto, anexos, notas, comparativo y controles) &rarr;</Link></p>
            <OpeningEditor clientId={id} fiscalYearId={fy.id} ledger="HISTORIC" title="Apertura a valores históricos" entry={fy.openings.HISTORIC ?? null} accounts={accounts} initial={historic} canEdit={canEdit && (fy.status === "OPEN" || fy.status === "CLOSING")} />
            <OpeningEditor clientId={id} fiscalYearId={fy.id} ledger="ADJUSTED" title="Apertura ajustada por inflación (AXI) · libro ajustado" entry={fy.openings.ADJUSTED ?? null} accounts={accounts} initial={adjusted} canEdit={canEdit && (fy.status === "OPEN" || fy.status === "CLOSING")} canCopyHistoric={historic.length > 0} />
        </div>
    );
}
