import { createHash } from "node:crypto";
import type {Prisma} from "@prisma/client";
import { recordAudit } from "../auth/audit";
import { ValidationError } from "../auth/errors";
import { convertUsd } from "./usd";
import type {BankScope} from "./service";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export async function usdStatement(tx:Prisma.TransactionClient,scope:BankScope,input:Record<string,unknown>){
    const {clientId,organizationId,profileId}=scope;
    const financialAccountId=String(input.financialAccountId);
    const where={clientId,organizationId,financialAccountId};
    const fa=await tx.financialAccount.findFirst({where:{id:financialAccountId,organizationId,clientId,active:true,currency:"USD",kind:{in:["BANK","WALLET"]}},select:{label:true,chartAccountCode:true}});
    if(!fa)throw new ValidationError("Vinculá una cuenta activa en USD en el plan de cuentas.");
    const converted=convertUsd(input);
    const {rows,difference,dateFrom,dateTo,...totals}=converted;
    const token=hash(JSON.stringify([where,fa,converted]));
    const from=new Date(dateFrom),to=new Date(dateTo);
    const existing=await tx.bankStatement.findFirst({where:{...where,dateFrom:{lte:to},dateTo:{gte:from}},select:{sha256:true}});
    if(existing){
        if(existing.sha256===token)return {already:true};
        throw new ValidationError("Ya hay un extracto para esta cuenta y mes. Revisá el historial antes de continuar.");
    }
    const prior=await tx.bankStatement.findFirst({where:{...where,dateTo:{lt:from}},orderBy:{dateTo:"desc"},select:{dateTo:true,closing:true,usdClosing:true}});
    if(prior&&(+prior.dateTo+86400000!==+from||!prior.usdClosing?.eq(totals.usdOpening)||!prior.closing.eq(totals.opening)))
        throw new ValidationError("Completá los meses en orden y usá los saldos de cierre anteriores en ambas monedas.");
    if(await tx.bankStatement.count({where:{...where,dateFrom:{gt:to}}}))
        throw new ValidationError("Ya hay un mes posterior. Revisá la continuidad de saldos.");
    if(input.mode==="usdPreview")return {token,rows,difference,closing:totals.closing,inflows:totals.inflows,outflows:totals.outflows};
    if(input.mode!=="usdConfirm"||input.token!==token)throw new ValidationError("Actualizá la vista previa.");
    const st=await tx.bankStatement.create({data:{...where,...totals,dateFrom:from,dateTo:to,format:"USD_MONTH",sha256:token,
        movementCount:rows.length,newMovementCount:rows.length,createdById:profileId},select:{id:true}});
    for(let start=0;start<rows.length;start+=250){
        await tx.bankMovement.createMany({data:rows.slice(start,start+250).map((r,i)=>({
            ...where,statementId:st.id,seq:start+i+1,date:new Date(r.date),description:r.description+" · TC "+r.rate.toFixed(4),
            reference:r.reference||null,usdAmount:r.usdAmount,amount:r.amount,balance:r.balance,
            fingerprint:hash(token+"|"+(start+i)),status:"PENDING"
        }))});
    }
    await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"bank.statement_import",targetType:"Client",targetId:clientId,
        metadata:{format:"USD_MONTH",dateFrom,dateTo,movements:rows.length,inserted:rows.length}});
    return {saved:true,statementId:st.id,bank:fa.label};
}
