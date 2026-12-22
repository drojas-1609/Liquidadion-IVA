import type { Workpaper } from "@/lib/iibb/cm-workpaper";
import { Position } from "./position";
import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_CREATE, ROLES_DELETE, ROLES_UPDATE, ROLES_PERIOD_CLOSE, ROLES_PERIOD_REOPEN, roleAllows } from "@/lib/auth/roles";
import { formatPeriodLabel } from "@/lib/period";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { computeLiquidation, type LiquidationResult } from "@/lib/liquidation-calc";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { MissingGlobalProrationCoefficientError } from "@/lib/invoice-model";
import { formatMoney } from "@/lib/format";
import { isPeriodClosed, periodStatusLabel, PERIOD_CLOSE_IIBB_NOTICE, PERIOD_CLOSE_SCOPE_NOTICE } from "@/lib/period-status";
import { PeriodActions } from "./period-actions";
import { PeriodStatusActions } from "./period-status-actions";
import { TurivaSetting } from "./turiva-setting";
import { CreditProrationSetting } from "./credit-proration-setting";
import { loadProrationSuggestion } from "@/lib/credit-proration-coefficient";
import type { CoefficientStatus, ProrationMode } from "@/lib/credit-proration-input";

export const dynamic = "force-dynamic";

export default async function PeriodDashboard({ params }: { params: Promise<{ id: string; periodId: string }> }) {
    const { id, periodId } = await params;

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requirePeriodAccess(profileId, periodId, ROLES_READ, {
            expectClientId: id,
        });
        // Sólo lo que muestra la pantalla: los totales salen de la base agregados
        // para el período COMPLETO (lib/liquidation-totals), sin cargar cada
        // comprobante (con 18.002 la carga completa respondía 500 en la Preview).
        const found = await prisma.period.findFirst({
            where: { id: periodId, organizationId },
            select: { cmDraft:true, client: { select: { iibbRegistration: true } }, id: true, month: true, year: true, status: true, updatedAt: true, vatSettings: { select: { turivaIncluded: true, creditProrationMode: true, globalCoefficient: true, globalCoefficientStatus: true } } },
        });
        if (!found) throw new NotFoundError();
        const liquidation = await loadPeriodLiquidationInput(prisma, { organizationId, periodId: found.id });
        if (!liquidation) throw new NotFoundError();
        const mode = found.vatSettings?.creditProrationMode;
        const s = mode === "GLOBAL" || mode === "DIRECT_AND_GLOBAL" ? await loadProrationSuggestion(prisma, { organizationId, periodId: found.id }) : null;
        const suggestion = s && {
            coefficient: s.coefficient?.toFixed(10) ?? null, taxed: s.taxed.toFixed(2), total: s.total.toFixed(2), from: s.from, to: s.to, notes: s.notes, lastMonth: s.lastMonth,
            annual: s.annual && { adjustment: s.annual.adjustment?.toFixed(2) ?? null, annualCredit: s.annual.annualCredit?.toFixed(2) ?? null, applied: s.annual.applied?.toFixed(2) ?? null, missing: s.annual.missing },
        };
        return { period: found, liquidation, role, suggestion };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { period, liquidation, role, suggestion } = guard.data;
    // Período cerrado: consulta y exportación; ninguna acción de modificación o
    // baja (la API las rechaza igual con 409 PERIOD_CLOSED).
    const closed = isPeriodClosed(period.status);
    const canDelete = roleAllows(ROLES_DELETE, role) && !closed;
    const hasMovements = liquidation.invoiceCount > 0 || liquidation.taxRecords.length > 0;

    // Inclusión en el Régimen TurIVA: sin PeriodVatSettings -> false. Al cliente
    // sólo llegan dos booleanos (nada de organización, rol ni configuración).
    // key: tras router.refresh() con otro valor del servidor, se reinicia el estado.
    const turivaIncluded = period.vatSettings?.turivaIncluded === true;
    const vs = period.vatSettings;
    const prorationMode = (vs?.creditProrationMode ?? "NONE") as ProrationMode;
    const coefficient = vs?.globalCoefficient ? vs.globalCoefficient.toString() : null;
    const turivaCard = (
        <>
            <TurivaSetting
                key={String(turivaIncluded)}
                periodId={period.id}
                turivaIncluded={turivaIncluded}
                canEdit={roleAllows(ROLES_UPDATE, role) && !closed}
            />
            <CreditProrationSetting
                key={`${prorationMode}|${coefficient}|${vs?.globalCoefficientStatus ?? ""}`}
                periodId={period.id}
                suggestion={suggestion}
                mode={prorationMode}
                coefficient={coefficient}
                status={(vs?.globalCoefficientStatus ?? null) as CoefficientStatus | null}
                canEdit={roleAllows(ROLES_UPDATE, role) && !closed}
            />
        </>
    );

    // Estado del período: etiqueta, cerrar / reabrir según rol y aviso de alcance.
    // Cerrar NO depende de que la liquidación sea calculable: también se ofrece
    // cuando falta el coeficiente de prorrateo global.
    const statusActions = (
        <PeriodStatusActions
            taxesHref={`/client/${id}/period/${periodId}/taxes`}
            periodId={period.id}
            periodLabel={formatPeriodLabel(period)}
            closed={closed}
            updatedAt={period.updatedAt.toISOString()}
            canClose={roleAllows(ROLES_PERIOD_CLOSE, role)}
            canReopen={roleAllows(ROLES_PERIOD_REOPEN, role)}
        />
    );
    const statusHeader = (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "var(--spacing-sm)" }}>
            {statusActions}
            {roleAllows(ROLES_CREATE, role) && !closed && (
                <Link href={`/client/${id}/period/${period.id}/import`} className="btn btn-secondary">
                    Importar Libro IVA Digital
                </Link>
            )}
            <PeriodActions
                clientId={id}
                periodId={period.id}
                periodLabel={formatPeriodLabel(period)}
                canDelete={canDelete}
                hasMovements={hasMovements}
            />
        </div>
    );
    const statusBadge = (
        <span
            data-period-status={period.status}
            style={{ fontSize: "0.875rem", padding: "2px 8px", borderRadius: "var(--radius-sm)", border: "1px solid var(--secondary)", marginLeft: "var(--spacing-sm)", verticalAlign: "middle" }}
        >
            {periodStatusLabel(period.status)}
        </span>
    );
    const closedNotice = closed ? (
        <div role="status" className="card" style={{ marginBottom: "var(--spacing-xl)" }}>
            <h3 style={{ fontSize: "1.125rem", marginBottom: "var(--spacing-sm)" }}>Período cerrado</h3>
            <p style={{ color: "var(--secondary)", marginBottom: "var(--spacing-sm)" }}>{PERIOD_CLOSE_SCOPE_NOTICE}</p>
            <p className="muted">{PERIOD_CLOSE_IIBB_NOTICE}</p>
        </div>
    ) : null;
    const manageText = closed ? "Ver" : "Gestionar";

    // Totales vía la única fuente de cálculo (lib/liquidation-calc).
    // Falla cerrada: con líneas sujetas a prorrateo global y sin coeficiente no
    // se muestra una liquidación parcial (sí la configuración TurIVA, que no
    // depende de la liquidación).
    let r: LiquidationResult;
    try {
        r = computeLiquidation(liquidation);
    } catch (err) {
        if (!(err instanceof MissingGlobalProrationCoefficientError)) throw err;
        return (
            <div className="container">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "var(--spacing-md)", flexWrap: "wrap", marginBottom: "var(--spacing-xl)" }}>
                    <h1>
                        Período {formatPeriodLabel(period)}
                        {statusBadge}
                    </h1>
                    {statusActions}
                </div>
                {closedNotice}
                <div role="alert" className="card" style={{ color: "var(--error)" }}>
                    {err.message}
                </div>
                {turivaCard}
            </div>
        );
    }
    const totalSales = r.sales.total;
    const totalSalesVAT = r.sales.vat;
    const totalPurchases = r.purchases.total;
    const totalPurchasesVAT = r.purchases.vat;
    // Mismo motor que la liquidación: a pagar, o el saldo a favor que corresponda.
    const toPay = r.iva.balanceToPay;
    const vatPosition = toPay.greaterThan(0) ? toPay : (r.iva.technicalBalanceInFavor.isZero() ? r.iva.freeBalanceInFavor : r.iva.technicalBalanceInFavor).negated();
    const vatPositionLabel = toPay.greaterThan(0) ? "A pagar" : !r.iva.technicalBalanceInFavor.isZero() ? (r.iva.freeBalanceInFavor.isZero() ? "Saldo técnico a favor" : `Saldo técnico a favor (más $${formatMoney(r.iva.freeBalanceInFavor.toFixed(2))} de libre disponibilidad)`) : r.iva.freeBalanceInFavor.isZero() ? "Sin saldo" : "Libre disponibilidad a favor";

    return (
        <div className="container">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "var(--spacing-md)", flexWrap: "wrap", marginBottom: "var(--spacing-xl)" }}>
                <div>
                    <Link href={`/client/${id}/dashboard`} style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                        &larr; Volver al Cliente
                    </Link>
                    <h1>
                        Período {formatPeriodLabel(period)}
                        {statusBadge}
                    </h1>
                </div>
                {statusHeader}
            </div>

            {closedNotice}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, max(300px, 40%)), 1fr))", gap: "var(--spacing-lg)", marginBottom: "var(--spacing-xl)" }}>
                {/* Sales Card */}
                <div className="card">
                    <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)", color: "var(--success)" }}>Ventas</h3>
                    <div style={{ fontSize: "2rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>
                        ${formatMoney(totalSales.toFixed(2))}
                    </div>
                    <div style={{ color: "var(--secondary)", marginBottom: "var(--spacing-lg)" }}>
                        IVA Débito: ${formatMoney(totalSalesVAT.toFixed(2))}
                    </div>
                    <Link href={`/client/${id}/period/${periodId}/sales`} className="btn btn-secondary" style={{ width: "100%" }}>
                        {manageText} Ventas
                    </Link>
                </div>

                {/* Purchases Card */}
                <div className="card">
                    <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)", color: "var(--error)" }}>Compras</h3>
                    <div style={{ fontSize: "2rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>
                        ${formatMoney(totalPurchases.toFixed(2))}
                    </div>
                    <div style={{ color: "var(--secondary)", marginBottom: "var(--spacing-lg)" }}>
                        IVA Crédito: ${formatMoney(totalPurchasesVAT.toFixed(2))}
                    </div>
                    <Link href={`/client/${id}/period/${periodId}/purchases`} className="btn btn-secondary" style={{ width: "100%" }}>
                        {manageText} Compras
                    </Link>
                </div>

                {/* Tax Position Card */}
                <div className="card glass-panel" style={{ borderColor: vatPosition.greaterThan(0) ? "var(--error)" : "var(--success)" }}>
                    <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Posición IVA</h3>
                    <div style={{ fontSize: "2rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)", color: vatPosition.greaterThan(0) ? "var(--error)" : "var(--success)" }}>
                        ${formatMoney(vatPosition.abs().toFixed(2))}
                    </div>
                    <div style={{ color: "var(--secondary)", marginBottom: "var(--spacing-lg)" }}>
                        {vatPositionLabel}
                    </div>
                    <Link href={`/client/${id}/period/${periodId}/liquidation`} className="btn btn-primary" style={{ width: "100%" }}>
                        Ver liquidación de IVA
                    </Link>
                    <Link href={`/client/${id}/period/${periodId}/presentation`} className="btn btn-secondary" style={{ width: "100%", marginTop: "var(--spacing-sm)" }}>
                        Presentación ARCA (archivos y controles)
                    </Link>
                </div>
                <Position saved={(period.cmDraft?.data as Workpaper|null)?.balances} href={`/client/${id}/period/${periodId}/iibb-liquidation`}
                    cm={period.client?.iibbRegistration === "CONVENIO_MULTILATERAL"}
                    pending={!!r.iibb?.pending}
                    local={liquidation.client?.iibbJurisdiction && r.iibb ? {
                        code: liquidation.client.iibbJurisdiction,
                        payable: BigInt(r.iibb.balanceDgr.times(100).toFixed(0)),
                        favor: BigInt(r.iibb.balanceTaxpayer.times(100).toFixed(0)),
                    } : null} />
            </div>

            <div className="card">
                <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Retenciones y Percepciones</h3>
                <p style={{ color: "var(--secondary)", marginBottom: "var(--spacing-md)" }}>Gestiona las retenciones y percepciones sufridas en el período.</p>
                <Link href={`/client/${id}/period/${periodId}/taxes`} className="btn btn-secondary">
                    {manageText} Retenciones/Percepciones
                </Link>
            </div>

            {turivaCard}
        </div>
    );
}
