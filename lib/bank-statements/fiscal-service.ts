import type {Prisma, PrismaClient} from "@prisma/client";
import {recordAudit} from "../auth/audit";
import {lockPeriodForWrite} from "../period-lock";
import {lockClientTaxIdentity} from "../tax-identity";
import {plan} from "./fiscal";

type Tx=Prisma.TransactionClient;
type Scope={organizationId:string;clientId:string;profileId:string};
type Month={id:string;year:number;month:number};

// El llamador mantiene los bloqueos del período y del cliente. La fecha contable
// de la tarjeta es el cierre. La fecha del consumo también sirve para el cruce.
export async function syncFiscal(tx:Tx,scope:Scope,p:Month,source?:string){
    const {organizationId,clientId,profileId}=scope;
    const periodId=p.id;
    const where={organizationId,clientId};
    const date={gte:new Date(Date.UTC(p.year,p.month-1,1)),lt:new Date(Date.UTC(p.year,p.month,1))};
    const moves=await tx.bankMovement.findMany({where:{...where,date,...(source&&source!=="period"?{statementId:source}:{})},
        select:{id:true,date:true,originDate:true,amount:true,usdAmount:true,description:true,reference:true,statementId:true,
            financialAccount:{select:{label:true,currency:true,format:true,accountRef:true}}}});
    if(!moves.length)return "";
    const client=await tx.client.findFirstOrThrow({where:{organizationId,id:clientId},select:{iibbRegistration:true,jurisdictions:{select:{jurisdictionCode:true}}}});
    const taxes=await tx.taxRecord.findMany({where:{organizationId,periodId}});
    const data:Prisma.TaxRecordCreateManyInput[]=[];
    let linked=0,review=0;
    for(const {x,key,old,match,blocked,proof} of plan(moves,taxes,client,source)){
        if(blocked){
            if(old?.review==="REPORTED"&&!x.unresolved){
                await tx.taxRecord.updateMany({where:{organizationId,periodId,id:old.id,review:"REPORTED"},data:{review:"PENDING",evidence:"Posible duplicado con organismo. Revisar antes de volver a computar."}});
            }
            review++;
            continue;
        }
        if(match){

            const evidence=[match.evidence,proof].filter(Boolean).join(" · ");
            if(evidence.length<=240){
                await tx.taxRecord.updateMany({where:{id:match.id,organizationId,periodId},data:{evidence,updatedById:profileId}});
                if(old)await tx.taxRecord.deleteMany({where:{id:old.id,organizationId,periodId,importSource:key,review:"REPORTED"}});
                linked++;
            }else {
                if(old)await tx.taxRecord.updateMany({where:{id:old.id,organizationId,periodId,review:"REPORTED"},data:{review:"PENDING",evidence:"Revisar vinculación con organismo. Respaldo existente extenso."}});
                review++;
            }
        }else if(!old){
            const {m}=x;
            data.push({organizationId,periodId,date:m.date,type:x.type,amount:x.amount,
                jurisdictionCode:x.jurisdictionCode,agentCuit:x.agentCuit,importSource:key,
                cbu:x.type==="SIRCREB"&&/^\d{22}$/.test(m.financialAccount.accountRef)?m.financialAccount.accountRef:null,
                description:("Extracto · "+m.financialAccount.label+" · "+m.description).slice(0,240),
                createdById:profileId,updatedById:profileId});
        }
    }
    for(let i=0;i<data.length;i+=500)await tx.taxRecord.createMany({data:data.slice(i,i+500)});
    if(!data.length&&!linked&&!review)return "";
    await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"taxrecord.import",targetType:"Period",targetId:periodId,
        metadata:{periodId,kind:"EXTRACTO",importedCount:data.length,duplicateCount:linked,reviewCount:review}});
    return ' Pagos a cuenta de '+p.month+'/'+p.year+' · nuevos '+data.length+' · vinculados '+linked+' · para revisar '+review+'.';
}

export async function onStatement(db:PrismaClient,scope:Scope,result:{statementId:string;replayed:boolean}){
    if(result.replayed)return "";
    const {clientId,organizationId}=scope;
    const dates=await db.bankMovement.findMany({where:{organizationId,clientId,statementId:result.statementId},select:{date:true},distinct:["date"]});
    const months=new Map(dates.map(({date})=>[date.toISOString().slice(0,7),{year:date.getUTCFullYear(),month:date.getUTCMonth()+1}]));
    if(!months.size)return "";
    const open=await db.period.findMany({where:{clientId,organizationId,status:"OPEN",OR:[...months.values()]},orderBy:{id:"asc"},select:{id:true,year:true,month:true}});
    let note=open.length<months.size?" Hay meses cerrados o sin período abierto. Revisá los pagos a cuenta.":"";
    // Un extracto trimestral puede abarcar varios períodos. Nunca retener dos
    // bloqueos de período en una misma transacción.
    for(const p of open){
        try{
            note+=await db.$transaction(async tx=>{
                await lockPeriodForWrite(tx,p.id,organizationId);
                await lockClientTaxIdentity(tx,organizationId,clientId);
                return syncFiscal(tx,scope,p,result.statementId);
            },{maxWait:5000,timeout:10000});
        }catch{
            note+=" Extracto guardado. No se actualizaron los pagos a cuenta de "+p.month+"/"+p.year+". Revisá el período.";
        }
    }
    return note;
}

// El período acaba de crearse dentro de la transacción que ya bloqueó al cliente.
export async function onPeriodCreated(tx:Tx,scope:Scope,p:Month){
    // INSERT ya da acceso exclusivo hasta el commit. No hay una fila previa para bloquear.
    return syncFiscal(tx,scope,p,"period");
}
