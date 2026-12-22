import {Preview} from "./preview";
import { guardPage } from "@/lib/auth/authz";
import { redirect } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthClaims } from "@/lib/auth/claims";
import { draftInput } from "@/lib/billing-portal";
import { formatMoney } from "@/lib/format";

export const dynamic = "force-dynamic";
async function externalIdentity() {
    const {sub} = await requireAuthClaims();
    if(await prisma.membership.findFirst({where:{profileId:sub},select:{id:true}})) return null;
    return sub;
}
async function saveDraft(data: FormData) {
    "use server";
    const userId = await externalIdentity();
    if (!userId) redirect("/facturacion");
    const input = draftInput(data);
    if (!input) redirect("/facturacion?estado=invalido");
    const saved = await prisma.$transaction(async tx=>{
        const access=await tx.billingAccess.findFirst({where:{userId,active:true},select:{clientId:true,organizationId:true}});
        if (!access || await tx.membership.findFirst({where:{profileId:userId},select:{id:true}})) return false;
        await tx.billingDraft.create({data:{...input,...access,userId}});
        return true;
    });
    redirect(saved?"/facturacion?estado=guardado":"/facturacion");
}

export default async function Portal({searchParams}:{searchParams:Promise<{estado?:string}>}) {
    const guard=await guardPage(async()=>{
    const userId=await externalIdentity();
    return userId ? await prisma.billingAccess.findFirst({where:{userId,active:true},select:{
        client:{select:{name:true,cuit:true}},
        drafts:{orderBy:{createdAt:"desc"},take:30,select:{id:true,recipient:true,concept:true,amount:true}},
    }}) : null;
    });
    const access=guard.ok ? guard.data : null;
    const {estado}=await searchParams;
    return <main className="container stack-lg" style={{maxWidth:860,padding:"2rem 1rem"}}>
        <header className="page-header"><h1>Facturación</h1><form action="/logout" method="post"><button className="btn btn-secondary">Cerrar sesión</button></form></header>
        {!access ? <section className="card"><h2>Acceso exclusivo para clientes habilitados</h2><p>Esta cuenta no está vinculada a un emisor del portal.</p></section> :
        <>
            <section className="card stack">
                <h2>{access.client.name} · CUIT {access.client.cuit}</h2>
                <p>Solo borradores en pesos. La emisión electrónica está deshabilitada. Los borradores no tienen validez fiscal ni se registran como ventas.</p>
                {estado==="invalido"&&<p role="alert">Revisá el destinatario, el concepto y el importe positivo con hasta dos decimales.</p>}
                {estado==="guardado"&&<p role="status">Borrador guardado.</p>}
                <form className="stack" action={saveDraft}>
                    <label className="field">Destinatario<input name="recipient" required maxLength={120}/></label>
                    <label className="field">Concepto<textarea name="concept" required maxLength={400}/></label>
                    <label className="field">Total en pesos<input name="amount" inputMode="decimal" required placeholder="0,00"/></label>
                    <button className="btn btn-primary">Guardar borrador</button>
                </form>
            </section>
            <section className="card stack"><h2>Últimos borradores</h2>
                {access.drafts.map(d=><div key={d.id}>{d.recipient} · {d.concept} · $ {formatMoney(d.amount.toFixed(2))}<Preview amount={d.amount.toFixed(2)}/></div>)}
                {!access.drafts.length&&<p>Todavía no hay borradores.</p>}
            </section>
        </>}
    </main>;
}
