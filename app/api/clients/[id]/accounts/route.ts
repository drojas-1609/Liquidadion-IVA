import {linkFields} from "@/lib/bank-statements/financial-link";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { buildAccountCreate, parentCode } from "@/lib/accounting/chart-input";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/accounts — alta de una cuenta en el plan del cliente.
// El rubro o capítulo padre debe existir; un uso automático que ya tenía otra
// cuenta pasa a la nueva. P2002 (código repetido) -> 409.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body=await parseJsonBody(request);
    if(body && typeof body==="object" && "operation" in body && body.operation==="financialLink"){
        const input=body as Record<string,unknown>;
        let values;
        try{values=linkFields(input);}catch(e){throw new ValidationError(e instanceof Error?e.message:"Datos inválidos.");}
        const data=values;
        const scope={organizationId,clientId:id};
        const key=typeof input.id==="string"?input.id:"";
        await prisma.$transaction(async tx=>{
            const account=key?await tx.financialAccount.findFirst({where:{...scope,id:key,kind:{in:["BANK","WALLET"]}},include:{_count:{select:{statements:true}}}}):null;
            if(key&&!account)throw new NotFoundError();
            if(account&&account.updatedAt.toISOString()!==input.version)throw new ValidationError("La cuenta cambió. Actualizá la página.");
            if(!await tx.chartAccount.count({where:{...scope,code:data.chartAccountCode,active:true,imputable:true}}))
                throw new ValidationError("Elegí una cuenta activa e imputable del cliente.");
            if(account?._count.statements){
                if(account.format!==data.format||account.kind!==data.kind||
                    (account.accountRef.length===22?account.accountRef!==data.bankKey:account.accountRef!==data.accountRef)||
                    (account.bankKey&&account.bankKey!==data.bankKey))
                    throw new ValidationError("La entidad y la identificación deben coincidir con los extractos existentes.");
                if(data.currency!=="ARS")throw new ValidationError("Esta cuenta tiene extractos en pesos. Registrá la cuenta en dólares por separado.");
                if(account.chartAccountCode!==data.chartAccountCode&&await tx.journalEntry.count({where:{...scope,sourceKey:{startsWith:"BANK:"+key+":"}}}))
                    throw new ValidationError("Hay asientos bancarios generados. Revisalos antes de cambiar la imputación.");
                data.accountRef=account.accountRef;
            }
            if(await tx.financialAccount.count({where:{...scope,id:{not:key},OR:[{bankKey:data.bankKey},{accountRef:data.bankKey},{format:data.format,accountRef:data.accountRef}]}}))
                throw new ValidationError("Ya existe esta identificación. Editá la cuenta registrada.");
            if(await tx.financialAccount.count({where:{...scope,id:{not:key},chartAccountCode:data.chartAccountCode,
                OR:[{currency:{not:data.currency}},...(data.currency==="USD"?[{currency:null}]:[])]}}))
                throw new ValidationError("Usá cuentas contables separadas para pesos y dólares.");
            if(account)await tx.financialAccount.update({where:{id:key},data});
            else await tx.financialAccount.create({data:{...scope,...data,createdById:profileId}});
            await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"bank.account_save",targetType:"Client",targetId:id,
                metadata:{format:data.format,kind:data.kind,chartAccountCode:data.chartAccountCode,created:!account}});
        },{isolationLevel:"Serializable"});
        return NextResponse.json({saved:true});
    }
    const parsed = buildAccountCreate(body);
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const a = parsed.value;
    const created = await prisma.$transaction(async (tx) => {
        const parent = parentCode(a.code);
        if (parent && !(await tx.chartAccount.findFirst({ where: { clientId: id, organizationId, code: parent }, select: { id: true } }))) {
            throw new ValidationError(`primero creá el ${parent.length === 1 ? "capítulo" : "rubro"} ${parent}`, "code");
        }
        if (a.role) await tx.chartAccount.updateMany({ where: { clientId: id, organizationId, role: a.role }, data: { role: null, updatedById: profileId } });
        const row = await tx.chartAccount.create({ data: { ...a, organizationId, clientId: id, createdById: profileId, updatedById: profileId } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "chart.account_create", targetType: "Client", targetId: id, metadata: { code: a.code, role: a.role } });
        return row;
    });
    return NextResponse.json({ id: created.id, code: created.code }, { status: 201 });
});
