import {NextResponse} from "next/server";
import prisma from "@/lib/prisma";
import {deroBody} from "@/lib/dero-auth";
import {buildInvoiceInputV2} from "@/lib/api-input";
import {manualInvoiceColumns,manualInvoiceVatLines,prepareManualInvoice} from "@/lib/invoice-write";
import {lockPeriodForWrite} from "@/lib/period-lock";
import {assertNoSalesRangeOverlapUnderLock} from "@/lib/invoice-range";
import {withApiAuthz} from "@/lib/auth/authz";
import {recordAudit} from "@/lib/auth/audit";
import {ConflictError,ValidationError} from "@/lib/auth/errors";

export const POST = withApiAuthz(async(request:Request)=>{
    const raw=await deroBody(request);
    const clientId=process.env.DERO_CLIENT_ID,organizationId=process.env.DERO_ORG_ID,actorProfileId=process.env.DERO_OWNER_ID;
    const denied=()=>NextResponse.json({result:"denied"},{status:403});
    if(!raw||!clientId||!organizationId||!actorProfileId)return denied();
    let f;
    try{f=JSON.parse(raw)}catch{throw new ValidationError("Formato inválido.");}
    if(!f||typeof f.emisor!=="string"||!/^\d{11}$/.test(f.emisor)||f.emisor!==process.env.DERO_ISSUER_CUIT)return denied();
    if(![1,3,6,8].includes(f.tipo)||!["0","10.5","21","27"].includes(f.rate)||
       typeof f.cae!=="string"||!/^\d{14}$/.test(f.cae)||!/^\d{4}-\d{2}-\d{2}$/.test(f.fecha)||
       ![f.neto,f.iva,f.total].every(x=>typeof x==="string"&&/^\d{1,16}\.\d{2}$/.test(x)))
        throw new ValidationError("Revisá el comprobante de origen.");
    const [year,month]=String(f.fecha).split("-").map(Number);
    const period=await prisma.period.findFirst({where:{organizationId,clientId,year,month,status:"OPEN"},select:{id:true,client:{select:{cuit:true}}}});
    if(!period)throw new ConflictError("Período no disponible.");
    if(period.client.cuit.replace(/\D/g,"")!==f.emisor)return denied();
    const periodId=period.id;
    const parsed=buildInvoiceInputV2({contractVersion:2,category:"SALES",periodId,date:f.fecha,voucherCode:f.tipo,
        voucherVariant:f.tipo<6?"NONE":null,pointOfSale:f.pto_vta,number:f.numero,netAmount:f.neto,vatRate:f.rate,
        counterparty:{name:f.nombre,docType:f.doc_tipo,docNumber:f.doc_nro,vatConditionCode:f.condicion_iva},
        unidentifiedSale:f.doc_tipo===99?{mode:"INDIVIDUAL"}:null});
    if(!parsed.ok)throw new ValidationError(parsed.error,parsed.field);
    const input=parsed.data;
    const {resolved,duplicateWhere}=await prepareManualInvoice({organizationId,clientId,periodId,input});
    const m=resolved.model;
    if(!m.voucherTotalAmount.eq(f.total)||!m.totalVatAmount.eq(f.iva)||!m.taxedNetAmount.eq(f.neto)||m.voucherTotalAmount.lte(0))
        throw new ConflictError("Diferencia con el original.");
    const result=await prisma.$transaction(async tx=>{
        await lockPeriodForWrite(tx,periodId,organizationId);
        if(!await tx.membership.findFirst({where:{organizationId,profileId:actorProfileId,role:"OWNER",status:"ACTIVE"}}))
            throw new ConflictError("Vinculación inactiva.");
        const client=await tx.client.findFirst({where:{organizationId,id:clientId},select:{cuit:true}});
        if(client?.cuit.replace(/\D/g,"")!==f.emisor)throw new ConflictError("Revisá el emisor.");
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
        const row=await tx.invoice.create({data:{...manualInvoiceColumns({input,resolved,periodId,organizationId,clientId}),
            source:"IMPORT",workNote:"Dero Gestión · CAE "+f.cae,createdById:actorProfileId,updatedById:actorProfileId,
            vatLines:{create:manualInvoiceVatLines(m)}}});
        await recordAudit(tx,{organizationId,actorProfileId,action:"invoice.create",targetType:"Invoice",targetId:row.id,
            metadata:{periodId,category:"SALES",voucherCode:input.voucherCode}});
        return "created";
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json({result},{status:result==="created"?201:200});
});
