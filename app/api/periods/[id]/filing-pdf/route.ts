import {NextResponse} from "next/server";
import {requireAuthenticatedProfile,requirePeriodAccess,resolveActiveOrganization,withApiAuthz} from "@/lib/auth/authz";
import {NotFoundError,ValidationError} from "@/lib/auth/errors";
import {ROLES_PERIOD_CLOSE} from "@/lib/auth/roles";
import prisma from "@/lib/prisma";
import {readFiling} from "@/lib/filing-pdf";

export const POST=withApiAuthz(async(request:Request,ctx:{params:Promise<{id:string}>})=>{
    const {id}=await ctx.params;
    const {profileId}=await requireAuthenticatedProfile();
    const {organizationId}=await resolveActiveOrganization(profileId);
    const access=await requirePeriodAccess(profileId,id,ROLES_PERIOD_CLOSE);
    if(access.organizationId!==organizationId)throw new NotFoundError();
    const period=await prisma.period.findFirst({where:{id,organizationId,status:"OPEN"},
        select:{year:true,month:true,client:{select:{cuit:true,iibbRegistration:true,jurisdictions:{select:{jurisdictionCode:true}}}}}});
    if(!period)throw new NotFoundError();
    const tax=new URL(request.url).searchParams.get("tax");
    if(tax!=="IVA"&&tax!=="IIBB")throw new ValidationError("Impuesto inválido.","tax");
    const limit=4_000_000;
    if(Number(request.headers.get("content-length"))>limit)throw new ValidationError("PDF demasiado grande.","pdf");
    const bytes=new Uint8Array(await request.arrayBuffer());
    if(bytes.length>limit||new TextDecoder().decode(bytes.slice(0,5))!=="%PDF-")throw new ValidationError("PDF inválido.","pdf");
    const {client,year,month}=period;
    const headers={"Cache-Control":"private, no-store"};
    try{
        const result=await readFiling(bytes,{tax,period:String(year)+String(month).padStart(2,"0"),cuit:client.cuit,
            cm:client.iibbRegistration==="CONVENIO_MULTILATERAL",codes:client.jurisdictions.map(j=>j.jurisdictionCode)});
        return NextResponse.json(result,{headers});
    }catch{
        return NextResponse.json({values:{},notice:"No se pudo leer el formato. Revisá el original y transcribí los saldos."},{headers});
    }
});
