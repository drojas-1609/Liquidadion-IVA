import Link from "next/link";
import prisma from "@/lib/prisma";
import {requireAuthenticatedProfile,requireClientAccess,guardPage} from "@/lib/auth/authz";
import {ROLES_READ,ROLES_UPDATE,roleAllows} from "@/lib/auth/roles";
import {MODULES_CLIENT_DIRECTORY} from "@/lib/auth/permissions";
import {AccessNotice} from "@/app/_components/access-notice";
import {UploadStatement} from "../conciliacion/upload-statement";
import {UsdImport} from "../conciliacion/usd-import";
import {Action} from "./actions";
import {formatMoney} from "@/lib/format";
export const dynamic="force-dynamic";
export default async function Page({params}:{params:Promise<{id:string}>}){
    const {id}=await params;
    const guard=await guardPage(async()=>{
        const {profileId}=await requireAuthenticatedProfile();
        const {organizationId,role,client}=await requireClientAccess(profileId,id,ROLES_READ,{module:MODULES_CLIENT_DIRECTORY});
        const where={organizationId,clientId:id};
        const [plan,accounts,history]=await Promise.all([
            prisma.chartAccount.findMany({where:{...where,active:true,imputable:true},select:{code:true,name:true,role:true},orderBy:{code:"asc"}}),
            prisma.financialAccount.findMany({where,select:{label:true,id:true,currency:true,active:true,kind:true},orderBy:{label:"asc"}}),
            prisma.bankStatement.findMany({where,select:{id:true,dateFrom:true,dateTo:true,financialAccountId:true,newMovementCount:true,movementCount:true,closing:true,usdClosing:true},orderBy:{dateTo:"desc"}})
        ]);
        return {plan,accounts,history,name:client.name,edit:roleAllows(ROLES_UPDATE,role)};
    });
    if(!guard.ok)return <AccessNotice notice={guard.notice}/>;
    const {plan,accounts,history,name,edit}=guard.data;
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date());
    const month=(history[0]?.dateTo??new Date()).toISOString().slice(0,7);
    return <main className="container stack">
        <h1>Extractos bancarios</h1>
        <p>{name} · <Link href={"/client/"+id+"/conciliacion"}>Imputar movimientos</Link> · <Link href={"/client/"+id+"/conciliacion/reporte"}>Ver conciliación contable</Link></p>
        {edit&&<section className="card stack"><h2>Papel de trabajo</h2>
            <p className="muted">Unificá los movimientos por mes y cuenta. Con acceso fiscal, al confirmar se computan las retenciones y percepciones identificadas en pesos de períodos abiertos. El extracto sirve de respaldo. Revisá los cruces pendientes en Retenciones y percepciones. El Excel se actualiza al generarlo.</p>
            <Action clientId={id}><label>Cuenta<select name="account"><option value="">Todas las cuentas</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
                <label>Desde<input type="month" name="from" required defaultValue={month}/></label>
                <label>Hasta<input type="month" name="to" required defaultValue={month}/></label>
                <button className="btn btn-primary" value="workbook">Descargar Excel</button>
                <button className="btn btn-secondary" value="backup">Respaldar en Drive</button></Action>
            <Action clientId={id}><label>Fecha de cotización USD<input name="date" type="date" min="2000-01-01" max={today} defaultValue={today} required/></label><button className="btn btn-secondary" value="bcraTest">Consultar BCRA</button></Action>
        </section>}
        {edit&&plan.length>0&&<UploadStatement clientId={id} accounts={plan.map(a=>({code:a.code,label:a.code+" · "+a.name}))} defaults={{BANK:plan.find(a=>a.role==="BANK")?.code??"",WALLET:plan.find(a=>a.role==="WALLET")?.code??"",CARD:plan.find(a=>a.name==="Tarjeta de crédito a pagar")?.code??""}}/>}
        {edit&&!plan.length&&<Link href={"/client/"+id+"/accounts"}>Configurá el plan de cuentas antes de importar</Link>}
        {edit&&accounts.filter(a=>a.active&&a.currency==="USD"&&a.kind!=="CARD").map(a=><section key={a.id} className="card"><h2>{a.label}</h2><UsdImport clientId={id} accountId={a.id}/></section>)}
        <section className="card" style={{overflowX:"auto"}}><h2>Extractos importados · {history.length}</h2>
            <table className="table"><thead><tr><th>Cuenta</th><th>Desde</th><th>Hasta</th><th>Nuevos / total</th><th>Cierre ARS</th><th>Cierre USD</th></tr></thead>
            <tbody>{history.map(h=><tr key={h.id}><td>{accounts.find(a=>a.id===h.financialAccountId)?.label}</td><td>{h.dateFrom.toISOString().slice(0,10)}</td><td>{h.dateTo.toISOString().slice(0,10)}</td><td>{h.newMovementCount} / {h.movementCount}</td><td>{formatMoney(h.closing.toFixed(2))}</td><td>{h.usdClosing?formatMoney(h.usdClosing.toFixed(2)):"—"}</td></tr>)}</tbody></table>
        </section>
    </main>;
}
