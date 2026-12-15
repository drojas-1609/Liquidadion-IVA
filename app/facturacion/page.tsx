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
        const id=String(data.get("draftId")??"");
        if(id){
            const result=await tx.billingDraft.updateMany({where:{id,userId,...access},data:input});
            return result.count===1;
        }
        await tx.billingDraft.create({data:{...input,...access,userId}});
        return true;
    });
    redirect(saved?"/facturacion?estado=guardado":"/facturacion");
}

export default async function Portal({searchParams}:{searchParams:Promise<{estado?:string}>}) {
    const guard=await guardPage(async()=>{
    const userId=await externalIdentity();
    return userId ? await prisma.billingAccess.findFirst({where:{userId,active:true},select:{
        client:{select:{name:true,cuit:true,condition:true}},
        drafts:{orderBy:{createdAt:"desc"},take:30,select:{id:true,recipient:true,concept:true,amount:true}},
    }}) : null;
    });
    const access=guard.ok ? guard.data : null;
    const {estado}=await searchParams;
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date());
    return <main className="container stack-lg" style={{maxWidth:860,padding:"2rem 1rem"}}>
        <header className="page-header"><h1>Facturación</h1><form action="/logout" method="post"><button className="btn btn-secondary">Cerrar sesión</button></form></header>
        {!access ? <section className="card"><h2>Acceso exclusivo para clientes habilitados</h2><p>Esta cuenta no está vinculada a un emisor del portal.</p></section> :
        <>
            <section className="card stack">
                <h2>{access.client.name} · CUIT {access.client.cuit}</h2>
                <details>
                    <summary>Cómo habilitar la facturación electrónica con ARCA</summary>
                    <p>La habilitación está pendiente. Esperá la confirmación del estudio antes de delegar.</p>
                    <ol>
                      <li>Ingresá a ARCA con tu clave fiscal y seleccioná al emisor {access.client.name} ({access.client.cuit}). Nunca compartas tu clave fiscal.</li>
                      <li>En Administrador de Relaciones, elegí Nueva relación y buscá Facturación electrónica en Web Services. Verificá el CUIT y nombre del representante confirmado por el estudio antes de delegar. Guardá la constancia.</li>
                      <li>En Administración de puntos de venta y domicilios, habilitá un punto exclusivo para Web Services según tu condición de IVA y elegí el domicilio correspondiente.</li>
                      <li>Informá al estudio el número de punto de venta y el domicilio para que acepte la delegación y compruebe el acceso del emisor.</li>
                    </ol>
                    <p>Guardar un borrador no solicita CAE.</p>
                </details>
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
                {access.drafts.map(d=><div key={d.id}>{d.recipient} · {d.concept} · $ {formatMoney(d.amount.toFixed(2))}
                    <details><summary>Editar borrador</summary><form className="stack" action={saveDraft}>
                      <input type="hidden" name="draftId" value={d.id}/>
                      <label>Destinatario<input name="recipient" required maxLength={120} defaultValue={d.recipient}/></label>
                      <label>Concepto<textarea name="concept" required maxLength={400} defaultValue={d.concept}/></label>
                      <label>Total en pesos<input name="amount" required inputMode="decimal" defaultValue={d.amount.toFixed(2)}/></label>
                      <button className="btn btn-secondary">Guardar cambios</button>
                    </form></details>
                    <Preview amount={d.amount.toFixed(2)} cuit={access.client.cuit} condition={access.client.condition} recipient={d.recipient} concept={d.concept} today={today}/></div>)}
                {!access.drafts.length&&<p>Todavía no hay borradores.</p>}
            </section>
        </>}
    </main>;
}
