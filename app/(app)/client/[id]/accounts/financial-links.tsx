"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {institutions,types,wallet} from "@/lib/bank-statements/financial-link";

type LinkRow={id:string;version:string;format:string;label:string;accountRef:string;bankKey:string|null;currency:string|null;accountType:string|null;chartAccountCode:string;hasStatements:boolean};
const blank:LinkRow={id:"",version:"",format:"",label:"",accountRef:"",bankKey:null,currency:null,accountType:null,chartAccountCode:"",hasStatements:false};
export function FinancialLinks({clientId,links,options,canEdit,missing}:{
    clientId:string;links:LinkRow[];options:{code:string;name:string}[];canEdit:boolean;
    /** Cuenta del modelo que este plan todavía no tiene. */
    missing:{code:string;name:string}|null
}){
    const router=useRouter();
    const [current,set]=useState<LinkRow|null>(null);
    const [busy,setBusy]=useState(false);
    const [message,notify]=useState("");
    const edit=(l:LinkRow|null)=>{set(l);notify("");};
    const suggest=(type:string)=>options.find(a=>(type==="CA"?/cajas? de ahorro/i:/cuentas? corriente/i).test(a.name))?.code??"";
    const pickType=(type:string)=>set({...current!,accountType:type,...(current!.id?{}:{chartAccountCode:suggest(type)})});
    async function addMissing(){
        setBusy(true);notify("");
        try{
            const res=await fetch("/api/clients/"+clientId+"/accounts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code:missing!.code,name:missing!.name})});
            const json=await res.json().catch(()=>null);
            if(!res.ok){notify(json?.error?.message??"No se pudo agregar la cuenta.");return;}
            notify("Cuenta "+missing!.code+" · "+missing!.name+" agregada.");router.refresh();
        }catch{notify("No se pudo confirmar. Actualizá el plan antes de volver a intentar.");}
        finally{setBusy(false);}
    }
    const isWallet=wallet(current?.format??"");
    const hasShort=current?.hasStatements&&current.accountRef.length<22;
    const short=hasShort||(!current?.hasStatements&&["HIPOTECARIO","GALICIA","PATAGONIA"].includes(current?.format??""));
    return <section className="card stack">
        <h2>Bancos y billeteras virtuales</h2>
        <p>Vinculá cada cuenta con una cuenta imputable de Caja y Bancos. Para conciliar por separado, creá en el plan una subcuenta por banco y moneda dentro de cuenta corriente o caja de ahorros («Agregar subcuenta»).</p>
        {canEdit&&missing&&<div className="callout callout-info"><p>Este plan todavía no tiene la cuenta {missing.code} · {missing.name}.</p><button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>void addMissing()}>Agregar {missing.name}</button></div>}
        {!!links.length&&<div style={{overflowX:"auto"}}><table className="table">
            <thead><tr><th>Entidad y nombre</th><th>Tipo</th><th>Moneda</th><th>CBU / CVU</th><th>Cuenta del plan</th><th/></tr></thead>
            <tbody>{links.map(l=><tr key={l.id}>
                <td>{l.label}<br/>{institutions[l.format]}</td>
                <td>{types[l.accountType??""]??"A completar"}</td><td>{l.currency??"A confirmar"}</td>
                <td>{l.bankKey||l.accountRef.length===22?"•••• "+(l.bankKey??l.accountRef).slice(-4):"Falta completar"}</td>
                <td>{l.chartAccountCode} · {options.find(a=>a.code===l.chartAccountCode)?.name??"Revisar vínculo"}
                    {links.filter(o=>o.chartAccountCode===l.chartAccountCode).length>1&&<div>Cuenta compartida</div>}</td>
                <td>{canEdit&&<button type="button" disabled={busy} className="btn btn-secondary" onClick={()=>edit(l)}>Editar</button>}</td>
            </tr>)}</tbody>
        </table></div>}
        {canEdit&&!current&&<button className="btn btn-secondary" onClick={()=>edit(blank)}>Vincular banco o billetera</button>}
        {current&&<form key={current.id} onSubmit={async e=>{
            e.preventDefault();
            const data=Object.fromEntries(new FormData(e.currentTarget));
            setBusy(true);notify("");
            try{
                const res=await fetch("/api/clients/"+clientId+"/accounts",{method:"POST",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({...data,operation:"financialLink",id:current.id,version:current.version,format:current.format,
                        accountType:isWallet?"WALLET":data.accountType})});
                const json=await res.json();
                if(!res.ok||!json.saved){notify(json.error?.message??"Revisá el vínculo.");return;}
                set(null);notify("Vínculo guardado.");router.refresh();
            }catch{notify("No se pudo confirmar el guardado. Actualizá el plan antes de volver a intentar.");}
            finally{setBusy(false);}
        }}>
            <fieldset disabled={busy} className="stack">
                <legend>{current.id?"Editar vínculo":"Nueva cuenta financiera"}</legend>
                <label>Entidad<select required value={current.format} disabled={current.hasStatements} onChange={e=>set({...current,format:e.target.value})}>
                    <option value="">Elegí una entidad</option>
                    {Object.entries(institutions).map(([code,name])=><option key={code} value={code}>{name}</option>)}
                </select></label>
                <label>Nombre del banco o billetera y alias de cuenta<input name="label" defaultValue={current.label} maxLength={80} required/></label>
                {!isWallet&&<label>Tipo<select required name="accountType" value={current.accountType??""} onChange={e=>pickType(e.target.value)}>
                    <option value="">Elegí el tipo</option><option value="CA">Caja de ahorro</option><option value="CC">Cuenta corriente</option>
                </select></label>}
                <label>Moneda<select required name="currency" defaultValue={current.currency??(current.hasStatements?"ARS":"")}>
                    <option value="">Elegí la moneda</option><option value="ARS" disabled={current.hasStatements&&current.currency==="USD"}>Pesos (ARS)</option><option value="USD" disabled={current.hasStatements&&current.currency!=="USD"}>Dólares (USD)</option>
                </select></label>
                <label>{isWallet?"CVU":"CBU"} · 22 dígitos<input name="bankKey" inputMode="numeric" required
                    readOnly={current.hasStatements&&!!(current.bankKey||current.accountRef.length===22)}
                    defaultValue={current.bankKey??(current.accountRef.length===22?current.accountRef:"")}/></label>
                {short&&<label>{current.format==="HIPOTECARIO"?"Últimos cuatro dígitos del número de caja de ahorro":"Número de cuenta del extracto si no informa CBU"}
                    <input name="extractRef" inputMode="numeric" readOnly={current.hasStatements} defaultValue={current.accountRef.length<22?current.accountRef:""}/></label>}
                <label>Cuenta del plan<select required name="chartAccountCode" value={current.chartAccountCode} onChange={e=>set({...current,chartAccountCode:e.target.value})}>
                    <option value="">Elegí una cuenta imputable</option>
                    {options.map(a=><option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
                </select></label>
                <p>Para cuentas USD usá la carga mensual en dólares de Conciliación bancaria.</p>
                <button className="btn btn-primary">Guardar vínculo</button>
                <button type="button" className="btn btn-secondary" onClick={()=>edit(null)}>Cancelar</button>
            </fieldset>
        </form>}
        {message&&<p role="status">{message}</p>}
    </section>;
}
