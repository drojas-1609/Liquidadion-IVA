import {syncFiscal} from "@/lib/bank-statements/fiscal-service";
import {validCuit} from "@/lib/tax-import/common";
import {lockTaxRecordForUpdate} from "@/lib/tax-record-lock";
import { matchesConsulta } from "@/lib/iibb-import/formats";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { lockClientTaxIdentity } from "@/lib/tax-identity";
import { MANUAL_IIBB, reconcileInvoicePerceptions } from "@/lib/invoice-perceptions";
import { buildIibbImportPreview, iibbImportDescription, registeredIibbDeductions, type IibbImportPreview } from "@/lib/iibb-import/service";
import {
    requireAuthenticatedProfile,
    resolveActiveOrganization,
    requireOrganizationRole,
    requirePeriodAccess,
    parseJsonBody,
    withApiAuthz,
} from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_CREATE, ROLES_UPDATE } from "@/lib/auth/roles";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { assertNotCarried, carriedFrom, carryEvidence } from "@/lib/perception-carry";
import { backupAfterImport } from "@/lib/drive/backup-service";

type Ctx = { params: Promise<{ id: string }> };

const MAX_BYTES = 512 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function decode(v: unknown): Uint8Array {
    if (typeof v !== "string" || v.length === 0 || v.length % 4 !== 0 || !BASE64_RE.test(v)) throw new ValidationError("archivo requerido (base64)", "file");
    const bytes = Uint8Array.from(Buffer.from(v, "base64"));
    if (bytes.length > MAX_BYTES) throw new ValidationError("archivo demasiado grande (máximo 512 KB)", "file");
    return bytes;
}

// POST /api/periods/[id]/iibb-import — retenciones, percepciones y recaudaciones
// bancarias de IIBB informadas por el fisco (e-SICOL / Rentas Ciudad de AGIP,
// Santa Cruz; lib/iibb-import). El formato se reconoce por su estructura.
//  - { file, confirm: false } -> vista previa (sin escribir).
//  - { file, confirm: true, token } -> transacción: lockPeriodForWrite ->
//    lockClientTaxIdentity -> relectura de lo registrado para el cliente BAJO el
//    bloqueo -> la misma vista previa; token distinto: 409 sin escribir -> alta
//    de las filas OK -> conciliación con las percepciones de las compras (la
//    informada reemplaza a la tomada del comprobante; lib/invoice-perceptions,
//    en tramos: `pending` si quedó trabajo) + AuditLog taxrecord.iibb_import
//    (formato, conteos y huella; sin importes, CUIT ni CBU).
function checkSifereFile(preview:IibbImportPreview,name:unknown,period:{client:{cuit:string};month:number;year:number}){
    if(preview.format==="SIFERE_CONSULTAS"){
        if(!matchesConsulta(name,period.client.cuit,period.year,period.month))
            throw new ValidationError("Verificá el CUIT y período del archivo retencionesExport_CUIT_AAAAMM.txt.","file");
        return;
    }
    if(preview.format!=="SIFERE_SIRCREB")return;
    const parts=typeof name==="string"?/^(\d{11})_(\d{4})_(\d{1,2})_\d+-sircreb_recaudaciones(?: \(\d+\))?\.txt$/i.exec(name):null;
    if(!parts||parts[1]!==period.client.cuit.replace(/[- ]/g,"")||Number(parts[2])!==period.year||Number(parts[3])!==period.month)
        throw new ValidationError("Usá el TXT original de SIFERE con CUIT y período coincidentes en el nombre.","file");
}

export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CREATE);
    const body = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("cuerpo inválido", "body");
    const file = decode(body.file);
    if (body.confirm !== undefined && typeof body.confirm !== "boolean") throw new ValidationError("confirm debe ser booleano", "confirm");
    const confirm = body.confirm === true;
    if (confirm && (typeof body.token !== "string" || !/^[a-f0-9]{64}$/.test(body.token))) throw new ValidationError("token de vista previa requerido", "token");
    const access = await requirePeriodAccess(profileId, id, ROLES_CREATE);
    if (access.organizationId !== organizationId) throw new NotFoundError();

    if (!confirm) {
        const period = await prisma.period.findFirst({ where: { id, organizationId }, select: { client:{select:{cuit:true,iibbRegistration:true,jurisdictions:{select:{jurisdictionCode:true}}}}, month: true, year: true } });
        if (!period) throw new NotFoundError();
        const preview = buildIibbImportPreview(file, period, await registeredIibbDeductions(prisma, { organizationId, clientId: access.period.clientId }), id, body.perceptionsOnly===true);
        checkSifereFile(preview,body.fileName,period);
        return NextResponse.json(serialize(preview), { status: 200 });
    }

    const result = await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, id, organizationId);
        const period = await tx.period.findFirst({ where: { id, organizationId }, select: { client:{select:{cuit:true,iibbRegistration:true,jurisdictions:{select:{jurisdictionCode:true}}}}, month: true, year: true, clientId: true } });
        if (!period) throw new NotFoundError();
        await lockClientTaxIdentity(tx, organizationId, period.clientId);
        const preview = buildIibbImportPreview(file, period, await registeredIibbDeductions(tx, { organizationId, clientId: period.clientId }), id, body.perceptionsOnly===true);
        checkSifereFile(preview,body.fileName,period);
        if (preview.token !== body.token) throw new ConflictError("La vista previa ya no coincide con el período o con el archivo: generala de nuevo.");
        if (preview.fileErrors.length > 0 || !preview.format) throw new ValidationError(preview.fileErrors[0] ?? "formato no reconocido", "file");
        const format = preview.format;
        const ok = preview.rows.filter((r) => r.status === "OK");
        if (ok.length > 0) {
            await tx.taxRecord.createMany({
                data: ok.map((r) => ({
                    organizationId, periodId: id, type: r.type,
                    date: new Date(`${r.date}T00:00:00.000Z`), amount: r.amount!,
                    description: [iibbImportDescription(format), ...r.messages].join(" · ").slice(0, 240),
                    agentCuit: r.agentCuit, agentName: r.agentName,
                    voucherNumber: r.voucherNumber, certificateNumber: r.certificateNumber,
                    voucherKind: r.voucherKind, voucherLetter: r.voucherLetter, pointOfSale: r.pointOfSale,
                    baseAmount: r.baseAmount, cbu: r.cbu, bankExtra: r.rawBankExtra,
                    jurisdictionCode: r.jurisdictionCode, importSource: format, importIdentity: r.identity,
                    createdById: profileId, updatedById: profileId,
                })),
            });
        }
        const reconciled = ok.length > 0
            ? await reconcileInvoicePerceptions(tx, { organizationId, periodId: id, clientId: period.clientId, profileId })
            : { changes: 0, pending: false };
        if(ok.length)await syncFiscal(tx,{organizationId,clientId:period.clientId,profileId},{id,...period});
        await recordAudit(tx, {
            organizationId,
            actorProfileId: profileId,
            action: "taxrecord.iibb_import",
            targetType: "Period",
            targetId: id,
            metadata: { periodId: id, format, importedCount: ok.length, duplicateCount: preview.counts.DUPLICATE, reviewCount: preview.counts.REVIEW, errorCount: preview.counts.ERROR, fileSha256: preview.fileSha256 },
        });
        return { preview, imported: ok.length, reconciled };
    }, { maxWait: 5000, timeout: 10000 });

    await backupAfterImport(prisma, { organizationId, clientId: access.period.clientId, periodId: id, category: "IIBB_RET_PERC", source: "iibb-import", description: `IIBB ${result.preview.formatLabel ?? "RETENCIONES Y PERCEPCIONES"}`, bytes: file, profileId });
    return NextResponse.json({ ...serialize(result.preview), imported: result.imported, reconciled: result.reconciled }, { status: 201 });
});

function serialize(p: IibbImportPreview) {
    return {
        format: p.format,
        formatLabel: p.formatLabel,
        jurisdictionCode: p.jurisdictionCode,
        fileErrors: p.fileErrors,
        counts: p.counts,
        importableTotal: p.importableTotal,
        excludedTotal: p.excludedTotal,
        token: p.token,
        rows: p.rows.map((r) => ({
            jurisdictionCode:r.jurisdictionCode, line: r.line, status: r.status, messages: r.messages, type: r.type, date: r.date,
            agentCuit: r.agentCuit, agentName: r.agentName,
            voucher: [r.voucherKind, r.voucherLetter, r.pointOfSale, r.voucherNumber].filter(Boolean).join(" ") || null,
            certificateNumber: r.certificateNumber,
            // El CBU no viaja completo a la pantalla: alcanza con los últimos 4 para reconocerlo.
            cbuLast4: r.cbu ? r.cbu.slice(-4) : null,
            baseAmount: r.baseAmount ? r.baseAmount.toFixed(2) : null,
            amount: r.amount ? r.amount.toFixed(2) : null,
        })),
    };
}

export const PATCH = withApiAuthz(async(request:Request,ctx:Ctx)=>{
    const {id}=await ctx.params;
    const {profileId}=await requireAuthenticatedProfile();
    const {organizationId}=await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId,organizationId,ROLES_UPDATE);
    const access=await requirePeriodAccess(profileId,id,ROLES_UPDATE);
    if(access.organizationId!==organizationId)throw new NotFoundError();
    const b=await parseJsonBody(request) as Record<string,unknown>;
    if(!b||typeof b.record!=="string"||typeof b.evidence!=="string"||b.evidence.trim().length<4||b.evidence.length>240||
       (b.review!=="APPROVED"&&b.review!=="REJECTED"&&b.review!=="PENDING"))throw new ValidationError("Indicá la decisión y la referencia del respaldo.");
    const review=b.review,evidence=b.evidence.trim(),record=b.record;
    await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, id, organizationId);
        const locked = await lockTaxRecordForUpdate(tx, record, organizationId);
        if(!locked||locked.periodId!==id)throw new NotFoundError();
        const where={id:record,organizationId,periodId:id};
        const row=await tx.taxRecord.findFirst({where});
        if(!row)throw new NotFoundError();
        if(row.updatedAt.toISOString()!==b.version)throw new ConflictError("El registro cambió. Actualizá la pantalla.");
        if(!["PERCEPCION IIBB","RETENCION IIBB","SIRCREB","SIRTAC","PERCEPCION IVA","RETENCION IVA"].includes(row.type))throw new ValidationError("Concepto no admitido.");
        if(row.review==="REJECTED"&&review!=="REJECTED")await assertNotCarried(tx,organizationId,[record]);
        const origin=carriedFrom(row.evidence);
        const jurisdiction=typeof b.jurisdictionCode==="string"?b.jurisdictionCode.trim():"";
        if(jurisdiction){
            // La del comprobante no dice la jurisdicción: la elige quien revisa, entre las del cliente.
            if(row.type!=="PERCEPCION IIBB"||!row.fromInvoice||
               !await tx.clientJurisdiction.findFirst({where:{organizationId,clientId:access.period.clientId,jurisdictionCode:jurisdiction}}))throw new ValidationError("Elegí una jurisdicción del cliente.","jurisdictionCode");
            await tx.taxRecord.update({where,data:{jurisdictionCode:jurisdiction,description:MANUAL_IIBB,updatedById:profileId}});
        }
        if(review==="APPROVED"&&!row.type.endsWith(" IVA")&&!row.jurisdictionCode&&!jurisdiction)throw new ValidationError("Completá primero la jurisdicción.");
        const rules={agentCuit:/^\d{11}$/,pointOfSale:/^\d{1,5}$/,voucherNumber:/^\d{1,20}$/,certificateNumber:/^\d{1,16}$/,voucherKind:/^[FRCD]$/,voucherLetter:/^[ABCEMT]$/,baseAmount:/^\d{1,16}(\.\d{1,2})?$/,cbu:/^\d{22}$/,bankExtra:/^(CAP|CCP|[A-Z0-9]{6})$/};
        const fields:Record<string,string>={};
        for(const key of Object.keys(rules) as (keyof typeof rules)[]){
            const value=String(b[key]??"").trim().toUpperCase().replace(",",".");
            if(!value)continue;
            if(row.type.endsWith(" IVA")||row[key]!=null||!rules[key].test(value)||key==="agentCuit"&&!validCuit(value))throw new ValidationError("Revisá los datos adicionales del lote.",key);
            fields[key]=value;
        }
        if(Object.keys(fields).length)await tx.taxRecord.update({where,data:{...fields,updatedById:profileId}});
        await tx.taxRecord.update({where,data:{review,evidence:origin?carryEvidence(origin,evidence):evidence,reviewedAt:new Date(),reviewer:profileId,updatedById:profileId}});
        await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"tax.review",targetType:"TaxRecord",targetId:record,metadata:{periodId:id,kind:review}});
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json({ok:true});
});
