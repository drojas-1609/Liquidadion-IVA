import "server-only";
import {createHash} from "node:crypto";
import type {Prisma} from "@prisma/client";
import prisma from "@/lib/prisma";
import {D,sum,ZERO} from "../decimal";
import {ValidationError} from "../auth/errors";
import {recordAudit} from "../auth/audit";
import {queueBackup,processPendingBackups} from "../drive/backup-service";
import {pdfRows} from "../bank-statements/pdf-rows";
import {statementSourceKey} from "../bank-statements/entry";
import {asPdf,MAX_RECEIPT,paymentFields} from "./payment-pdf";
import {amount as moneyInput,buildTaxPaymentEntry,paidTotals} from "./journal";
import {clientIdcbPercent,JournalAccountError,saveJournalEntry,type JournalScope} from "./journal-service";

const roles:Record<string,string>={
    VAT_POSITION:"VAT_PAYABLE", IIBB_POSITION:"IIBB_PAYABLE",
    PAYROLL_F931:"SOCIAL_SECURITY_PAYABLE", UNION_SLIP:"UNION_PAYABLE"
};
type Scope=Pick<JournalScope,"clientId"|"organizationId">;
type Tx=Prisma.TransactionClient;
export async function obligations(tx:Tx,scope:Scope,kinds:string[],id?:string){
    const entries=await tx.journalEntry.findMany({
        where:{...scope,id,ledger:"HISTORIC",kind:{in:kinds},periodId:{not:null}},
        orderBy:{number:"desc"},
        select:{id:true,periodId:true,kind:true,description:true,number:true,
            lines:{select:{credit:true,account:{select:{id:true,role:true,code:true}}}},
            settlements:{select:{amount:true,date:true,reference:true,movementId:true,entryId:true,accountId:true,
                entry:{select:{number:true,lines:{select:{debit:true,credit:true,account:{select:{role:true}}}}}},backup:{select:{driveLink:true,status:true}}}}
        }
    });
    const paidSlips=kinds.includes("UNION_SLIP")?await tx.payrollUnionSlip.findMany({
        where:{...scope,paidDate:{not:null}},select:{accrualEntryId:true}
    }):[];
    return entries.flatMap(e=>{
        const lines=e.lines.filter(l=>l.account.role===roles[e.kind]&&l.credit.gt(0));
        if(!lines.length)return [];
        const total=sum(lines.map(l=>l.credit));
        const pending=paidSlips.some(s=>s.accrualEntryId===e.id)?ZERO:total.minus(sum(e.settlements.map(s=>s.amount)));
        const payments=e.settlements.map(({entry,...s})=>({...s,number:entry.number,date:s.date.toISOString().slice(0,10),amount:s.amount.toFixed(2),...paidTotals(entry.lines)}));
        return [{id:e.id,periodId:e.periodId,description:e.description,kind:e.kind,number:e.number,account:lines[0].account,
            total:total.toFixed(2),pending:pending.toFixed(2),payments}];
    });
}
export type Debt=Awaited<ReturnType<typeof obligations>>[number];

/** `text`: lo que el navegador leyó de una foto. Sólo sirve para completar el formulario, que se confirma a mano. */
async function readReceipt(scope:Scope,pdf:unknown,text:unknown){
    if(typeof pdf!=="string"||pdf.length>MAX_RECEIPT*1.4||!/^(JVBER|\/9j\/)/.test(pdf))throw new ValidationError("Elegí un PDF o una foto JPG de hasta 3 MB.");
    const bytes=Buffer.from(await asPdf(Uint8Array.from(Buffer.from(pdf,"base64"))));
    const rows=await pdfRows(Uint8Array.from(bytes)).catch(()=>{throw new ValidationError("No se pudo leer el PDF. Verificá que esté completo y sin contraseña.");});
    const own=rows.map(r=>r.text).join(" ").trim();
    const fields={...paymentFields(own||(typeof text==="string"?text.slice(0,20000):"")),image:!own};
    if(fields.rejected)throw new ValidationError("El documento indica que el pago no fue realizado.");
    // En una foto un dígito mal leído no puede frenar el pago: la pantalla pide verificar los datos.
    if(fields.cuit&&own){
        const client=await prisma.client.findFirst({where:{id:scope.clientId,organizationId:scope.organizationId},select:{cuit:true}});
        if(fields.cuit!==client?.cuit.replace(/\D/g,""))throw new ValidationError("El CUIT del contribuyente no coincide.");
    }
    return {bytes,fields,sha256:createHash("sha256").update(bytes).digest("hex")};
}

export async function receiptAction(actor:JournalScope,b:Record<string,unknown>){
    const {organizationId,clientId,profileId}=actor;
    const scope={organizationId,clientId};
    const link=b.operation==="linkReceipt";
    const file=link||b.operation==="findMovement"||(b.operation==="registerReceipt"&&!b.pdf)?null:await readReceipt(scope,b.pdf,b.text);
    if(b.operation==="previewReceipt")return file?.fields;
    if(typeof b.obligationId!=="string"||!b.obligationId)throw new ValidationError("Elegí el asiento de origen.");
    const id=b.obligationId;
    const result=await prisma.$transaction(async tx=>{
        const [debt]=await obligations(tx,scope,Object.keys(roles),id);
        if(!debt?.periodId)throw new ValidationError("Revisá el asiento de origen.");
        const payment=debt.payments.find(p=>p.entryId===b.entryId);
        if(link&&(!payment||payment.movementId))throw new ValidationError("El pago no está disponible para vincular.");
        const iso=String(payment?.date??b.date);
        const date=new Date(iso+"T00:00:00Z");
        if(!/^20\d\d-\d\d-\d\d$/.test(iso)||isNaN(+date)||date.toISOString().slice(0,10)!==iso)throw new ValidationError("Revisá la fecha de pago.");
        const money=(raw:unknown,field:string)=>{const m=moneyInput(raw,field,field==="amount");if(!m.ok)throw new ValidationError(m.error,m.field);return m.value;};
        const amount=money(payment?.amount??b.amount,"amount");
        if(amount.lte(0))throw new ValidationError("El capital abonado debe ser mayor que cero.");
        const isTax=debt.kind==="VAT_POSITION"||debt.kind==="IIBB_POSITION";
        const interest=payment?ZERO:money(b.interest,"interest"), idcb=payment?D(payment.idcb):money(b.idcb,"idcb");
        if(!isTax&&!payment&&(interest.gt(0)||idcb.gt(0)))throw new ValidationError("Los intereses se registran sólo en pagos de IVA e Ingresos Brutos.");
        const total=payment?D(payment.total):sum([amount,interest,idcb]);
        const account=await tx.chartAccount.findFirst({where:{...scope,id:payment?.accountId??String(b.accountId),active:true,imputable:true,code:{startsWith:"1.01."}},select:{id:true,code:true}});
        if(!account)throw new ValidationError("Seleccioná la cuenta de pago.");
        if(await tx.financialAccount.count({where:{...scope,chartAccountCode:account.code,currency:"USD"}}))
            throw new ValidationError("El comprobante de pago en pesos requiere una cuenta en pesos.");
        const candidates=await tx.bankMovement.findMany({where:{...scope,date,amount:{in:[total.negated(),total.minus(idcb).negated()]},receipt:null,invoicePayment:{none:{}},
            financialAccount:{chartAccountCode:account.code,kind:{not:"CARD"}}},
            select:{id:true,description:true,amount:true,financialAccountId:true,financialAccount:{select:{label:true}}}});
        // Pagos de esta deuda ya contabilizados sin vincular: se ofrecen para no repetir el asiento.
        const posted=payment||!isTax?[]:await tx.journalEntry.findMany({
            where:{...scope,ledger:"HISTORIC",kind:"TAX_PAYMENT",receipt:null,lines:{some:{accountId:debt.account.id,debit:amount}}},
            orderBy:{number:"desc"},
            select:{id:true,number:true,date:true,lines:{where:{credit:{gt:0},account:{code:{startsWith:"1.01."}}},select:{accountId:true}}}
        });
        if(b.operation==="findMovement")return {candidates:candidates.map(({id,description,financialAccount})=>({id,description,financialAccount})),
            posted:posted.map(e=>({id:e.id,number:e.number,date:e.date.toISOString().slice(0,10)}))};
        const prior=posted.find(e=>e.id===b.postedId);
        if(!prior&&posted.length&&b.postedId!=="NEW")throw new ValidationError("Ya hay un asiento de pago por ese importe. Indicá si es este mismo pago.");
        const mov=prior?undefined:candidates.find(m=>m.id===b.movementId);
        if(mov&&!link&&idcb.gt(0)&&!mov.amount.eq(total.negated()))throw new ValidationError("El extracto trae aparte el impuesto a los débitos y créditos: dejalo en cero para no contabilizarlo dos veces.");
        if(!mov&&!prior&&(link||candidates.length||b.movementId))throw new ValidationError("Buscá y seleccioná el débito correspondiente.");
        if(mov){
            const sourceKey=statementSourceKey(mov.financialAccountId,date.getUTCFullYear(),date.getUTCMonth()+1);
            if(await tx.journalEntry.count({where:{...scope,sourceKey}}))throw new ValidationError("El extracto ya tiene asiento. Revisalo antes de registrar el pago para evitar duplicarlo.");
            await tx.bankMovement.update({where:{id:mov.id},data:{target:"ACCOUNT",status:"CONFIRMED",accountCode:debt.account.code,matchSource:"MANUAL",counterpartyId:null,ruleId:null,updatedById:profileId}});
        }
        let number=payment?.number;
        if(link&&payment&&mov){
            await tx.paymentReceipt.update({where:{entryId:payment.entryId},data:{movementId:mov.id}});
        }else{
            if(b.operation!=="registerReceipt"||(!file&&!isTax)||b.confirmed!==true||payment)throw new ValidationError("Confirmá los datos del comprobante.");
            if(amount.gt(debt.pending))throw new ValidationError("El pago supera el saldo pendiente.");
            const reference=String(b.reference??"").trim().toUpperCase().replace(/\s+/g,"");
            if(!/^[A-Z0-9./_-]{3,60}$/.test(reference))throw new ValidationError("Revisá la referencia o número de VEP.");
            if(await tx.paymentReceipt.count({where:{...scope,OR:[{reference},...(file?[{backup:{sha256:file.sha256}}]:[])]}}))throw new ValidationError("Este comprobante o número ya fue registrado.");
            const union=debt.kind==="UNION_SLIP";
            const description="Pago asiento "+debt.number+" · "+reference;
            const category=debt.kind==="VAT_POSITION"?"IVA_DDJJ":debt.kind==="IIBB_POSITION"?"IIBB_DDJJ":"SUELDOS";
            if(file)await queueBackup(tx,{...actor,periodId:debt.periodId,category,source:"payment-receipt",description,originalName:"pago.pdf",bytes:file.bytes});
            const backup=file&&await tx.documentBackup.findFirst({where:{...scope,periodId:debt.periodId,category,sha256:file.sha256,receipt:null},select:{id:true}});
            if(file&&!backup)throw new ValidationError("Revisá si el PDF se guardó en otro período.");
            const draft=isTax?{...buildTaxPaymentEntry({tax:debt.kind==="VAT_POSITION"?"VAT":"IIBB",date:iso,capital:amount,interest,idcb,
                idcbPercent:idcb.gt(0)?await clientIdcbPercent(tx,scope,iso):100,paymentAccountId:account.id,reference}),description}
                :{date:iso,description,kind:union?"UNION_PAYMENT" as const:"TAX_PAYMENT" as const,lines:[
                    {accountId:debt.account.id,debit:amount,credit:ZERO,memo:description},
                    {accountId:account.id,debit:ZERO,credit:amount,memo:description}
                ]};
            const entry=prior??await saveJournalEntry(tx,actor,draft,{periodId:debt.periodId,sourceKey:null}).catch(e=>{
                throw e instanceof JournalAccountError?new ValidationError(e.message,e.field):e;
            });
            number=entry.number;
            await tx.paymentReceipt.create({data:{...scope,amount,reference,date:prior?.date??date,accountId:prior?.lines[0]?.accountId??account.id,obligationId:id,entryId:entry.id,backupId:backup?.id,movementId:mov?.id}});
            if(union&&amount.eq(debt.pending))await tx.payrollUnionSlip.updateMany({where:{...scope,accrualEntryId:id},data:{paidDate:date,paymentAccountId:account.id,paymentEntryId:entry.id}});
        }
        await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"journal.tax_payment",targetType:"Client",targetId:clientId,metadata:{tax:debt.kind,number}});
        return {number,linked:!!prior};
    },{isolationLevel:"Serializable",timeout:15000});
    if(file)await processPendingBackups(prisma,organizationId,{clientId,limit:2,deadlineMs:Date.now()+5000}).catch(()=>null);
    return result;
}
