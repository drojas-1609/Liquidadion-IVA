import Link from "next/link";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { DOCUMENT_TYPES } from "@/lib/arca/catalogs";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import { loadCmSalesReport } from "@/lib/cm-sales-jurisdiction-load";
import { currentFiscalYear } from "@/lib/iibb/rate-years";

export const dynamic = "force-dynamic";

type Raw = string | string[] | undefined;
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v) ?? "";

const ZERO = new Prisma.Decimal(0);
const REGISTRATIONS: Record<string, string> = { LOCAL: "local", SIMPLIFICADO: "régimen simplificado", EXENTO: "exento", NO_INSCRIPTO: "no inscripto", CONVENIO_MULTILATERAL: "Convenio Multilateral" };
const REASONS = { NO_DOCUMENT: "Sin documento", NO_RECORD: "Sin ficha", NO_PROVINCE: "Ficha sin provincia" } as const;

/**
 * Convenio Multilateral: ventas del año calendario por jurisdicción del
 * comprador (insumo del coeficiente de ingresos). Solo lectura.
 */
export default async function CmSalesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, Raw>> }) {
    const { id } = await params;
    const sp = await searchParams;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const yearRows = await prisma.period.groupBy({ by: ["year"], where: { organizationId, clientId: id }, orderBy: { year: "desc" } });
        const years = yearRows.map((y) => y.year);
        const asked = Number.parseInt(one(sp?.anio), 10);
        const fallback = years.includes(currentFiscalYear() - 1) ? currentFiscalYear() - 1 : years[0] ?? currentFiscalYear() - 1;
        const year = Number.isInteger(asked) && years.includes(asked) ? asked : fallback;
        const report = await loadCmSalesReport(prisma, { organizationId, clientId: id, year });
        const reg = await prisma.client.findFirst({ where: { id, organizationId }, select: { iibbRegistration: true } });
        return { clientName: client.name, years, year, report, registration: reg?.iibbRegistration ?? null };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, years, year, report, registration } = guard.data;
    const isCm = registration === "CONVENIO_MULTILATERAL";
    // Local (u otra inscripción no CM): ventas a compradores con ficha en otra jurisdicción, para revisar.
    const outside = report.recordBuyers.filter((b) => !report.jurisdictions.includes(b.code));
    const outsideTotal = outside.reduce((a, b) => a.plus(b.amount), ZERO);
    const base = `/client/${id}/iibb/cm-ventas`;
    const docLabel = (t: number | null) => (t === null ? "" : DOCUMENT_TYPES.find((d) => d.code === t)?.label ?? `Tipo ${t}`);
    const pct = (s: { toFixed: (n: number) => string } | null) => (s === null ? "—" : `${(Number(s.toFixed(6)) * 100).toFixed(4).replace(".", ",")} %`);
    const domicile = report.headquarters ? jurisdictionLabel(report.headquarters) : null;

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/iibb`} style={{ color: "var(--secondary)", fontSize: "0.875rem", display: "inline-block", marginBottom: "var(--spacing-xs)" }}>
                    &larr; Ingresos Brutos
                </Link>
                <h1>Ventas por jurisdicción del comprador</h1>
                <p className="muted">
                    {clientName} · año calendario {year} ({report.periods} {report.periods === 1 ? "período" : "períodos"} IVA). Ingresos sin IVA: gravado, no gravado y exento; las notas de crédito restan.
                    {isCm ? "Es un insumo para el coeficiente de ingresos (art. 2 del Convenio): no calcula el coeficiente unificado ni modifica las liquidaciones." : "Solo lectura: no modifica las liquidaciones."}
                </p>
            </div>

            <nav aria-label="Año" style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", marginBottom: "var(--spacing-md)" }}>
                {years.map((y) => (
                    <Link key={y} href={`${base}?anio=${y}`} className={y === year ? "btn btn-primary" : "btn btn-secondary"} aria-current={y === year ? "page" : undefined}>{y}</Link>
                ))}
            </nav>

{isCm ? (<>
            <div className="card" style={{ marginBottom: "var(--spacing-md)" }}>
                <p className="text-sm" style={{ margin: 0 }}>
                    Criterio de atribución (art. 2 y RG CA 14/2017): los ingresos entre ausentes van al domicilio del adquirente. Las ventas o servicios concretados entre presentes en la jurisdicción del cliente corresponden a esa jurisdicción aunque el comprador sea de otra provincia: este reporte no distingue la modalidad, así que revisá esos casos antes de usar los porcentajes.
                </p>
            </div>
            <div className="card" style={{ marginBottom: "var(--spacing-md)" }}>
                <p style={{ margin: 0 }}>
                    La jurisdicción sale de la provincia de la ficha del cliente comprador. Las ventas sin ficha, sin provincia o sin documento se atribuyen al domicilio del contribuyente
                    {domicile ? <> (<strong>{domicile}</strong>: la jurisdicción sede o, si tiene una sola, esa)</> : <> — <strong>no hay jurisdicción sede cargada</strong>: quedan en «Sin jurisdicción». Marcala en los datos del cliente.</>}.
                </p>
            </div>

            {report.rows.length === 0 ? (
                <p className="muted">No hay ventas en {year}.</p>
            ) : (
                <table className="table">
                    <thead>
                        <tr>
                            <th>Jurisdicción</th>
                            <th style={{ textAlign: "right" }}>Por ficha del comprador</th>
                            <th style={{ textAlign: "right" }}>Por domicilio</th>
                            <th style={{ textAlign: "right" }}>Total</th>
                            <th style={{ textAlign: "right" }}>Participación</th>
                        </tr>
                    </thead>
                    <tbody>
                        {report.rows.map((r) => (
                            <tr key={r.code ?? "none"}>
                                <td>{r.code ? `${r.code} · ${r.name}` : r.name}</td>
                                <td style={{ textAlign: "right" }}>{formatMoney(r.byRecord.toFixed(2))}</td>
                                <td style={{ textAlign: "right" }}>{formatMoney(r.byDomicile.toFixed(2))}</td>
                                <td style={{ textAlign: "right" }}><strong>{formatMoney(r.total.toFixed(2))}</strong></td>
                                <td style={{ textAlign: "right" }}>{pct(r.share)}</td>
                            </tr>
                        ))}
                    </tbody>
                    <tfoot>
                        <tr>
                            <td><strong>Total del año</strong></td>
                            <td style={{ textAlign: "right" }}>{formatMoney(report.rows.reduce((a, r) => a.plus(r.byRecord), ZERO).toFixed(2))}</td>
                            <td style={{ textAlign: "right" }}>{formatMoney(report.rows.reduce((a, r) => a.plus(r.byDomicile), ZERO).toFixed(2))}</td>
                            <td style={{ textAlign: "right" }}><strong>{formatMoney(report.total.toFixed(2))}</strong></td>
                            <td style={{ textAlign: "right" }}>{report.total.isZero() ? "—" : "100,0000 %"}</td>
                        </tr>
                    </tfoot>
                </table>
            )}

            {report.domicileBuyers.length > 0 && (
                <section style={{ marginTop: "var(--spacing-lg)" }}>
                    <h2>Atribuidas por domicilio</h2>
                    <p className="muted">Completá la provincia en la ficha para atribuirlas a la jurisdicción del comprador.</p>
                    <table className="table">
                        <thead>
                            <tr><th>Comprador</th><th>Documento</th><th>Motivo</th><th style={{ textAlign: "right" }}>Comprobantes</th><th style={{ textAlign: "right" }}>Importe</th><th></th></tr>
                        </thead>
                        <tbody>
                            {report.domicileBuyers.map((b) => (
                                <tr key={`${b.docType}|${b.docNumber}`}>
                                    <td>{b.name || "—"}</td>
                                    <td>{b.docNumber ? `${docLabel(b.docType)} ${b.docNumber}` : "—"}</td>
                                    <td>{REASONS[b.reason]}</td>
                                    <td style={{ textAlign: "right" }}>{b.count}</td>
                                    <td style={{ textAlign: "right" }}>{formatMoney(b.amount.toFixed(2))}</td>
                                    <td>
                                        {b.docNumber && b.docType !== null ? (
                                            <Link href={`/client/${id}/contrapartes/ficha?${new URLSearchParams({ tipo: "clientes", docType: String(b.docType), doc: b.docNumber }).toString()}`}>
                                                {b.reason === "NO_RECORD" ? "Completar ficha" : "Editar ficha"}
                                            </Link>
                                        ) : null}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
            </>) : (<>
            <div className="card" style={{ marginBottom: "var(--spacing-md)" }}>
                <p style={{ margin: 0 }}>
                    El cliente no está inscripto en Convenio Multilateral{registration ? ` (inscripción IIBB: ${REGISTRATIONS[registration] ?? registration})` : " (inscripción IIBB sin cargar)"}: todas las ventas se declaran en {domicile ? <strong>{domicile}</strong> : "su jurisdicción"} y no corresponde calcular coeficientes.
                    Total de ventas del año: <strong>{formatMoney(report.total.toFixed(2))}</strong>.
                </p>
            </div>
            {outside.length > 0 && (
                <section className="card" role="note" style={{ marginBottom: "var(--spacing-md)", borderLeft: "4px solid var(--warning, #b7791f)" }}>
                    <h2 style={{ marginTop: 0 }}>Revisar: ventas a compradores de otras jurisdicciones</h2>
                    <p className="text-sm">
                        {outside.length} {outside.length === 1 ? "comprador tiene" : "compradores tienen"} en su ficha una provincia distinta de la del cliente, por {formatMoney(outsideTotal.toFixed(2))}.
                        Si la venta o el servicio se concretó en la jurisdicción del cliente (entre presentes), sigue siendo IIBB local.
                        Si fue entre ausentes (internet, aplicaciones, teléfono, correo) y hay gastos o presencia digital en la jurisdicción del comprador, podría corresponder Convenio Multilateral (art. 1, último párrafo; RG CA 5/2021). Lo decide el profesional.
                    </p>
                    <table className="table">
                        <thead><tr><th>Comprador</th><th>Documento</th><th>Provincia (ficha)</th><th style={{ textAlign: "right" }}>Comprobantes</th><th style={{ textAlign: "right" }}>Importe</th></tr></thead>
                        <tbody>
                            {outside.map((b) => (
                                <tr key={`${b.docType}|${b.docNumber}`}>
                                    <td>{b.name || "—"}</td>
                                    <td>{`${docLabel(b.docType)} ${b.docNumber}`}</td>
                                    <td>{jurisdictionLabel(b.code)}</td>
                                    <td style={{ textAlign: "right" }}>{b.count}</td>
                                    <td style={{ textAlign: "right" }}>{formatMoney(b.amount.toFixed(2))}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
            </>)}
        </div>
    );
}
