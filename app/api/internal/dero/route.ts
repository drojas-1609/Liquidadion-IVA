import {NextResponse} from "next/server";
import prisma from "@/lib/prisma";
import {deroBody} from "@/lib/dero-auth";
import {classifyDetail} from "@/lib/dero-detail";
import {fiscalFields,fiscalProfile} from "@/lib/iibb/fiscal-activities";
import {createHash} from "node:crypto";
import {destination,newPeriod} from "@/lib/dero-period";
import {resolveManualInvoice} from "@/lib/manual-invoice";
import {clientConditionCode} from "@/lib/client-condition";
import {buildInvoiceInputV2,buildPeriodInput} from "@/lib/api-input";
import {manualInvoiceColumns,manualInvoiceVatLines} from "@/lib/invoice-write";
import {lockPeriodForWrite} from "@/lib/period-lock";
import {assertNoSalesRangeOverlapUnderLock} from "@/lib/invoice-range";
import {withApiAuthz} from "@/lib/auth/authz";
import {recordAudit} from "@/lib/auth/audit";
import {ConflictError,ValidationError} from "@/lib/auth/errors";

export const POST = withApiAuthz(async(request:Request)=>{
    const raw=await deroBody(request);
    const clientId=process.env.DERO_CLIENT_ID,organizationId=process.env.DERO_ORG_ID,actorProfileId=process.env.DERO_OWNER_ID;
    // Exclusivamente códigos fijos en el registro privado. Respuesta pública uniforme.
    const denied=(reason:"SIGNED_BODY"|"CONFIG"|"ISSUER_FORMAT"|"ISSUER_MISMATCH"|"CLIENT_SCOPE"|"CLIENT_ISSUER"|"OWNER")=>{
        console.warn("[dero] denied",reason);
        return NextResponse.json({result:"denied"},{status:403,headers:{"Cache-Control":"no-store"}});
    };
    if(!raw)return denied("SIGNED_BODY");
    const issuer=process.env.DERO_ISSUER_CUIT;
    if(!clientId||!organizationId||!actorProfileId||!issuer||!/^\d{11}$/.test(issuer))return denied("CONFIG");
    let f;
    try{f=JSON.parse(raw)}catch{throw new ValidationError("Formato inválido.");}
    if(!f||typeof f.emisor!=="string"||!/^\d{11}$/.test(f.emisor))return denied("ISSUER_FORMAT");
    if(f.emisor!==issuer)return denied("ISSUER_MISMATCH");
    if(![1,3,6,8].includes(f.tipo)||!["0","10.5","21","27"].includes(f.rate)||
       typeof f.cae!=="string"||!/^\d{14}$/.test(f.cae)||!/^\d{4}-\d{2}-\d{2}$/.test(f.fecha)||
       ![f.neto,f.iva,f.total].every(x=>typeof x==="string"&&/^\d{1,16}\.\d{2}$/.test(x)))
        throw new ValidationError("Revisá el comprobante de origen.");
    const [year,month]=String(f.fecha).split("-").map(Number);
    const scope={organizationId,clientId};
    const date={year,month};
    if(!buildPeriodInput({clientId,...date}).ok)throw new ValidationError("Período inválido.");
    const owner={organizationId,profileId:actorProfileId,role:"OWNER",status:"ACTIVE"} as const;
    const clientData=await prisma.client.findFirst({where:{id:clientId,organizationId},select:{cuit:true,condition:true}});
    if(!clientData)return denied("CLIENT_SCOPE");
    if(clientData.cuit.replace(/\D/g,"")!==f.emisor)return denied("CLIENT_ISSUER");
    if(!await prisma.membership.findFirst({where:owner}))return denied("OWNER");
    const period=await prisma.period.findFirst({where:{...scope,...date}});
    if(period&&period.status!=="OPEN")throw new ConflictError("Período cerrado.");
    let periodId=period?.id??"";
    const parsed=buildInvoiceInputV2({contractVersion:2,category:"SALES",periodId:periodId||"pending",date:f.fecha,voucherCode:f.tipo,
        voucherVariant:f.tipo<6?"NONE":null,pointOfSale:f.pto_vta,number:f.numero,netAmount:f.neto,vatRate:f.rate,
        counterparty:{name:f.nombre,docType:f.doc_tipo,docNumber:f.doc_nro,vatConditionCode:f.condicion_iva},
        unidentifiedSale:f.doc_tipo===99?{mode:"INDIVIDUAL"}:null});
    if(!parsed.ok)throw new ValidationError(parsed.error,parsed.field);
    const input=parsed.data;
    const plan=resolveManualInvoice(input,clientConditionCode(clientData.condition));
    if(!plan.ok)throw new ValidationError(plan.error,plan.field);
    const resolved=plan.data;
    const duplicateWhere={...scope,category:"SALES" as const,voucherCode:input.voucherCode,pointOfSale:input.pointOfSale,number:input.number};
    const m=resolved.model;
    if(!m.voucherTotalAmount.eq(f.total)||!m.totalVatAmount.eq(f.iva)||!m.taxedNetAmount.eq(f.neto)||m.voucherTotalAmount.lte(0))
        throw new ConflictError("Diferencia con el original.");
    const fingerprint=createHash("sha256").update(JSON.stringify([organizationId,clientId,f.fecha,f.tipo,f.pto_vta,f.numero,f.cae,f.doc_tipo,f.doc_nro,f.condicion_iva,f.neto,f.iva,f.total,f.rate])).digest("hex");
    const review=await prisma.deroReview.findFirst({where:{...scope,fingerprint}});
    if(review?.invoiceId){
        if(await prisma.invoice.findFirst({where:{...duplicateWhere,id:review.invoiceId}}))return NextResponse.json({result:"same"});
        throw new ConflictError("Revisar comprobante ya imputado.");
    }
    if(!period){
        const latest=await prisma.period.findFirst({where:scope,orderBy:[{year:"desc"},{month:"desc"}]});
        if(review||destination(date,null,latest)==="review"){
            if(!review?.targetId){
                if(!review&&!await prisma.invoice.findFirst({where:duplicateWhere})){
                    await prisma.deroReview.upsert({where:{fingerprint},update:{},create:{...scope,fingerprint,date:f.fecha,
                        label:["Tipo",input.voucherCode,"·",input.pointOfSale,"-",input.number].join(" "),amount:f.total}});
                }
                throw new ConflictError("Pendiente de asignación en el resumen del cliente.");
            }
            periodId=review.targetId;
        }
    }
    const result=await prisma.$transaction(async tx=>{
        // Sólo para un mes inexistente se crea primero su fila dentro de la misma transacción.
        await lockPeriodForWrite(tx,periodId ||= await newPeriod(tx,{...scope,actorProfileId},date),organizationId);
        const target=await tx.period.findFirst({where:{id:periodId,...scope}});
        if(!target)throw new ConflictError("Destino no disponible.");
        if(target.year!==year||target.month!==month){
            if(!review||review.targetId!==periodId||!review.approvedBy||target.year*12+target.month<=year*12+month||
               await tx.period.findFirst({where:{...scope,...date}}))throw new ConflictError("Revisar imputación.");
        }
        if(!await tx.membership.findFirst({where:{organizationId,profileId:actorProfileId,role:"OWNER",status:"ACTIVE"}}))
            throw new ConflictError("Vinculación inactiva.");
        const client=await tx.client.findFirst({where:{organizationId,id:clientId},select:{cuit:true,condition:true}});
        if(client?.condition!==clientData.condition||client?.cuit.replace(/\D/g,"")!==f.emisor)throw new ConflictError("Revisá el emisor.");
        const old=await tx.invoice.findFirst({where:duplicateWhere});
        if(old){
            if(old.periodId===periodId&&old.voucherDate?.getTime()===input.date.getTime()&&old.counterpartyDocType===m.counterpartyDocType&&
               old.counterpartyDocNumber===m.counterpartyDocNumber&&old.totalVatAmount?.eq(f.iva)&&old.taxedNetAmount?.eq(f.neto)&&
               old.voucherTotalAmount?.eq(f.total)&&old.currencyCode===m.currencyCode&&(!old.numberTo||old.numberTo===input.number))return "same";
            throw new ConflictError("Comprobante existente con diferencias.");
        }
        const identity={organizationId,clientId,voucherCode:input.voucherCode,pointOfSale:input.pointOfSale};
        if(await tx.invoiceImportDeletion.findFirst({where:{...identity,category:"SALES",number:input.number}}))
            throw new ConflictError("Eliminado anteriormente.");
        await assertNoSalesRangeOverlapUnderLock(tx,{...identity,from:input.number,to:input.number});
        const profile=f.detalle?await tx.client.findFirst({where:{id:clientId,organizationId},select:{
            ...fiscalProfile,activities:{select:{...fiscalFields,description:true}},posActivities:{select:{pointOfSale:true,activityCode:true}}
        }}):null;
        const detail=profile?classifyDetail(f.detalle,profile,input.pointOfSale):null;
        const note="Dero Gestión · CAE "+f.cae+(detail?" · "+(detail.code?"IIBB "+detail.code:"Revisar actividad")+" · "+detail.detail:"");
        const row=await tx.invoice.create({data:{...manualInvoiceColumns({input,resolved,periodId,organizationId,clientId}),
            // La variante solo se persiste en altas manuales (Invoice_voucher_variant_manual_check).
            source:"IMPORT",voucherVariant:null,workNote:note,iibbActivityCode:detail?.code??null,createdById:actorProfileId,updatedById:actorProfileId,
            vatLines:{create:manualInvoiceVatLines(m)}}});
        if(review){
            const updated=await tx.deroReview.updateMany({where:{...scope,id:review.id,invoiceId:null,targetId:review.targetId,approvedAt:review.approvedAt},data:{invoiceId:row.id}});
            if(!updated.count)throw new ConflictError("Cambió la decisión.");
        }
        await recordAudit(tx,{organizationId,actorProfileId,action:"invoice.create",targetType:"Invoice",targetId:row.id,
            metadata:{periodId,category:"SALES",voucherCode:input.voucherCode}});
        return "created";
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json({result},{status:result==="created"?201:200});
});
