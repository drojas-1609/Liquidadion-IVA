"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import type {Debt} from "@/lib/accounting/receipts";
import {formatMoney} from "@/lib/format";

type Option={id:string;label:string};
type Candidate={id:string;description:string;financialAccount:Option};
type Payment=Debt["payments"][number];
/** Comprobante que subió el cliente desde el enlace del aviso. */
type Upload={id:string;periodId:string;tax:"IVA"|"IIBB";date:string};
const taxOf=(kind:string)=>kind==="VAT_POSITION"?"IVA":kind==="IIBB_POSITION"?"IIBB":"";

export function ReceiptPanel({clientId,debts,periods,accounts,canEdit,uploads=[]}:{
    clientId:string;debts:Debt[];periods:Option[];accounts:Option[];canEdit:boolean;uploads?:Upload[]
}){
    const router=useRouter();
    const [busy,setBusy]=useState(false);
    const [message,setMessage]=useState("");
    const [selected,select]=useState("");
    const [payment,setPayment]=useState<Payment>();
    const [pdf,setPdf]=useState("");
    const [date,setDate]=useState("");
    const [amount,setAmount]=useState("");
    const [reference,setReference]=useState("");
    const [accountId,setAccount]=useState("");
    const [candidates,setCandidates]=useState<Candidate[]>();
    const [movementId,setMovement]=useState("");
    const [confirmed,confirm]=useState(false);
    function reset(){
        setCandidates(undefined);setMovement("");confirm(false);setMessage("");
    }
    function open(id:string,p?:Payment){
        reset();select(id);setPayment(p);setPdf("");setDate(p?.date??"");setAmount(p?.amount??"");
        setReference(p?.reference??"");setAccount(p?.accountId??"");
    }
    async function run(task:()=>Promise<void>){
        setBusy(true);setMessage("");
        try{await task();}catch(e){setMessage(e instanceof Error?e.message:"No se pudo completar la operación.");}
        finally{setBusy(false);}
    }
    async function send(operation:string,content=""){
        const r=await fetch("/api/clients/"+clientId+"/journal/tax-payment",{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({operation,pdf:content,obligationId:selected,entryId:payment?.entryId,date,amount,reference,accountId,movementId,confirmed})});
        const json=await r.json().catch(()=>null);
        if(!r.ok||!json)throw Error(json?.error?.message??"Revisá el historial antes de reintentar.");
        return json;
    }
    async function preview(file:Blob,id=selected){
        open(id);
        if(file.size>3000000)throw Error("El PDF supera los 3 MB.");
        const content=await new Promise<string>((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(String(reader.result).split(",")[1]);
            reader.onerror=()=>reject(Error("No se pudo leer el archivo."));
            reader.readAsDataURL(file);
        });
        const data=await send("previewReceipt",content);
        setPdf(content);setDate(data.date);setAmount(data.amount);setReference(data.reference);
    }
    const uploadUrl=(u:Upload)=>"/api/periods/"+u.periodId+"/tax-due?tax="+u.tax+"&upload="+u.id;
    async function takeUpload(debt:string,u:Upload){
        const r=await fetch(uploadUrl(u),{cache:"no-store"});
        if(!r.ok)throw Error("No se pudo abrir el comprobante del cliente.");
        await preview(await r.blob(),debt);
    }
    async function discard(u:Upload){
        const r=await fetch("/api/periods/"+u.periodId+"/tax-due?tax="+u.tax,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"discard",upload:u.id})});
        if(!r.ok)throw Error("No se pudo descartar el comprobante.");
        router.refresh();
    }
    async function submit(){
        if(!candidates){
            const data=await send("findMovement");
            setCandidates(data.candidates);
            return;
        }
        const result=await send(payment?"linkReceipt":"registerReceipt",pdf);
        open("");setMessage("Pago registrado · Asiento "+result.number);router.refresh();
    }
    return <section className="card stack">
        <h2>Comprobantes de pago</h2>
        <p>Se muestran las deudas con asiento. El saldo descuenta los pagos vinculados. Revisá los pagos anteriores cargados por separado antes de registrar otro.</p>
        {!debts.length&&<p>Todavía no hay asientos con saldo a pagar.</p>}
        {debts.map(d=><div key={d.id} className="stack">
            <strong>{periods.find(p=>p.id===d.periodId)?.label} · {d.description} · Asiento {d.number}</strong>
            <span>{d.pending==="0.00"?"Pagado":d.payments.length?"Pago parcial":"Pendiente"} · Saldo $ {formatMoney(d.pending)} de $ {formatMoney(d.total)}</span>
            {d.payments.map(p=><div key={p.entryId}>
                {p.date.split("-").reverse().join("/")} · {p.reference} · $ {formatMoney(p.amount)} · Asiento {p.entry.number} · {" "}
                {p.backup.driveLink?<a href={p.backup.driveLink} target="_blank" rel="noreferrer">Ver PDF en Drive</a>:"Respaldo "+(p.backup.status==="FAILED"?"con error":"pendiente")}
                {p.movementId?" · Conciliado":canEdit&&<button disabled={busy} className="btn btn-secondary" onClick={()=>open(d.id,p)}>Vincular débito</button>}
            </div>)}
            {d.pending!=="0.00"&&uploads.filter(u=>u.periodId===d.periodId&&u.tax===taxOf(d.kind)).map(u=><div key={u.id} className="callout callout-info">
                <p>El cliente subió un comprobante el {new Date(u.date).toLocaleDateString("es-AR",{timeZone:"America/Argentina/Buenos_Aires"})}. Revisalo antes de registrarlo.</p>
                <div className="toolbar">
                    <a className="btn btn-secondary" href={uploadUrl(u)}>Descargar</a>
                    {canEdit&&<><button className="btn btn-primary" disabled={busy} onClick={()=>void run(()=>takeUpload(d.id,u))}>Registrar con este comprobante</button>
                    <button className="btn btn-secondary" disabled={busy} onClick={()=>void run(()=>discard(u))}>Descartar</button></>}
                </div>
            </div>)}
            {canEdit&&d.pending!=="0.00"&&<button className="btn btn-secondary" disabled={busy} onClick={()=>open(d.id)}>Registrar pago con PDF</button>}
            {selected===d.id&&<form onSubmit={e=>{e.preventDefault();void run(submit);}}>
                <fieldset className="stack" disabled={busy}>
                    {!payment&&<label>Comprobante de pago en PDF (hasta 3 MB)
                        <input type="file" accept="application/pdf" onChange={e=>{
                            const f=e.target.files?.[0];if(f)void run(()=>preview(f));else open(selected);
                        }}/>
                    </label>}
                    {(pdf||payment)&&<>
                        <fieldset className="stack" disabled={!!payment} onChange={reset}>
                            <legend>Verificá los datos del pago</legend>
                            <label>Fecha de pago<input required type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
                            <label>Capital abonado sin intereses ni gastos<input inputMode="decimal" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
                            <label>VEP o referencia<input required maxLength={60} value={reference} onChange={e=>setReference(e.target.value)}/></label>
                            <label>Cuenta de pago<select required value={accountId} onChange={e=>setAccount(e.target.value)}>
                                <option value="">Elegí una cuenta</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
                            </select></label>
                        </fieldset>
                        {candidates&&(candidates.length?<label>Débito del extracto<select required value={movementId} onChange={e=>setMovement(e.target.value)}>
                            <option value="">Seleccioná el movimiento</option>
                            {candidates.map(c=><option key={c.id} value={c.id}>{c.financialAccount.label} · {c.description}</option>)}
                        </select></label>:<p>Sin débitos coincidentes por fecha, cuenta e importe. {payment?"Revisá el extracto.":"Podés vincular el débito después."}</p>)}
                        {candidates&&!payment&&<label><input type="checkbox" required checked={confirmed} onChange={e=>confirm(e.target.checked)}/> Verifiqué el pago, el período y el importe. El pago todavía no está contabilizado.</label>}
                        <button className="btn btn-primary" disabled={!!payment&&candidates?.length===0}>{!candidates?"Buscar débito":payment?"Confirmar vínculo":"Registrar pago y generar asiento"}</button>
                    </>}
                    <button type="button" className="btn btn-secondary" onClick={()=>open("")}>Cancelar</button>
                    {message&&<p role="alert">{message}</p>}
                    {busy&&<p role="status">Procesando…</p>}
                </fieldset>
            </form>}
        </div>)}
        {!selected&&message&&<p role="status">{message}</p>}
    </section>;
}
