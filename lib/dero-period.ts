import type {Prisma} from "@prisma/client";
import {lockClientForUpdate} from "./client-lock";
import {ConflictError} from "./auth/errors";
import {recordAudit} from "./auth/audit";
type YM={year:number;month:number};
const key=(p:YM)=>p.year*12+p.month;
export function destination(date:YM,existing:{status:string}|null,latest:YM|null){
    if(existing)return existing.status==="OPEN"?"use":"closed";
    return latest&&key(date)<=key(latest)?"review":"create";
}
export async function newPeriod(tx:Prisma.TransactionClient,scope:{clientId:string;organizationId:string;actorProfileId:string},date:YM){
    const {clientId,organizationId,actorProfileId}=scope;
    if(!await lockClientForUpdate(tx,clientId,organizationId))throw new ConflictError("Cliente no disponible.");
    const latest=await tx.period.findFirst({where:{clientId,organizationId},orderBy:[{year:"desc"},{month:"desc"}]});
    if(destination(date,null,latest)!=="create")throw new ConflictError("Cambió el último período. Reintentar.");
    const period=await tx.period.create({data:{clientId,organizationId,month:date.month,year:date.year,createdById:actorProfileId,updatedById:actorProfileId}});
    await recordAudit(tx,{organizationId,actorProfileId,action:"period.create",targetType:"Period",targetId:period.id,metadata:{clientId,...date}});
    return period.id;
}
