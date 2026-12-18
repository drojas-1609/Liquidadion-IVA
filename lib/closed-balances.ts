import type { PrismaClient } from "@prisma/client";
import type { Workpaper } from "./iibb/cm-workpaper";
import { balancesFromClose } from "./filing-check";

export async function closedBalances(db: Pick<PrismaClient,"period">, scope: {
    organizationId:string; clientId:string; year:number; month:number;
}, localCode?:string|null) {
    const {organizationId,clientId}=scope;
    const month=scope.month===1?12:scope.month-1;
    const year=scope.year-Number(scope.month===1);
    const prior=await db.period.findFirst({
        where:{organizationId,clientId,year,month,status:"CLOSED"},
        select:{cmDraft:{select:{data:true}},liquidationVersions:{
            where:{supersededAt:null},orderBy:{version:"desc"},take:1,select:{summary:true}
        }}
    });
    return balancesFromClose(prior?.liquidationVersions[0]?.summary, (prior?.cmDraft?.data as Workpaper|null)?.balances,localCode);
}
