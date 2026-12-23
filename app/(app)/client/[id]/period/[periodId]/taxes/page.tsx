import {statementMatches} from "@/lib/iibb-statement";
import {iibbDestination} from "@/lib/iibb-export/destination";
import {Decision,Lots} from "./decision";
import { Sifere } from "./sifere";
import { fiscalObservation } from "@/lib/fiscal-observation";
import { reviewIibb } from "@/lib/iibb-review";
import { possibleDuplicates } from "@/lib/invoice-perceptions";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import { voucherDisplayLabel } from "@/lib/invoice-model";
import Link from "next/link";
import { FilterTable } from "@/app/(app)/_components/column-filters";
import { TaxRecordsImport } from "./_components/tax-records-import";
import { InvoicePerceptionsSync } from "./_components/invoice-perceptions-sync";
import { IibbDeductionsImport } from "./_components/iibb-deductions-import";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_CREATE, ROLES_DELETE, ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney, formatUtcDate } from "@/lib/format";
import { describeTaxRecordType } from "@/lib/tax-types";
import { taxEditHref, taxRowLabel } from "@/lib/tax-form-client";
import { ExcludeTax } from "./_components/exclude-tax";
import { CarryPerception } from "./_components/carry-perception";
import { carriedFrom, carryText, monthLabel } from "@/lib/perception-carry";
import { TaxRowActions } from "./_components/tax-row-actions";
import { isPeriodClosed } from "@/lib/period-status";
import { summarizeIibbDeductions, IIBB_SUMMARY_CONCEPTS, type IibbSummaryCell } from "@/lib/iibb-deductions-summary";

/** Conceptos que admiten decisión documental (los mismos que acepta la API). */
const DECIDABLE = ["PERCEPCION IIBB", "RETENCION IIBB", "SIRCREB", "SIRTAC", "PERCEPCION IVA", "RETENCION IVA"];

export const dynamic = "force-dynamic";

/** Rótulo del catálogo; un tipo histórico desconocido se muestra marcado y con su valor original. */
function TaxTypeCell({ type }: { type: string }) {
    const d = describeTaxRecordType(type);
    if (d.known) return <>{d.label}</>;
    return (
        <>
            <strong>Tipo no reconocido</strong> <span>({d.value})</span>
        </>
    );
}

export default async function TaxesPage({ params }: { params: Promise<{ id: string; periodId: string }> }) {
    const { id, periodId } = await params;

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, period } = await requirePeriodAccess(profileId, periodId, ROLES_READ, {
            expectClientId: id,
        });
        const taxes = await prisma.taxRecord.findMany({
            where: { periodId, organizationId },
            orderBy: { date: "desc" },
        });
        const purchases = await prisma.invoice.findMany({
            where:{organizationId,periodId,category:"PURCHASES",OR:[{vatPerceptionAmount:{not:null}},{linkedTaxRecords:{some:{type:"PERCEPCION IVA"}}},{iibbPerceptionAmount:{not:null}},{otherTaxesAmount:{gt:0}},{linkedTaxRecords:{some:{type:"PERCEPCION IIBB"}}}]},
            select:{id:true,pointOfSale:true,number:true,counterpartyDocNumber:true,counterpartyName:true,voucherCode:true,voucherDate:true,date:true,vatPerceptionAmount:true,iibbPerceptionAmount:true,otherTaxesAmount:true}
        });
        const client=await prisma.client.findFirst({where:{organizationId,id},select:{iibbRegistration:true,jurisdictions:{select:{jurisdictionCode:true}}}});
        const dest=iibbDestination(client);
        const refs=taxes.filter(t=>t.type==="PERCEPCION IIBB"&&t.importSource&&!t.invoiceId&&!t.evidence);
        const dates=[...new Set(refs.map(t=>t.date.getTime()))].map(ms=>new Date(ms));
        const moves=dates.length ? await prisma.bankMovement.findMany({
            where:{organizationId,clientId:id,OR:[{date:{in:dates}},{originDate:{in:dates}}],
                description:{contains:"perc",mode:"insensitive"}},
            select:{id:true,date:true,originDate:true,amount:true,usdAmount:true,description:true,financialAccountId:true,
                financialAccount:{select:{kind:true,label:true,currency:true}}}
        }):[];
        const matches=statementMatches(taxes,moves);
        // Excluidas de IIBB: a qué período posterior abierto se pueden pasar y cuáles ya se pasaron.
        const excluded=taxes.filter(t=>t.type==="PERCEPCION IIBB"&&t.review==="REJECTED");
        const own=excluded.length?await prisma.period.findFirst({where:{id:periodId,organizationId},select:{month:true,year:true}}):null;
        const [later,copies]=own?await Promise.all([
            prisma.period.findMany({where:{organizationId,clientId:id,status:"OPEN",OR:[{year:{gt:own.year}},{year:own.year,month:{gt:own.month}}]},orderBy:[{year:"asc"},{month:"asc"}],select:{id:true,month:true,year:true}}),
            prisma.taxRecord.findMany({where:{organizationId,type:"PERCEPCION IIBB",period:{clientId:id},evidence:{startsWith:"PER#"}},select:{evidence:true,period:{select:{id:true,month:true,year:true}}}}),
        ]):[[],[]];
        const carried=new Map(copies.map(c=>[carriedFrom(c.evidence),c.period]));
        return { later:later.map(p=>({id:p.id,label:monthLabel(p)})),carried, jurisdictions:client?.jurisdictions?.map(j=>j.jurisdictionCode)??[],dest,matches,purchases, taxes, role, closed: isPeriodClosed(period.status) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { taxes, role, closed } = guard.data;

    // La API sigue siendo la autoridad; esto sólo decide qué se ofrece. Período
    // cerrado: sólo consulta.
    const canCreate = ROLES_CREATE.includes(role) && !closed;
    const canEdit = ROLES_UPDATE.includes(role) && !closed;
    const canDelete = ROLES_DELETE.includes(role) && !closed;
    // Escribe sólo en el período de destino: también vale con éste cerrado.
    const canCarry = ROLES_CREATE.includes(role);
    const showActions = canEdit || canDelete;
    const byInvoice = new Map(guard.data.purchases.map(i=>[i.id,i]));
    const observations = new Map(taxes.map(t=>[t.id, fiscalObservation(t, t.invoiceId ? byInvoice.get(t.invoiceId) : undefined)]));
    // Tomadas del comprobante que no se computaron solas: el motivo y con qué podrían repetirse.
    const loose=taxes.filter(t=>!t.fromInvoice&&!t.invoiceId&&t.review!=="REJECTED");
    const toReview=taxes.filter(t=>t.fromInvoice&&t.review==="PENDING").map(t=>({t,inv:t.invoiceId?byInvoice.get(t.invoiceId):undefined,twins:possibleDuplicates(t,loose),
        chooses:t.type==="PERCEPCION IIBB"&&guard.data.jurisdictions.length>1}));
    const toReviewIds=new Set(toReview.map(r=>r.t.id));
    const review=reviewIibb(guard.data.purchases,taxes);
    const pending=review.filter(r=>r.issues.length);
    const iibbSummary = summarizeIibbDeductions(taxes.filter(t=>!["PENDING","REJECTED"].includes(t.review)));
    const CONCEPT_LABEL: Record<string, string> = { "RETENCION IIBB": "Retenciones", "PERCEPCION IIBB": "Percepciones", SIRCREB: "SIRCREB", SIRTAC: "SIRTAC" };
    const money = (d: IibbSummaryCell["total"]) => `$${formatMoney(d.toFixed(2))}`;
    const cellTitle = (c: IibbSummaryCell) => `Informado por el fisco ${money(c.byOrigin.reported)} · tomado de compras ${money(c.byOrigin.purchases)} · carga manual ${money(c.byOrigin.manual)}`;

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                    <Link href={`/client/${id}/period/${periodId}`} style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                        &larr; Volver al período
                    </Link>
                    <h1>Retenciones y Percepciones</h1>
                </div>
                {canCreate && (
                    <Link href={`/client/${id}/period/${periodId}/taxes/new`} className="btn btn-primary">
                        Nueva Retención/Percepción
                    </Link>
                )}
                {closed && <span role="status" style={{ color: "var(--secondary)" }}>Período cerrado: sólo consulta</span>}
            </div>

            {canEdit && <InvoicePerceptionsSync periodId={periodId} />}
            {canCreate && <details className="card" open={taxes.length===0} style={{marginBottom:"var(--spacing-md)"}}>
                <summary>Importar archivos de ARCA o del fisco provincial</summary>
                <p className="muted text-sm">Las importaciones oficiales válidas se computan por el importe informado, aun con diferencias o sin compra vinculada. Las observaciones aparecen en la lista.</p>
                <div><TaxRecordsImport periodId={periodId} /><IibbDeductionsImport periodId={periodId} /></div>
            </details>}

            <div id="control-documental">
            {toReview.length>0 && <section className="card" aria-labelledby="percepciones-a-revisar" style={{marginBottom:"var(--spacing-md)"}}>
                <h2 id="percepciones-a-revisar">Percepciones para revisar ({toReview.length})</h2>
                <p>Vienen en comprobantes de compra y todavía no se computan. Cotejalas con el comprobante físico y decidí.</p>
                {toReview.map(({t,inv,twins,chooses})=>{
                    const number=inv?String(inv.pointOfSale).padStart(5,"0")+"-"+String(inv.number).padStart(8,"0"):"";
                    return <div key={t.id} style={{borderTop:"1px solid var(--border)",padding:"var(--spacing-sm) 0"}}>
                        <strong>{formatUtcDate(t.date)} · {inv?.voucherCode?voucherDisplayLabel(inv.voucherCode)+" ":""}{number} · {inv?.counterpartyName??t.agentCuit} · {t.type==="PERCEPCION IIBB"?"IIBB":"IVA"} {money(t.amount)}</strong>
                        {t.invoiceId&&<> <Link href={`/client/${id}/period/${periodId}/purchases/${t.invoiceId}/edit`}>Ver comprobante</Link></>}
                        {twins.length>0&&<p>Puede estar repetida: el mismo agente tiene {twins.length===1?"otra percepción informada":"otras percepciones informadas"} sin cruzar con ninguna compra ({twins.map(x=>[formatUtcDate(x.date),x.voucherNumber,money(x.amount)].filter(Boolean).join(" · ")).join("; ")}). Si es la misma, tocá «Excluir»; si es otra, «Computar».</p>}
                        {chooses&&<p>El comprobante importado no informa la jurisdicción. Elegí la que figura en el comprobante físico y tocá «Computar».</p>}
                        {twins.length===0&&!chooses&&<p>{t.reviewer?"Se dejó pendiente a mano.":"Tocá «Conciliar con las compras»: se computa sola."}</p>}
                        {canEdit&&<Decision period={periodId} record={t.id} version={t.updatedAt.toISOString()} missing={[]} suggestion={"Comprobante "+number+" revisado"}
                            jurisdictions={chooses?guard.data.jurisdictions.map(code=>({code,label:jurisdictionLabel(code)})):undefined}/>}
                    </div>;})}
            </section>}
            <section className="card" aria-labelledby="registros" style={{ padding: 0, marginBottom: "var(--spacing-md)" }}>
                <h2 id="registros" className="list-title">Registros del período ({taxes.length})</h2>
                <p className="muted text-sm" style={{ padding: "0 var(--spacing-md) var(--spacing-md)" }}>«Excluir» deja el registro fuera del cálculo sin borrarlo; podés volver a computarlo cuando quieras. Las tachadas no se suman.</p>
                <FilterTable className="table table-cards" empty="No hay registros."
                    columns={[{ key: "fecha", label: "Fecha", kind: "date" }, { key: "tipo", label: "Tipo", kind: "options" }, { key: "descripcion", label: "Descripción" }, { key: "estado", label: "Estado", kind: "options" },
                        { key: "monto", label: "Monto", kind: "amount", num: true }, ...(showActions ? [{ key: "acciones", label: "Acciones", plain: true }] : [])]}
                    rows={taxes.map((tax) => {
                                const date = formatUtcDate(tax.date);
                                const typeInfo = describeTaxRecordType(tax.type);
                                const typeText = typeInfo.known ? typeInfo.label : `Tipo no reconocido (${typeInfo.value})`;
                                const updatedAt = tax.updatedAt.toISOString();
                                const excluded = tax.review === "REJECTED";
                                const carriedTo = guard.data.carried.get(tax.id);
                                const jurisdiction = tax.jurisdictionCode ? `Jurisdicción ${tax.jurisdictionCode}` : "";
                                return { id: tax.id, cells: {
                                    fecha: date, tipo: typeText, monto: formatMoney(tax.amount.toFixed(2)),
                                    descripcion: [tax.description, tax.agentCuit, tax.voucherNumber, tax.certificateNumber, jurisdiction, observations.get(tax.id)].filter(Boolean).join(" "),
                                    estado: excluded ? "Excluida" : tax.review === "PENDING" ? "Pendiente" : "Se computa",
                                }, node: (
                                    <tr className={excluded || tax.review === "PENDING" ? "is-out" : undefined}>
                                        <td data-label="Fecha" className="nowrap">{date}</td>
                                        <td data-label="Tipo">
                                            <TaxTypeCell type={tax.type} />
                                        </td>
                                        <td data-label="Descripción">
                                            {tax.description}
                                            {observations.get(tax.id) && <p className="text-sm" style={{color:"var(--warning)"}}>Observación · {observations.get(tax.id)}</p>}
                                            {tax.fromInvoice && <> <span className="badge badge-info">Del comprobante</span></>}
                                            {!tax.fromInvoice && tax.invoiceId && <> <span className="badge badge-success">Vinculada a la compra</span></>}
                                            {jurisdiction && <> <span className="badge badge-plain">{jurisdiction}</span></>}
                                            {excluded && <>{tax.evidence && <p className="muted text-sm">Motivo: {carryText(tax.evidence)}</p>}</>}
                                            {carriedTo
                                                ? <p className="text-sm">Se computa en <Link href={`/client/${id}/period/${carriedTo.id}/taxes`}>{monthLabel(carriedTo)}</Link>.</p>
                                                : canCarry && excluded && tax.type === "PERCEPCION IIBB" && !tax.importSource?.startsWith("MOV#") && <CarryPerception record={tax.id} version={updatedAt} periods={guard.data.later} />}
                                        </td>
                                        <td data-label="Estado">{excluded ? <span className="badge badge-error">Excluida: no se computa</span> : tax.review === "PENDING" ? <span className="badge badge-warning">Pendiente: no se computa</span> : "Se computa"}</td>
                                        <td className="num" data-label="Monto">${formatMoney(tax.amount.toFixed(2))}</td>
                                        {showActions && (
                                            <td data-label="Acciones">
                                                <div className="row-actions">
                                                {canEdit && !carriedTo && DECIDABLE.includes(tax.type) && <ExcludeTax key={`x-${updatedAt}`} periodId={periodId} record={tax.id} version={updatedAt} label={taxRowLabel(typeText, date)} excluded={excluded} />}
                                                <TaxRowActions
                                                    key={`${tax.id}-${updatedAt}`}
                                                    taxId={tax.id}
                                                    updatedAt={updatedAt}
                                                    label={taxRowLabel(typeText, date)}
                                                    editHref={canEdit && !carriedTo && !carriedFrom(tax.evidence) ? taxEditHref(id, periodId, tax.id) : null}
                                                    canDelete={canDelete && !carriedTo && !tax.fromInvoice}
                                                />
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                ) };
                            })} />
            </section>
            <details className="card" open={taxes.some(t=>t.importSource?.startsWith("MOV#")) || guard.data.matches.size>0 || taxes.some(t=>t.review==="PENDING")}><summary>Control documental · {taxes.filter(t=>t.importSource?.startsWith("MOV#")&&t.review==="REPORTED").length} computadas con extracto pendientes de cruce · {taxes.filter(t=>t.review==="PENDING").length} pendientes · {guard.data.matches.size} coincidencias con extractos o tarjetas</summary>
                <p>Pendientes y excluidas quedan fuera del cálculo. Los registros históricos conservan el tratamiento anterior hasta su revisión. Si cambia el importe, revisá el respaldo nuevamente.</p>
                {taxes.filter(t=>DECIDABLE.includes(t.type)&&!toReviewIds.has(t.id)).sort((a,b)=>Number(b.review==="PENDING")-Number(a.review==="PENDING")).map(t=><details key={t.id} open={guard.data.matches.has(t.id)}>
                    <summary>{guard.data.matches.has(t.id)?"Revisar movimiento · ":""}{t.date.toISOString().slice(0,10)} · {t.jurisdictionCode} {t.type} · {t.agentCuit} · {t.voucherNumber??t.certificateNumber} · {money(t.amount)} · {{PENDING:"Pendiente",REPORTED:"Informada",APPROVED:"Aprobada",REJECTED:"Excluida",LEGACY:"Histórica"}[t.review]}</summary>
                    <p>{t.importSource?.startsWith("MOV#")?"Extracto · "+(t.review==="REPORTED"?"Computada · conciliación pendiente":"Revisar conciliación")+" · "+t.importSource:t.importSource??(t.fromInvoice?"Compra":t.description?.includes("de ARCA)")?"ARCA":"Manual")} · {t.description} · {carryText(t.evidence)} {t.reviewedAt?.toISOString().slice(0,10)}</p>
                    {guard.data.matches.has(t.id)&&<p>Coincidencia de fecha e importe · {guard.data.matches.get(t.id)!.financialAccount.kind==="CARD"?"Tarjeta":"Extracto"} · {guard.data.matches.get(t.id)!.financialAccount.label} · {guard.data.matches.get(t.id)!.description}. Verificá el respaldo antes de computar.</p>}
                    {canEdit&&<Decision suggestion={guard.data.matches.has(t.id)?"MOV#"+guard.data.matches.get(t.id)!.id+" "+guard.data.matches.get(t.id)!.financialAccount.label:undefined} missing={t.type.endsWith(" IVA")?[]:(["agentCuit",...(t.type==="SIRCREB"?["bankExtra","cbu"]:["baseAmount",...((t.type==="RETENCION IIBB"||t.type==="SIRTAC")?["certificateNumber"]:[]),...(!t.invoiceId?["pointOfSale","voucherKind","voucherLetter","voucherNumber"]:[])])] as const).filter(k=>!t[k as keyof typeof t])} period={periodId} record={t.id} version={t.updatedAt.toISOString()}/>}
                    {guard.data.carried.has(t.id)
                        ?<p>Se computa en <Link href={`/client/${id}/period/${guard.data.carried.get(t.id)!.id}/taxes`}>{monthLabel(guard.data.carried.get(t.id)!)}</Link>.</p>
                        :canCarry&&t.type==="PERCEPCION IIBB"&&t.review==="REJECTED"&&!t.importSource?.startsWith("MOV#")&&<CarryPerception record={t.id} version={t.updatedAt.toISOString()} periods={guard.data.later}/>}
                </details>)}
            </details>
            </div>
            {guard.data.dest&&<Lots period={periodId} dest={guard.data.dest}/>}
            <Sifere key={periodId+taxes.map(t=>t.updatedAt.toISOString()).join(",")} records={taxes.filter(t=>["PERCEPCION IIBB","RETENCION IIBB","SIRCREB"].includes(t.type)).map(t=>({code:t.jurisdictionCode,type:t.type,amount:t.amount.times(100).toFixed(0),reported:!!t.importSource}))}/>
            {review.length>0 && <section className="card">
                <h2>Conciliación de IIBB · facturas, tickets y certificados</h2>
                <p>{pending.length} registros para revisar de {review.length}. Verificá primero que hayas importado el detalle del organismo y sincronizado las compras.</p>
                <p>Sin cruce confirmado puede haber una deducción ya registrada. Revisá el respaldo y la jurisdicción antes de volver a cargarla. Los otros tributos requieren desglose. Este control no modifica la liquidación.</p>
                {[pending,review.filter(r=>!r.issues.length)].map((group,k)=>group.length>0 && <details key={k} open={k===0}>
                    <summary>{k?"Vinculadas con igual importe":"Pendientes de control"} ({group.length})</summary>
                    <div style={{overflowX:"auto"}}><FilterTable columns={[{key:"fecha",label:"Fecha",kind:"date"},{key:"jur",label:"Jur.",kind:"options"},{key:"concepto",label:"Concepto",kind:"options"},{key:"agente",label:"Agente"},{key:"ref",label:"Comprobante o certificado"},{key:"origen",label:"Origen",kind:"options"},{key:"compra",label:"IIBB compra",kind:"amount"},{key:"registrado",label:"Registrado",kind:"amount"},{key:"control",label:"Control"}]}
                        rows={group.map((r,i)=>({id:String(i),cells:{fecha:r.date?formatUtcDate(r.date):"—",jur:r.code??"—",concepto:r.type,agente:r.agent??"—",ref:r.ref||r.note||"—",origen:r.source,compra:r.physical?money(r.physical):"—",registrado:r.amount?money(r.amount):"—",control:r.issues.join(" · ")||"Coincide"},node:<tr>
                        <td>{r.date?formatUtcDate(r.date):"—"}</td><td>{r.code??"—"}</td><td>{r.type}</td><td>{r.agent??"—"}</td>
                        <td>{r.ref||r.note||"—"}</td><td>{r.source}</td><td>{r.physical?money(r.physical):"—"}</td>
                        <td>{r.amount?money(r.amount):"—"}</td><td>{r.issues.join(" · ")||"Coincide"}</td>
                    </tr>}))}/></div>
                </details>)}
            </section>}

            {iibbSummary.length > 0 && (
                <section className="card" aria-labelledby="iibb-summary" style={{ marginBottom: "var(--spacing-lg)" }}>
                    <h2 id="iibb-summary" style={{ fontSize: "1.125rem", fontWeight: 600, marginBottom: "var(--spacing-xs)" }}>Deducciones de IIBB por jurisdicción</h2>
                    <p style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-sm)" }}>
                        Para controlar contra los resúmenes del fisco (SIRCREB, SIRTAC, e-SICOL, SIFERE). Debajo de cada importe, cuánto informó el fisco, cuánto se tomó de las compras y cuánto se cargó a mano.
                    </p>
                    <div className="table-wrap">
                        <table className="table" aria-label="Deducciones de IIBB por jurisdicción">
                            <thead><tr><th>Jurisdicción</th>{IIBB_SUMMARY_CONCEPTS.map((c) => <th key={c} className="num">{CONCEPT_LABEL[c]}</th>)}<th className="num">Total</th></tr></thead>
                            <tbody>
                                {iibbSummary.map((row) => (
                                    <tr key={row.jurisdictionCode ?? "sin"}>
                                        <td>{row.jurisdictionCode ?? "Sin jurisdicción"}</td>
                                        {IIBB_SUMMARY_CONCEPTS.map((c) => {
                                            const cell = row.cells[c];
                                            return (
                                                <td key={c} className="num" title={cell.count > 0 ? cellTitle(cell) : undefined}>
                                                    {cell.count > 0 ? (
                                                        <>
                                                            {money(cell.total)}
                                                            <div style={{ fontSize: "0.75rem", color: "var(--secondary)" }}>
                                                                {([["fisco", cell.byOrigin.reported], ["compras", cell.byOrigin.purchases], ["manual", cell.byOrigin.manual]] as const)
                                                                    .filter(([, v]) => !v.isZero())
                                                                    .map(([k, v]) => `${k} ${money(v)}`).join(" · ")}
                                                            </div>
                                                        </>
                                                    ) : "—"}
                                                </td>
                                            );
                                        })}
                                        <td className="num"><strong>{money(row.total)}</strong></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
        </div>
    );
}
