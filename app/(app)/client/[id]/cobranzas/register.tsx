import Link from "next/link";
import prisma from "@/lib/prisma";
import {requireAuthenticatedProfile,requireClientAccess,guardPage} from "@/lib/auth/authz";
import {ROLES_READ,ROLES_UPDATE,roleAllows} from "@/lib/auth/roles";
import {AccessNotice} from "@/app/_components/access-notice";
import {ledger} from "@/lib/bank-statements/collections";
import {formatMoney} from "@/lib/format";
import {Action} from "../extractos/actions";
import {MatchReview} from "./match-review";
import {sum} from "@/lib/decimal";
export async function Register({id,sales,query}:{id:string;sales:boolean;query:string}){
    const guard=await guardPage(async()=>{
        const {profileId}=await requireAuthenticatedProfile();
        const {organizationId,role,client}=await requireClientAccess(profileId,id,ROLES_READ,{module:"IVA"});
        return {...await ledger(prisma,{organizationId,clientId:id},sales),name:client.name,edit:roleAllows(ROLES_UPDATE,role)};
    });
    if(!guard.ok)return <AccessNotice notice={guard.notice}/>;
    const {invoices,moves,credits,name,edit}=guard.data;
    const filtered=invoices.filter(i=>i.label.toLowerCase().includes(query.toLowerCase()));
    const done=sales?"Cobrada":"Pagada";
    return <main className="container stack">
        <h1>{sales?"Cobranzas a clientes":"Pagos a proveedores"}</h1>
        <p>{name} · Facturas individuales en pesos A, B, C, M y de crédito electrónica. El saldo refleja las aplicaciones de este módulo. Los remanentes bancarios quedan a cuenta de la ficha. Verificá cancelaciones anteriores antes de aplicar.</p>
        <section className="card stack"><h2>{sales?"Por cobrar":"Por pagar"} · $ {formatMoney(sum(filtered.map(i=>i.due)).toFixed(2))}</h2>
            <form><input aria-label="Buscar" name="q" defaultValue={query} placeholder="Nombre, CUIT o factura"/> <button className="btn btn-secondary">Filtrar</button></form>
            <p className="muted">La revisión del cruce muestra, antes de aplicar, qué facturas se cancelarán, con qué movimientos y qué queda sin aplicar. Sólo se aplican las coincidencias únicas de CUIT, fecha compatible e importe exacto que elijas. Los pagos parciales se distribuyen por factura. Generá el asiento bancario desde conciliación.</p>
            {edit&&<MatchReview clientId={id} sales={sales} query={query}/>}
            <Link href={"/client/"+id+"/conciliacion"}>Imputar o revisar movimientos en conciliación</Link>
            <details><summary>Movimientos con ficha sin aplicar · {moves.length}</summary>
            {moves.map(m=><p key={m.id}>{m.date} · {m.financialAccount.label} · {m.description} · $ {formatMoney(m.amount.abs().toFixed(2))}</p>)}</details>
        </section>
        <section className="card stack"><h2>Distribución, anticipos y notas de crédito</h2>
        <p>Los saldos provienen de movimientos con ficha y de notas de crédito. Si la factura es posterior se aplica en su fecha. La distribución no genera otro asiento.</p>
        {[...moves,...credits].map(src=>{
            const bank="description" in src;
            const due=bank?src.amount.abs():src.due;
            const candidates=invoices.filter(i=>i.doc===src.doc&&i.due.gt(0));
            return <details key={src.id}><summary>{src.date} · {bank?src.description:src.label} · Disponible $ {formatMoney(due.toFixed(2))} · {candidates.length} facturas</summary>
                {edit&&candidates.length>0&&<Action clientId={id} sales={sales}>
                <input type="hidden" name={bank?"movementId":"creditId"} value={src.id}/>
                {candidates.map(i=><label key={i.id}>{i.date} · {i.label} · Saldo $ {formatMoney(i.due.toFixed(2))}
                    <input name={"part_"+i.id} inputMode="decimal" placeholder="Importe a aplicar"/></label>)}
                <button value="allocate" className="btn btn-primary">Aplicar distribución</button></Action>}
            </details>;
        })}
        </section>
        <section className="card stack"><h2>Facturas · {filtered.length}</h2>
        {filtered.map(i=>{
            const eligible=edit&&i.due.gt(0)?moves.filter(m=>m.doc===i.doc&&m.date>=i.date&&m.amount.abs().lte(i.due)):[];
            return <details key={i.id} style={{borderTop:"1px solid var(--border)",paddingBlock:12}}>
                <summary style={{cursor:"pointer"}}>{i.date} · {i.label} · <strong>{i.due.isZero()?done:i.payments.length?"Parcial":"Pendiente"} · $ {formatMoney(i.due.toFixed(2))}</strong></summary>
                <p>Total de la factura · $ {formatMoney(i.totalAmount.toFixed(2))}</p>
                {i.payments.map(p=><div key={p.reference}>{p.date.toISOString().slice(0,10)} · {p.movement?p.movement.financialAccount.label+" · "+p.movement.description+(p.source==="AUTO"?" · Automático":""):p.credit?"NC "+p.credit.pointOfSale+"-"+p.credit.number:p.reference+" · Caja · Asiento "+p.entry?.number} · $ {formatMoney(p.amount.toFixed(2))}
                    {edit&&(p.credit||p.movement)&&<Action clientId={id} sales={sales} invoiceId={i.id}><input type="hidden" name="paymentId" value={p.id}/><button value="releaseBank" className="btn btn-secondary">Desvincular aplicación</button></Action>}</div>)}
                {eligible.length>0&&<Action clientId={id} invoiceId={i.id} sales={sales}><select aria-label="Movimiento bancario" name="movementId" required style={{maxWidth:"100%"}} defaultValue=""><option value="">Elegir movimiento</option>{eligible.map(m=><option value={m.id} key={m.id}>{m.date} · {m.financialAccount.label} · {m.description} · $ {formatMoney(m.amount.abs().toFixed(2))}</option>)}</select><button className="btn btn-secondary" value="applyBank">Aplicar a factura</button></Action>}
                {edit&&i.due.gt(0)&&<Action clientId={id} invoiceId={i.id} sales={sales}>
                    <label>Fecha<input type="date" min={i.date} name="date" required/></label>
                    <label>Efectivo ARS<input name="amount" inputMode="decimal" required placeholder={i.due.toFixed(2)}/></label>
                    <label>Recibo de caja<input name="reference" maxLength={48} required/></label>
                    <button className="btn btn-primary" value="cashInvoice">{sales?"Cobrar":"Pagar"} en efectivo</button>
                </Action>}
            </details>;
        })}</section>
    </main>;
}
