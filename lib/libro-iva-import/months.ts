import type {Prisma} from "@prisma/client";
import {DEFAULT_PERIOD_VAT_SETTINGS,type PeriodVatSettingsLike} from "../invoice-model";
import {lockPeriodForWrite} from "../period-lock";
import {newPeriod} from "../dero-period";
import {ConflictError} from "../auth/errors";
import {formatPeriodKey,isValidPeriodYear} from "../period";

type CalendarRow={id:string;year:number;month:number;status:string;vatSettings:PeriodVatSettingsLike|null};
export type Month={id:string|null;year:number;month:number;settings:PeriodVatSettingsLike;status:"create"|"use"|"closed"|"review"};
export function calendar(rows:CalendarRow[]){
 const byMonth=new Map(rows.map(r=>[formatPeriodKey(r),r]));
 const last=[...byMonth.keys()].sort().pop()??"";
 return (iso:string):Month=>{
    const key=iso.slice(0,7), [year,month]=key.split("-").map(Number);
    const match=byMonth.get(key);
    const status=match?(match.status==="OPEN"?"use":"closed"):
      key>last&&isValidPeriodYear(year)&&month>=1&&month<=12?"create":"review";
    return {id:match?.id??null,year,month,status,settings:match?.vatSettings??DEFAULT_PERIOD_VAT_SETTINGS};
 };
}
export async function routeMonths(tx:Prisma.TransactionClient,scope:{clientId:string;organizationId:string;periodId:string},
 actorProfileId:string,rows:{destination?:Month}[],invoices:Prisma.InvoiceCreateManyInput[]){
 const {clientId,organizationId}=scope;
 const months=new Map<string,Month>();
 for(const {destination:d} of rows)if(d)months.set(formatPeriodKey(d),d);
 const ids=new Map<string,string>();
 for(const key of [...months.keys()].sort()){
    const d=months.get(key)!;
    if(d.status==="create"){
        const id=await newPeriod(tx,{clientId,organizationId,actorProfileId},{year:d.year,month:d.month});
        ids.set(key,id);
    }else if(d.status==="use"&&d.id){
        if(d.id!==scope.periodId)await lockPeriodForWrite(tx,d.id,organizationId);
        const p=await tx.period.findFirst({where:{id:d.id,clientId,organizationId,year:d.year,month:d.month,status:"OPEN"},select:{vatSettings:true}});
        const settings=p?.vatSettings??DEFAULT_PERIOD_VAT_SETTINGS;
        if(!p||settings.turivaIncluded!==d.settings.turivaIncluded||settings.creditProrationMode!==d.settings.creditProrationMode)
            throw new ConflictError("Cambió el período de destino. Actualizá la vista previa.");
        ids.set(key,d.id);
    }else throw new ConflictError("Revisá el período de destino.");
 }
 rows.forEach(({destination:d},i)=>{if(d)invoices[i].periodId=ids.get(formatPeriodKey(d))!;});
 return new Set(invoices.map(i=>i.periodId));
}

export async function checkPendingMonth(db:Pick<Prisma.TransactionClient,"period">,scope:{clientId:string;organizationId:string;periodId:string},date:string,explicit:boolean){
    const {clientId,organizationId}=scope;
    const [year,month]=date.split("-").map(Number);
    const origin=await db.period.findFirst({where:{clientId,organizationId,year,month}});
    if(origin&&origin.status!=="OPEN")throw new ConflictError("El mes de emisión está cerrado.");
    if(origin&&origin.id!==scope.periodId)throw new ConflictError("Elegí el período abierto de la fecha de emisión.");
    const target=await db.period.findFirst({where:{clientId,organizationId,id:scope.periodId,status:"OPEN"}});
    if(!target)throw new ConflictError("El destino no está abierto.");
    if(!origin&&(!explicit||formatPeriodKey(target)<=date.slice(0,7)))throw new ConflictError("Confirmá un destino posterior abierto.");
    return origin?undefined:date;
}
export async function lockDestination(tx:Prisma.TransactionClient,id:string,organizationId:string){
    await lockPeriodForWrite(tx,id,organizationId);
}
