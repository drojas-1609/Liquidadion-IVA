import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { loadEeccData, readinessFor } from "@/lib/eecc/service";
import { JURISDICTIONS, JURISDICTION_NORMS_V1 } from "@/lib/eecc/jurisdictions-v1";
import {
    CAPITAL_KINDS, CAPITAL_KIND_LABEL, ENTITY_SIZES, ENTITY_SIZE_LABEL, FY_STATUS_LABEL, LEGAL_FORMS, LEGAL_FORM_LABEL, LOAN_DIRECTIONS, LOAN_DIRECTION_LABEL,
    MEDIUMS, MEDIUM_LABEL, MINUTE_KINDS, MINUTE_KIND_LABEL, type FyStatus,
} from "@/lib/eecc/entity";
import { ESFL_EEPN_MODES, ESFL_EEPN_MODE_LABEL, minuteOptions } from "@/lib/eecc/entity";
import { suggestCorporate } from "@/lib/eecc/corporate-suggest";
import type { EntityReading } from "@/lib/eecc/entity-pdf";
import { RecordList, SingleForm, type Field, type Values } from "./eecc-forms";

export const dynamic = "force-dynamic";

const opts = <T extends string>(list: readonly T[], label: Record<T, string>) => list.map((v) => ({ value: v, label: label[v] }));
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"].map((m, i) => ({ value: String(i + 1), label: m }));
const AREA_LABEL: Record<string, string> = { ENTITY: "Sociedad", PARTNERS: "Socios y capital", FISCAL_YEAR: "Ejercicio", NORMS: "Normativa", AUDITOR: "Auditor", CHART: "Plan de cuentas" };
const toValues = (o: Record<string, unknown>): Values => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "boolean" ? v : v === null || v === undefined ? "" : String(v)]));

/**
 * Contabilidad → Estados contables (etapa E1): datos de la sociedad y lo que
 * falta para armar los EECC de un ejercicio. Especificación del módulo de EECC
 * v1.2 (área de Auditoría), secciones 2 y 3.
 */
export default async function EeccPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ fy?: string }> }) {
    const { id } = await params;
    const { fy } = await searchParams;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const data = await loadEeccData(prisma, organizationId, id);
        const year = data.fiscalYears.find((f) => f.id === fy) ?? data.fiscalYears[0] ?? null;
        const missing = await readinessFor(prisma, data, organizationId, id, year?.id ?? null);
        const auditors = await prisma.studioAuditor.findMany({ where: { organizationId, OR: [{ active: true }, ...(year?.auditorId ? [{ id: year.auditorId }] : [])] }, select: { id: true, fullName: true, email: true }, orderBy: { fullName: "asc" } });
        // Propuesta para «Datos de la sociedad»: ficha del cliente y, si se subió, el PDF del EECC anterior.
        const [clientRow, arcaActivities, comparative] = await Promise.all([
            prisma.client.findFirst({ where: { id, organizationId }, select: { name: true, cuit: true, address: true } }),
            prisma.clientActivity.findMany({ where: { organizationId, clientId: id, nomenclator: "ARCA" }, select: { code: true, description: true }, orderBy: { createdAt: "asc" } }),
            year ? prisma.eeccComparative.findFirst({ where: { organizationId, clientId: id, fiscalYearId: year.id, source: "PDF" }, select: { sourceName: true, reading: true } }) : null,
        ]);
        const entity = (comparative?.reading as { entity?: EntityReading } | null)?.entity ?? null;
        const lastFy = data.fiscalYears[0] ?? null;
        const corporateSuggest = clientRow ? suggestCorporate({
            current: data.corporate as Record<string, unknown> | null,
            client: clientRow, arcaActivities,
            lastFyEnd: lastFy ? new Date(lastFy.endDate).toISOString().slice(0, 10) : null,
            pdf: entity && comparative ? { reading: entity, sourceName: comparative.sourceName ?? "EECC anterior" } : null,
        }) : { suggestions: [], warnings: [] };
        const priorFyNumber = entity?.fyNumber ?? null;
        return { data, year, missing, auditors, corporateSuggest, priorFyNumber, hasPriorPdf: Boolean(comparative), canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { data, year, missing, auditors, corporateSuggest, priorFyNumber, hasPriorPdf, canEdit } = guard.data;
    const SOURCE_LABEL = { PROFILE: "Ficha del cliente", PDF: "EECC anterior (PDF del comparativo)" } as const;
    const suggestionNotes = [
        ...corporateSuggest.warnings,
        ...(hasPriorPdf ? [] : ["Lo que falte se puede tomar del PDF de los EECC anteriores si lo subís para el comparativo (Estados contables → Comparativo). Si es la primera vez que presenta EECC, cargalo a mano."]),
    ];
    const api = `/api/clients/${encodeURIComponent(id)}/eecc`;
    const partnerOpts = data.partners.map((p) => ({ value: p.id, label: p.fullName }));
    const minuteOpts = minuteOptions(data.minutes);
    const c = data.corporate;
    const jurisdiction = c?.jurisdiction ? JURISDICTION_NORMS_V1[c.jurisdiction] : null;

    const corporateFields: Field[] = [
        { name: "legalForm", label: "Tipo societario", type: "select", options: opts(LEGAL_FORMS, LEGAL_FORM_LABEL) },
        { name: "legalName", label: "Denominación según estatuto", type: "text", width: 320 },
        { name: "nonProfit", label: "Entidad sin fines de lucro (modelo CENCyA 28)", type: "checkbox" },
        { name: "incomeTaxExempt", label: "Exenta del impuesto a las ganancias (sólo sin fines de lucro)", type: "checkbox" },
        { name: "esflEepnMode", label: "Evolución del PN (sólo sin fines de lucro; vacío = combinado si no tiene capital)", type: "select", options: opts(ESFL_EEPN_MODES, ESFL_EEPN_MODE_LABEL), width: 320 },
        { name: "legalAddress", label: "Domicilio legal", type: "text", width: 320 },
        { name: "legalLocality", label: "Localidad", type: "text" },
        { name: "legalProvince", label: "Provincia", type: "text" },
        { name: "mainActivity", label: "Actividad principal", type: "text", width: 420 },
        { name: "secondaryActivities", label: "Actividades secundarias", type: "textarea" },
        { name: "statuteRegisteredOn", label: "Inscripción del estatuto", type: "date" },
        { name: "registryReference", label: "Identificación de registro", type: "text", width: 320, placeholder: "Ej.: Tomo II, Registro 220, Folio 246" },
        { name: "registryCorrelative", label: "N° correlativo (si la jurisdicción lo pide)", type: "text" },
        { name: "noAmendments", label: "El estatuto no tiene modificaciones", type: "checkbox" },
        { name: "lastAmendmentOn", label: "Última modificación", type: "date" },
        { name: "lastAmendmentReference", label: "Inscripción de la modificación", type: "text", width: 320 },
        { name: "duration", label: "Duración", type: "text", placeholder: "Ej.: 99 años" },
        { name: "controlBody", label: "Organismo de control", type: "text", width: 320 },
        { name: "jurisdiction", label: "Consejo Profesional (legalización)", type: "select", options: JURISDICTIONS.map((j) => ({ value: j, label: JURISDICTION_NORMS_V1[j].name })) },
        { name: "fiscalCloseDay", label: "Cierre: día", type: "number", width: 70 },
        { name: "fiscalCloseMonth", label: "Cierre: mes", type: "select", options: MONTHS },
    ];

    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Estados contables · {data.client.name}</h1>
                    <p className="subtitle">Datos de la sociedad y preparación del cierre. La app arma los EECC sólo con datos cargados: lo que falta se informa y bloquea la emisión definitiva.</p>
                    <p className="text-sm"><Link href={`/client/${id}/eecc/plan`}>Atributos del plan de cuentas para los EECC →</Link></p>
                </div>
            </header>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Información faltante{year ? ` · ${year.name}` : ""}</h2>
                {data.fiscalYears.length > 1 && (
                    <p className="text-sm">Ejercicio: {data.fiscalYears.map((f, i) => (
                        <span key={f.id}>{i > 0 && " · "}{f.id === year?.id ? <strong>{f.name}</strong> : <Link href={`?fy=${f.id}`}>{f.name}</Link>}</span>
                    ))}</p>
                )}
                {missing.length === 0 ? <p>No falta información para este ejercicio.</p> : (
                    <ul>{missing.map((m, i) => <li key={i}><span className="badge">{AREA_LABEL[m.area]}</span> {m.message}</li>)}</ul>
                )}
            </section>

            <SingleForm formId="corp" title="Datos de la sociedad" canEdit={canEdit} url={api} fields={corporateFields}
                intro={`CUIT ${data.client.cuit}. Estos datos van a la carátula y a «Datos de la entidad».${jurisdiction ? ` Norma contable: ${jurisdiction.adoptedStandard}${jurisdiction.adoptionResolution ? ` (${jurisdiction.adoptionResolution})` : " — resolución de adopción sin confirmar"}.` : ""}`}
                initial={c ? toValues(c) : {}}
                suggestions={corporateSuggest.suggestions.map((x) => ({ field: x.field, value: x.value, sourceLabel: SOURCE_LABEL[x.source] }))}
                suggestionNotes={suggestionNotes} />

            {year && (
                <SingleForm key={year.id} formId="fy" title={`Ejercicio · ${year.name}`} canEdit={canEdit && year.status !== "ISSUED"}
                    url={`/api/clients/${encodeURIComponent(id)}/fiscal-years/${encodeURIComponent(year.id)}/eecc`}
                    intro={`Estado: ${FY_STATUS_LABEL[year.status as FyStatus] ?? year.status}. La clasificación EP / EM define las dispensas de exposición; dejá escrito el fundamento.${priorFyNumber && !year.number ? ` Según el PDF del EECC anterior (ejercicio N° ${priorFyNumber}), este sería el N° ${priorFyNumber + 1}.` : ""}`}
                    fields={[
                        { name: "number", label: "N° de ejercicio económico", type: "number", width: 90 },
                        { name: "entitySize", label: "Clasificación del ente", type: "select", options: opts(ENTITY_SIZES, ENTITY_SIZE_LABEL) },
                        { name: "entitySizeBasis", label: "Fundamento de la clasificación", type: "textarea" },
                        { name: "auditorId", label: "Contador firmante (recibe el aviso si se reabre el ejercicio)", type: "select", options: auditors.map((a) => ({ value: a.id, label: a.email ? a.fullName : `${a.fullName} (sin correo)` })) },
                    ]}
                    initial={toValues({ number: year.number, entitySize: year.entitySize, entitySizeBasis: year.entitySizeBasis, auditorId: year.auditorId })} />
            )}

            <RecordList formId="partners" title="Socios / accionistas" baseUrl={`${api}/partners`} canEdit={canEdit} empty="Sin socios cargados."
                rows={data.partners.map((p) => ({ ...toValues(p), id: p.id }))}
                columns={[{ label: "Nombre", field: "fullName" }, { label: "CUIT", field: "cuit" }, { label: "Participación %", field: "sharePercent" }, { label: "Parte relacionada", field: "relatedParty", bool: true }]}
                fields={[
                    { name: "fullName", label: "Nombre y apellido / razón social", type: "text", required: true, width: 280 },
                    { name: "cuit", label: "CUIT", type: "text", required: true, width: 140 },
                    { name: "sharePercent", label: "Participación %", type: "text", width: 100 },
                    { name: "relatedParty", label: "Parte relacionada", type: "checkbox", defaultValue: true },
                ]} />

            <RecordList formId="officers" title="Administración" baseUrl={`${api}/officers`} canEdit={canEdit} empty="Sin administradores cargados."
                intro="Quien firma los EECC por la sociedad sale de acá."
                rows={data.officers.map((o) => ({ ...toValues(o), id: o.id }))}
                columns={[{ label: "Nombre", field: "fullName" }, { label: "Cargo", field: "position" }, { label: "Desde", field: "mandateFrom" }, { label: "Hasta", field: "mandateTo" }, { label: "Firma EECC", field: "signsStatements", bool: true }]}
                fields={[
                    { name: "fullName", label: "Nombre y apellido", type: "text", required: true, width: 260 },
                    { name: "cuit", label: "CUIT", type: "text", required: true, width: 140 },
                    { name: "position", label: "Cargo (como se imprime)", type: "text", required: true, placeholder: "Administrador titular" },
                    { name: "mandateFrom", label: "Mandato desde", type: "date" },
                    { name: "mandateTo", label: "Mandato hasta", type: "date" },
                    { name: "signsStatements", label: "Firma los EECC", type: "checkbox" },
                ]} />

            <RecordList formId="minutes" title="Actas" baseUrl={`${api}/minutes`} canEdit={canEdit} empty="Sin actas cargadas."
                rows={data.minutes.map((m) => ({ ...toValues(m), id: m.id }))}
                columns={[{ label: "Fecha", field: "heldOn" }, { label: "Órgano", field: "kind", options: opts(MINUTE_KINDS, MINUTE_KIND_LABEL) }, { label: "Temas", field: "topics" }]}
                fields={[
                    { name: "kind", label: "Órgano", type: "select", required: true, options: opts(MINUTE_KINDS, MINUTE_KIND_LABEL) },
                    { name: "heldOn", label: "Fecha", type: "date", required: true },
                    { name: "topics", label: "Temas tratados", type: "textarea", required: true },
                    { name: "resolutions", label: "Resoluciones", type: "textarea" },
                    { name: "documentUrl", label: "Enlace al acta (https)", type: "text", width: 360 },
                ]} />

            <RecordList formId="capital" title="Capital" baseUrl={`${api}/capital`} canEdit={canEdit} empty="Sin movimientos de capital."
                intro="Suscripción, integración, aumentos y reducciones. Arma la composición del capital de «Datos de la entidad»."
                rows={data.capital.map((x) => ({ ...toValues(x), id: x.id }))}
                columns={[{ label: "Fecha", field: "date" }, { label: "Movimiento", field: "kind", options: opts(CAPITAL_KINDS, CAPITAL_KIND_LABEL) }, { label: "Clase", field: "shareClass" }, { label: "Cantidad", field: "quantity" }, { label: "V/N", field: "nominalValue" }, { label: "Suscripto", field: "subscribedAmount" }, { label: "Integrado", field: "paidInAmount" }]}
                fields={[
                    { name: "kind", label: "Movimiento", type: "select", required: true, options: opts(CAPITAL_KINDS, CAPITAL_KIND_LABEL) },
                    { name: "date", label: "Fecha", type: "date", required: true },
                    { name: "shareClass", label: "Clase de acciones / cuotas", type: "text", required: true, placeholder: "Ordinarias de 1 voto" },
                    { name: "quantity", label: "Cantidad", type: "text", required: true, width: 120 },
                    { name: "nominalValue", label: "Valor nominal", type: "text", required: true, width: 110 },
                    { name: "subscribedAmount", label: "Importe suscripto", type: "text", width: 130 },
                    { name: "paidInAmount", label: "Importe integrado", type: "text", width: 130 },
                    { name: "minuteId", label: "Acta", type: "select", options: minuteOpts },
                ]} />

            <RecordList formId="contributions" title="Aportes irrevocables" baseUrl={`${api}/contributions`} canEdit={canEdit} empty="Sin aportes irrevocables."
                intro="La fecha de integración es la real (de ella parte el ajuste por inflación)."
                rows={data.contributions.map((x) => ({ ...toValues(x), id: x.id }))}
                columns={[{ label: "Integración", field: "integratedOn" }, { label: "Socio", field: "partnerId", options: partnerOpts }, { label: "Importe", field: "amount" }, { label: "Medio", field: "medium", options: opts(MEDIUMS, MEDIUM_LABEL) }, { label: "Acuerdo", field: "agreementOn" }]}
                fields={[
                    { name: "partnerId", label: "Socio", type: "select", required: true, options: partnerOpts },
                    { name: "integratedOn", label: "Fecha de integración", type: "date", required: true },
                    { name: "amount", label: "Importe", type: "text", required: true, width: 140 },
                    { name: "medium", label: "Medio", type: "select", required: true, options: opts(MEDIUMS, MEDIUM_LABEL) },
                    { name: "agreementOn", label: "Fecha del acuerdo", type: "date" },
                    { name: "agreementUrl", label: "Enlace al acuerdo (https)", type: "text", width: 320 },
                    { name: "approvalMinuteId", label: "Acta de aceptación", type: "select", options: minuteOpts },
                    { name: "conversionTerms", label: "Condiciones de capitalización", type: "textarea" },
                ]} />

            <RecordList formId="loans" title="Préstamos de socios" baseUrl={`${api}/loans`} canEdit={canEdit} empty="Sin préstamos de socios."
                rows={data.loans.map((x) => ({ ...toValues(x), id: x.id }))}
                columns={[{ label: "Fecha", field: "date" }, { label: "Socio", field: "partnerId", options: partnerOpts }, { label: "Sentido", field: "direction", options: opts(LOAN_DIRECTIONS, LOAN_DIRECTION_LABEL) }, { label: "Importe", field: "amount" }, { label: "No exigibilidad", field: "nonDemandAgreementOn" }]}
                fields={[
                    { name: "partnerId", label: "Socio", type: "select", required: true, options: partnerOpts },
                    { name: "date", label: "Fecha", type: "date", required: true },
                    { name: "direction", label: "Sentido", type: "select", required: true, options: opts(LOAN_DIRECTIONS, LOAN_DIRECTION_LABEL) },
                    { name: "amount", label: "Importe", type: "text", required: true, width: 140 },
                    { name: "interestRate", label: "Tasa", type: "text" },
                    { name: "term", label: "Plazo", type: "text" },
                    { name: "nonDemandAgreementOn", label: "Acuerdo de no exigibilidad", type: "date", help: "Fundamenta la clasificación como no corriente." },
                    { name: "agreementUrl", label: "Enlace al acuerdo (https)", type: "text", width: 320 },
                ]} />
        </div>
    );
}
