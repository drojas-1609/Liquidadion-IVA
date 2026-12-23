import { VAT_REDUCTION_LABEL } from "@/lib/vat-reduction";
import Link from "next/link";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, guardPage } from "@/lib/auth/authz";
import { Lots } from "../taxes/decision";
import { FilingReview } from "../filing-review";
import { ClientDispatch } from "../client-dispatch";
import { ROLES_CONFIG, ROLES_PERIOD_CLOSE, ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { VAT_CREDIT_ADJUSTMENT_LABELS, VAT_CREDIT_ADJUSTMENT_REGIMES } from "@/lib/vat-position-input";
import { closedBalances, vatCarry, vatUnloaded } from "@/lib/closed-balances";
import { VatPositionForm } from "./vat-position-form";
import { IibbPositionForm } from "./iibb-position-form";

/** Qué impuesto muestra la pantalla: misma liquidación, dos módulos del menú. */
export type LiquidationView = "IVA" | "IIBB";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { computeLiquidation, type LiquidationResult } from "@/lib/liquidation-calc";
import { loadPeriodLiquidationInput } from "@/lib/liquidation-totals";
import { MissingGlobalProrationCoefficientError } from "@/lib/invoice-model";
import { formatMoney } from "@/lib/format";
import { ACTIVITY_RATE_NOTE, LIQUIDATION_RATE_NOTE } from "@/lib/legacy-iibb-rate";

const m = (d: Prisma.Decimal) => formatMoney(d.toFixed(2));

export async function LiquidationScreen({ params, view }: { params: Promise<{ id: string; periodId: string }>; view: LiquidationView }) {
    const { id, periodId } = await params;

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requirePeriodAccess(profileId, periodId, ROLES_READ, {
            expectClientId: id,
        });
        // Totales del período COMPLETO agregados en la base (lib/liquidation-totals).
        const found = await prisma.period.findFirst({
            where: { id: periodId, organizationId },
            include: {
                client: { select: { name: true, iibbRegistration:true, activities: { select: { code: true, description: true }, orderBy: { code: "asc" } } } },
                taxRecords: {
                    where: { organizationId, review: "PENDING", type: { in: view === "IVA"
                        ? ["PERCEPCION IVA", "RETENCION IVA"] : ["PERCEPCION IIBB", "RETENCION IIBB", "SIRTAC", "SIRCREB"] } },
                    select: { amount: true, type: true, jurisdictionCode: true },
                },
                f931:true, iibbPosition: true,
                vatSettings: { select: { creditProrationMode: true, globalCoefficient: true, previousTechnicalBalance: true, previousTechnicalBalanceReference: true, previousFreeBalance: true, previousFreeBalanceReference: true } },
                vatCreditAdjustments: { select: { regime: true, contributionsAmount: true, computableAmount: true, reference: true } },
            },
        });
        if (!found) throw new NotFoundError();
        const liquidation = await loadPeriodLiquidationInput(prisma, { organizationId, periodId: found.id });
        if (!liquidation) throw new NotFoundError();
        const pos = found.iibbPosition ?? null;
        const s2 = (d: Prisma.Decimal | null | undefined) => (d ? d.toFixed(2) : "");
        const iibbJurisdiction = liquidation.client.iibbJurisdiction ?? null;
        return {
            ...found,
            prior: await closedBalances(prisma, found, iibbJurisdiction),
            carry: await vatCarry(prisma, found),
            annex: found.f931?.creditAmount.gt(0) && found.f931.annexIPercent.gt(0) ?
                {base:s2(found.f931.contributionsBase),credit:s2(found.f931.creditAmount),zone:found.f931.zoneCode,rate:s2(found.f931.annexIPercent)} : null,
            liquidation,
            role,
            iibbJurisdictionLabel: iibbJurisdiction ? jurisdictionLabel(iibbJurisdiction) : null,
            // Archivos del F.5680: sólo el diseño de Santa Cruz está verificado.
            f5680: iibbJurisdiction === "920",
            activities: (found.client.activities ?? []).map((a) => `${a.code} ${a.description}`),
            iibbFiled: pos && (pos.filedTaxAmount || pos.filedDeductionsAmount || pos.filedBalanceDgr || pos.filedBalanceTaxpayer)
                ? { verifier: pos.filedVerifier, note: pos.filedNote, tax: pos.filedTaxAmount, deductions: pos.filedDeductionsAmount, balanceDgr: pos.filedBalanceDgr, balanceTaxpayer: pos.filedBalanceTaxpayer }
                : null,
            iibbPositionValues: {
                previousBalance: pos ? s2(pos.previousBalance) : "", paymentsOnAccount: s2(pos?.paymentsOnAccount),
                otherCredits: s2(pos?.otherCredits), otherDebits: s2(pos?.otherDebits), reference: pos?.reference ?? "",
                filedVerifier: pos?.filedVerifier ?? "", filedDate: pos?.filedDate ? pos.filedDate.toISOString().slice(0, 10) : "",
                filedTaxAmount: s2(pos?.filedTaxAmount), filedDeductionsAmount: s2(pos?.filedDeductionsAmount),
                filedBalanceDgr: s2(pos?.filedBalanceDgr), filedBalanceTaxpayer: s2(pos?.filedBalanceTaxpayer),
                filedNote: pos?.filedNote ?? "",
            },
        };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const period = guard.data;
    const pending = (period.taxRecords ?? []).filter(t => view === "IVA" || !period.liquidation.client.iibbJurisdiction ||
        !t.jurisdictionCode || t.jurisdictionCode === period.liquidation.client.iibbJurisdiction);
    const pendingTypes = [...new Set(pending.map(t => t.type))];
    const filing = period.status === "OPEN" && roleAllows(ROLES_PERIOD_CLOSE, period.role) ? (
        <section className="card stack">
            <h2>DDJJ de {view} presentada</h2>
            <FilingReview key={periodId+view+period.updatedAt.toISOString()} periodId={periodId}
                updatedAt={period.updatedAt.toISOString()} tax={view}/>
            <Link href={`/client/${id}/period/${periodId}`}>Ir a Período para revisar el cierre</Link>
        </section>
    ) : null;
    const dispatch = view === "IIBB" && roleAllows(ROLES_CONFIG, period.role) ? (
        <section className="card stack">
            <h2>Aviso al cliente de Ingresos Brutos</h2>
            <ClientDispatch periodId={periodId} tax="IIBB"/>
        </section>
    ) : null;
    if (view === "IIBB" && period.client.iibbRegistration === "CONVENIO_MULTILATERAL") {
        const { default: Sales } = await import("../iibb-activities/page");
        return <>{await Sales({ params: Promise.resolve({id,periodId}), searchParams:Promise.resolve({vista:"cm",liquidar:"1"}) })}<Lots period={periodId} dest="SIFERE"/>{filing}{dispatch}</>;
    }
    // Falla cerrada: con líneas sujetas a prorrateo global y sin coeficiente no
    // se muestra una liquidación parcial.
    let r: LiquidationResult;
    try {
        r = computeLiquidation(period.liquidation);
    } catch (err) {
        if (!(err instanceof MissingGlobalProrationCoefficientError)) throw err;
        return (
            <div className="container">
                <div role="alert" className="card" style={{ color: "var(--error)" }}>
                    {err.message}
                </div>
            </div>
        );
    }

    if (view === "IIBB" && r.iibb.pending) return <div className="container stack">
        <h1>Liquidación de IIBB</h1>
        <div className="card" role="alert">Configurá las actividades, jurisdicciones y alícuotas pendientes o indicá la exención antes de liquidar.
        {r.iibb.byActivity?.filter(l=>l.rateSource==="FALLBACK").map(l=><p key={l.code ?? "-"}>{l.code ?? "Ventas sin actividad"} · {period.iibbJurisdictionLabel}</p>)}</div>
        <Link href={`/client/${id}/edit`}>Configurar datos del cliente</Link>
        <Link href={`/client/${id}/period/${periodId}/iibb-activities`}>Revisar ventas por actividad</Link>
    </div>;
    return (
        <div className="container" style={{ maxWidth: "800px" }}>
            <div style={{ marginBottom: "var(--spacing-xl)" }}>
                <Link href={`/client/${id}/period/${periodId}`} style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                    &larr; Volver al Periodo
                </Link>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <h1>{view === "IVA" ? "Liquidación de IVA" : "Liquidación de Ingresos Brutos"}</h1>
                    <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                        {view === "IVA" ? (
                            <Link href={`/client/${id}/period/${periodId}/presentation`} className="btn btn-secondary">
                                Presentación ARCA
                            </Link>
                        ) : (
                            <Link href={`/client/${id}/period/${periodId}/iibb-activities`} className="btn btn-secondary">
                                Ventas por actividad
                            </Link>
                        )}
                        <a href={`/api/client/${id}/period/${periodId}/export`} className="btn btn-primary" target="_blank" rel="noreferrer" title="El Excel incluye IVA e IIBB">
                            Exportar a Excel
                        </a>
                    </div>
                </div>
                <p className="muted">
                    Cliente: {period.client.name} - Periodo: {period.month.toString().padStart(2, "0")}/{period.year}
                </p>
            </div>

            {pending.length > 0 && <aside className="card">
                <strong>Pendientes de control · fuera del saldo</strong>
                {pendingTypes.map(type => {
                    const rows = pending.filter(t => t.type === type);
                    return <p key={type}>{type} ({rows.length}) · ${m(rows.reduce((a,t) => a.plus(t.amount), new Prisma.Decimal(0)))}</p>;
                })}
                <Link href={`/client/${id}/period/${periodId}/taxes#control-documental`}>Revisar respaldos y decidir qué computar</Link>
            </aside>}
            {view === "IVA" && (<>
            {/* IVA Section */}
            <div className="card" style={{ marginBottom: "var(--spacing-xl)" }}>
                <h2 style={{ fontSize: "1.5rem", fontWeight: "bold", marginBottom: "var(--spacing-md)", borderBottom: "1px solid var(--border)", paddingBottom: "var(--spacing-sm)" }}>
                    Impuesto al Valor Agregado (IVA)
                </h2>

                {[
                    ["Total del débito fiscal del período", r.iva.debit],
                    ["Crédito fiscal por compras", r.iva.creditPurchases],
                    ...(r.iva.creditSocialSecurityAnnexI.isZero() ? [] : [[VAT_CREDIT_ADJUSTMENT_LABELS.LEY_27541_ANEXO_I, r.iva.creditSocialSecurityAnnexI] as const]),
                    ...(r.iva.creditSocialSecurityArt91Declared.isZero() ? [] : [[VAT_CREDIT_ADJUSTMENT_LABELS.LEY_27467_ART_91, r.iva.creditSocialSecurityArt91] as const]),
                    ...(r.iva.creditTurIva.isZero() ? [] : [["Crédito fiscal por TurIVA", r.iva.creditTurIva] as const]),
                    ["Total del crédito fiscal del período", r.iva.credit],
                    ["Saldo técnico a favor del contribuyente del período anterior", r.iva.previousTechnicalBalance],
                    ...(r.iva.technicalReductionPercent ? [[`${VAT_REDUCTION_LABEL} ${r.iva.technicalReductionPercent} %`, r.iva.technicalReduction] as const] : []),
                ].map(([label, value]) => (
                    <div key={label as string} style={{ display: "flex", justifyContent: "space-between", gap: "var(--spacing-md)", marginBottom: "var(--spacing-sm)" }}>
                        <span>{label as string}</span>
                        <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>${m(value as Prisma.Decimal)}</span>
                    </div>
                ))}
                {!r.iva.creditNoteRestitutions.isZero() && (
                    <p role="note" className="muted text-sm" style={{ marginBottom: "var(--spacing-sm)" }}>
                        Como lo muestra ARCA: débito ${m(r.iva.debit.plus(r.iva.creditNoteRestitutions))} · crédito ${m(r.iva.credit.plus(r.iva.creditNoteRestitutions))}. ARCA suma las restituciones por notas de crédito (${m(r.iva.creditNoteRestitutions)}) del lado contrario; el saldo es el mismo.
                    </p>
                )}
                {r.iva.creditSocialSecurityArt91.lessThan(r.iva.creditSocialSecurityArt91Declared) && (
                    <p role="note" style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginBottom: "var(--spacing-sm)" }}>
                        Art. 91 Ley 27.467: se computan ${m(r.iva.creditSocialSecurityArt91)} de ${m(r.iva.creditSocialSecurityArt91Declared)} cargados (tope: débito fiscal del período).
                    </p>
                )}
                {(period.vatSettings?.creditProrationMode === "GLOBAL" || period.vatSettings?.creditProrationMode === "DIRECT_AND_GLOBAL") && (
                    <section aria-labelledby="cf-global" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-md)", padding: "var(--spacing-md)", margin: "var(--spacing-sm) 0 var(--spacing-md)" }}>
                        <h3 id="cf-global" style={{ fontSize: "1rem", marginBottom: "var(--spacing-xs)" }}>Prorrateo del crédito fiscal · para «Crédito Fiscal Computable Global» de ARCA</h3>
                        <p className="muted text-sm" style={{ marginBottom: "var(--spacing-sm)" }}>
                            Coeficiente aplicado: {period.vatSettings.globalCoefficient?.toFixed(6) ?? "sin cargar"} sobre ${m(r.iva.globalProrationVat.minus(r.iva.globalProrationVatCreditNotes))} de IVA sujeto a prorrateo. Mismos importes que el LEEME del paquete.
                        </p>
                        {/* Mismas fórmulas que lib/vat-export/package.ts (LEEME). */}
                        {([
                            ["Importe Crédito Fiscal Computable con Asignación Directa", r.iva.creditDirect],
                            ["Importe Crédito Fiscal Computable determinado por Prorrateo", r.iva.creditProrated.minus(r.iva.globalProrationVatCreditNotes)],
                            ["Importe Crédito Fiscal Computable Global", r.iva.creditDirect.plus(r.iva.creditProrated).minus(r.iva.globalProrationVatCreditNotes)],
                            ["Importe Crédito Fiscal No Computable Global", r.iva.globalProrationVat.minus(r.iva.creditProrated)],
                            ["Importe Crédito Fiscal Computable a Restituir", r.iva.globalProrationVatCreditNotes.negated()],
                        ] as const).map(([label, value]) => (
                            <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: "var(--spacing-md)", marginBottom: "var(--spacing-xs)" }}>
                                <span>{label}</span>
                                <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>{value.toFixed(2)}</span>
                            </div>
                        ))}
                    </section>
                )}

                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "var(--spacing-md)", padding: "var(--spacing-sm) 0", borderTop: "1px dashed var(--border)", borderBottom: "1px dashed var(--border)" }}>
                    <span style={{ fontWeight: 600 }}>{r.iva.technicalBalanceInFavor.isZero() ? "Saldo técnico a favor de ARCA" : "Saldo técnico a favor del contribuyente"}</span>
                    <span style={{ fontWeight: 600, color: r.iva.technicalBalanceInFavor.isZero() && !r.iva.technicalBalanceArca.isZero() ? "var(--error)" : "var(--success)" }}>
                        ${m(r.iva.technicalBalanceInFavor.isZero() ? r.iva.technicalBalanceArca : r.iva.technicalBalanceInFavor)}
                    </span>
                </div>

                {[
                    ["Saldo a favor de libre disponibilidad del período anterior", r.iva.previousFreeBalance],
                    ["Retenciones IVA", r.iva.withholdings],
                    ["Percepciones IVA", r.iva.perceptions],
                    ["Percepciones aduaneras IVA", r.iva.customsPerceptions],
                ].map(([label, value]) => (
                    <div key={label as string} style={{ display: "flex", justifyContent: "space-between", gap: "var(--spacing-md)", marginBottom: "var(--spacing-sm)" }}>
                        <span>{label as string}</span>
                        <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>- ${m(value as Prisma.Decimal)}</span>
                    </div>
                ))}
                <p style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginBottom: "var(--spacing-sm)" }}>
                    Sólo cancelan el saldo técnico a favor de ARCA. Las pendientes de control y las excluidas no se descuentan. La vinculación con una compra no duplica la percepción.
                </p>

                <div style={{ display: "flex", justifyContent: "space-between", marginTop: "var(--spacing-lg)", padding: "var(--spacing-md)", backgroundColor: "var(--surface-hover)", borderRadius: "var(--radius-md)" }}>
                    <span style={{ fontSize: "1.25rem", fontWeight: "bold" }}>Saldo de impuesto a favor de ARCA</span>
                    <span style={{ fontSize: "1.25rem", fontWeight: "bold", color: r.iva.balanceToPay.greaterThan(0) ? "var(--error)" : "var(--success)" }}>
                        ${m(r.iva.balanceToPay)}
                    </span>
                </div>
                {!r.iva.freeBalanceInFavor.isZero() && (
                    <div style={{ textAlign: "right", marginTop: "var(--spacing-xs)", color: "var(--success)", fontSize: "0.875rem" }}>
                        Saldo a favor de libre disponibilidad: ${m(r.iva.freeBalanceInFavor)}
                    </div>
                )}
                {!r.iva.technicalBalanceInFavor.isZero() && (
                    <div style={{ textAlign: "right", marginTop: "var(--spacing-xs)", color: "var(--secondary)", fontSize: "0.875rem" }}>
                        El saldo técnico a favor (${m(r.iva.technicalBalanceInFavor)}) se traslada al período siguiente.
                    </div>
                )}
            </div>

            <VatPositionForm annex={period.annex} unloaded={vatUnloaded(period.vatSettings)}
                carry={period.carry && (period.carry.status === "OPEN" ? period.carry : { ...period.carry, technical: period.carry.technical.toFixed(2), free: period.carry.free.toFixed(2) })}
                periodId={periodId}
                canEdit={roleAllows(ROLES_UPDATE, period.role) && period.status === "OPEN"}
                previousTechnicalBalance={period.vatSettings?.previousTechnicalBalance.toFixed(2) ?? "0.00"}
                previousTechnicalBalanceReference={period.vatSettings?.previousTechnicalBalanceReference ?? ""}
                previousFreeBalance={period.vatSettings?.previousFreeBalance.toFixed(2) ?? "0.00"}
                previousFreeBalanceReference={period.vatSettings?.previousFreeBalanceReference ?? ""}
                rows={VAT_CREDIT_ADJUSTMENT_REGIMES.map((regime) => {
                    const a = (period.vatCreditAdjustments ?? []).find((x) => x.regime === regime);
                    return {
                        regime,
                        label: VAT_CREDIT_ADJUSTMENT_LABELS[regime],
                        contributionsAmount: a ? a.contributionsAmount.toFixed(2) : "",
                        computableAmount: a ? a.computableAmount.toFixed(2) : "",
                        reference: a?.reference ?? "",
                    };
                })}
            />

            <p className="muted">
                <Link href={`/client/${id}/period/${periodId}/iibb-liquidation`}>Ver la liquidación de Ingresos Brutos del período →</Link>
            </p>
            </>)}

            {view === "IIBB" && (<>
            {/* IIBB: estructura de la DDJJ (F.5680 Santa Cruz y equivalentes) */}
            <div className="card" style={{ marginBottom: "var(--spacing-xl)" }}>
                <h2 style={{ fontSize: "1.5rem", fontWeight: "bold", marginBottom: "var(--spacing-md)", borderBottom: "1px solid var(--border)", paddingBottom: "var(--spacing-sm)" }}>
                    Ingresos Brutos (IIBB){period.iibbJurisdictionLabel ? ` — ${period.iibbJurisdictionLabel}` : ""}
                </h2>

                <h3 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "var(--spacing-sm)" }}>Liquidación del impuesto</h3>
                {period.activities.length > 0 && (
                    <p style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginBottom: "var(--spacing-sm)" }}>
                        Actividades: {period.activities.join(" · ")}
                    </p>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "var(--spacing-sm)" }}>
                    <span>{r.iibb.byActivity?.some(line => line.difference || line.taxedOnly) ? "Base imponible de IIBB después de costos, ajustes y exclusiones" : "Base imponible (ventas sin IVA: gravado + no gravado + exento)"}</span>
                    <span style={{ fontWeight: 500 }}>${m(r.iibb.base)}</span>
                </div>
                {r.iibb.byActivity ? (
                    <>
                        <table className="iibb-activity-table">
                            <thead>
                                <tr>
                                    <th>Actividad</th>
                                    <th>Base</th>
                                    <th>Alícuota</th>
                                    <th>Impuesto</th>
                                    {r.iibb.additionals.length > 0 && <th>Adicional</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {r.iibb.byActivity.map((l) => (
                                    <tr key={l.code ?? "-"} className={l.rateSource === "FALLBACK" ? "is-warn" : undefined}>
                                        <td>
                                            {l.code ? <strong>{l.code}</strong> : null} {l.description}
                                            <small>
                                                {l.sources.map((x) => ({ MANUAL: "corrección manual", POS: "punto de venta", PRINCIPAL: "actividad principal", NONE: "sin actividad" })[x]).join(" · ")}
                                            </small>
                                        </td>
                                        <td>
                                            ${m(l.base)}
                                            {l.difference && (
                                                <small style={{ display: "block" }}>
                                                    ventas ${m(l.difference.sales)} − prestadores ${m(l.difference.providers)}
                                                    {!l.difference.adjustment.isZero() && <> − ajuste ${m(l.difference.adjustment)}</>}
                                                    {l.difference.clamped && " (negativa: 0)"}
                                                </small>
                                            )}
                                            {l.taxedOnly && (
                                                <small style={{ display: "block" }} title={l.taxedOnly.basis}>
                                                    ventas ${m(l.taxedOnly.sales)} − no gravado y exento ${m(l.taxedOnly.excluded)} · {l.taxedOnly.basis}
                                                </small>
                                            )}
                                        </td>
                                        <td>{l.rateSource === "EXEMPT" ? "exenta" : `${l.rate.toFixed(2).replace(".", ",")} %`}{l.rateSource === "FALLBACK" ? " (respaldo)" : ""}</td>
                                        <td>${m(l.tax)}</td>
                                        {r.iibb.additionals.length > 0 && <td>{l.additional ? `${l.additional.label} ${l.additional.rate.toFixed(2).replace(".", ",")} %: $${m(l.additional.amount)}` : "—"}</td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <div style={{ display: "flex", justifyContent: "space-between", margin: "var(--spacing-sm) 0 var(--spacing-md)" }}>
                            <span>Total liquidación del impuesto (alícuota efectiva {r.iibb.rate.toFixed(2).replace(".", ",")} %)</span>
                            <span style={{ fontWeight: 500 }}>${m(r.iibb.tax)}</span>
                        </div>
                        {r.iibb.minimum && (
                            <div style={{ display: "flex", justifyContent: "space-between", margin: "0 0 var(--spacing-sm)", color: r.iibb.minimum.applied ? "var(--warning, #b45309)" : "var(--secondary)" }}>
                                <span>
                                    Impuesto mínimo mensual (actividad {r.iibb.minimum.code}){r.iibb.minimum.applied ? ` — aplicado: el calculado fue $${m(r.iibb.minimum.calculatedTax)}` : " — no aplicado"}
                                </span>
                                <span>${m(r.iibb.minimum.amount)}</span>
                            </div>
                        )}
                        {r.iibb.additionals.map((a) => (
                            <div key={a.label} style={{ display: "flex", justifyContent: "space-between", margin: "0 0 var(--spacing-sm)" }}>
                                <span>Adicionales: {a.label} <span style={{ color: "var(--secondary)", fontSize: "0.8125rem" }}>(suma al impuesto, como en la DDJJ)</span></span>
                                <span style={{ fontWeight: 500 }}>${m(a.amount)}</span>
                            </div>
                        ))}
                        {r.iibb.warnings.length > 0 && (
                            <ul role="alert" className="iibb-warnings">
                                {r.iibb.warnings.map((w) => <li key={w}>{w}</li>)}
                            </ul>
                        )}
                        <p style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginBottom: "var(--spacing-md)" }}>
                            {ACTIVITY_RATE_NOTE} <Link href={`/client/${id}/period/${periodId}/iibb-activities`}>Revisar la asignación de ventas por actividad →</Link>
                        </p>
                    </>
                ) : (
                    <>
                        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "var(--spacing-md)" }}>
                            <span>Total liquidación del impuesto ({r.iibb.rate.toString()}%)</span>
                            <span style={{ fontWeight: 500 }}>${m(r.iibb.tax)}</span>
                        </div>
                        <p style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginTop: "calc(-1 * var(--spacing-sm))", marginBottom: "var(--spacing-md)" }}>
                            {LIQUIDATION_RATE_NOTE}
                        </p>
                    </>
                )}

                <h3 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "var(--spacing-sm)" }}>Deducciones</h3>
                {([
                    ["Saldo a favor de períodos anteriores", r.iibb.previousBalance, period.liquidation.iibbPreviousBalanceAuto
                        ? `automático: ${period.liquidation.iibbPreviousBalanceAuto.source === "closed" ? "liquidación cerrada" : "DDJJ presentada"} de ${String(period.liquidation.iibbPreviousBalanceAuto.month).padStart(2, "0")}/${period.liquidation.iibbPreviousBalanceAuto.year}`
                        : null],
                    ["Total de retenciones", r.iibb.withholdings, "Retenciones de IIBB y SIRTAC"],
                    ["Total de percepciones aduaneras", r.iibb.customsPerceptions, null],
                    ["Total de percepciones", r.iibb.perceptions, null],
                    ["Total de recaudaciones bancarias", r.iibb.bankCollections, "SIRCREB"],
                    ["Total de pagos a cuenta", r.iibb.paymentsOnAccount, null],
                    ["Otros créditos", r.iibb.otherCredits, null],
                    ["Otros débitos", r.iibb.otherDebits, "suman al impuesto"],
                ] as const).map(([label, value, hint]) => (
                    <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: "var(--spacing-md)", marginBottom: "var(--spacing-xs)" }}>
                        <span>{label}{hint ? <span style={{ color: "var(--secondary)", fontSize: "0.8125rem" }}> ({hint})</span> : null}</span>
                        <span style={{ fontWeight: 500, whiteSpace: "nowrap" }}>${m(value)}</span>
                    </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", padding: "var(--spacing-sm) 0", borderTop: "1px dashed var(--border)", marginBottom: "var(--spacing-sm)" }}>
                    <span style={{ fontWeight: 600 }}>Total deducciones</span>
                    <span style={{ fontWeight: 600 }}>${m(r.iibb.totalDeductions)}</span>
                </div>
                {!r.iibb.excludedOtherJurisdictions.isZero() && (
                    <p role="note" style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginBottom: "var(--spacing-sm)" }}>
                        No se computan ${m(r.iibb.excludedOtherJurisdictions)} de retenciones/percepciones de otras jurisdicciones (ver Impuestos).
                    </p>
                )}

                <div style={{ display: "flex", justifyContent: "space-between", marginTop: "var(--spacing-md)", padding: "var(--spacing-md)", backgroundColor: "var(--surface-hover)", borderRadius: "var(--radius-md)" }}>
                    <span style={{ fontSize: "1.25rem", fontWeight: "bold" }}>{r.iibb.balanceTaxpayer.isZero() ? "Saldo a favor de DGR" : "Saldo a favor del contribuyente"}</span>
                    <span style={{ fontSize: "1.25rem", fontWeight: "bold", color: r.iibb.balanceTaxpayer.isZero() && !r.iibb.balanceDgr.isZero() ? "var(--error)" : "var(--success)" }}>
                        ${m(r.iibb.balanceTaxpayer.isZero() ? r.iibb.balanceDgr : r.iibb.balanceTaxpayer)}
                    </span>
                </div>

                {period.iibbFiled && (
                    <div style={{ marginTop: "var(--spacing-lg)" }}>
                        <h3 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "var(--spacing-sm)" }}>
                            Control contra la DDJJ presentada{period.iibbFiled.verifier ? ` (verificador ${period.iibbFiled.verifier})` : ""}
                        </h3>
                        <table style={{ width: "100%", fontSize: "0.875rem", borderCollapse: "collapse" }}>
                            <thead>
                                <tr><th style={{ textAlign: "left" }}>Concepto</th><th style={{ textAlign: "right" }}>Cálculo</th><th style={{ textAlign: "right" }}>Presentada</th><th style={{ textAlign: "right" }}>Diferencia</th></tr>
                            </thead>
                            <tbody>
                                {([
                                    ["Total liquidación del impuesto", r.iibb.tax, period.iibbFiled.tax],
                                    ["Total deducciones", r.iibb.totalDeductions, period.iibbFiled.deductions],
                                    ["Saldo a favor de DGR", r.iibb.balanceDgr, period.iibbFiled.balanceDgr],
                                    ["Saldo a favor del contribuyente", r.iibb.balanceTaxpayer, period.iibbFiled.balanceTaxpayer],
                                ] as const).filter(([, , filed]) => filed !== null).map(([label, calc, filed]) => {
                                    const diff = calc.minus(filed!);
                                    return (
                                        <tr key={label}>
                                            <td>{label}</td>
                                            <td style={{ textAlign: "right" }}>${m(calc)}</td>
                                            <td style={{ textAlign: "right" }}>${m(filed!)}</td>
                                            <td style={{ textAlign: "right", fontWeight: 600, color: diff.isZero() ? "var(--success)" : "var(--error)" }}>{diff.isZero() ? "OK" : `$${m(diff)}`}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {period.iibbFiled.note && (
                            <p style={{ marginTop: "var(--spacing-sm)", whiteSpace: "pre-line" }}>
                                <strong>Observación:</strong> {period.iibbFiled.note}
                            </p>
                        )}
                        <p style={{ color: "var(--secondary)", fontSize: "0.8125rem", marginTop: "var(--spacing-xs)" }}>
                            El asiento de IIBB del período se registra sobre la DDJJ presentada.
                        </p>
                    </div>
                )}

                {period.f5680 && <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", marginTop: "var(--spacing-lg)" }}>
                    <span style={{ color: "var(--secondary)", fontSize: "0.875rem", alignSelf: "center" }}>Archivos para importar en el F.5680 (Mis Aplicaciones Web):</span>
                    {(["percepciones", "retenciones", "bancarias"] as const).map((kind) => (
                        <a key={kind} className="btn btn-secondary" href={`/api/periods/${periodId}/iibb-export?dest=F5680&kind=${kind}`}>
                            TXT {kind}
                        </a>
                    ))}
                </div>}
            </div>

            {period.liquidation.client.iibbJurisdiction==="901"&&<Lots period={periodId} dest="ESICOL"/>}
            <IibbPositionForm suggested={period.prior[(period.liquidation.client.iibbJurisdiction??"")+" a favor"]}
                periodId={periodId}
                canEdit={roleAllows(ROLES_UPDATE, period.role) && period.status === "OPEN"}
                initial={period.iibbPositionValues}
            />
            <p className="muted">
                <Link href={`/client/${id}/period/${periodId}/liquidation`}>Ver la liquidación de IVA del período →</Link>
            </p>
            </>)}
            {filing}
            {dispatch}
        </div>
    );
}
