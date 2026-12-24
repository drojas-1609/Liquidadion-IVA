"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import type {Debt} from "@/lib/accounting/receipts";
import {formatMoney} from "@/lib/format";
import {jpegInPdf,readImageText,shrink} from "@/app/_components/receipt-image";

type Option={id:string;label:string;role?:string|null};
type Posted={id:string;number:number;date:string};
type Candidate={id:string;description:string;financialAccount:Option};
type Payment=Debt["payments"][number];
/** Comprobante que subió el cliente desde el enlace del aviso. */
type Upload={id:string;periodId:string;tax:"IVA"|"IIBB";date:string};
/** Importe escrito a mano («1.234,56» o «1234.56») en centavos; NaN si no se entiende. */
const cents=(raw:string)=>raw.trim()?Math.round(Number(raw.includes(",")?raw.replace(/\./g,"").replace(",","."):raw)*100):0;
const dmy=(iso:string)=>iso.split("-").reverse().join("/");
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
    const [noFile,setNoFile]=useState(false);
    const [notice,setNotice]=useState("");
    const [interest,setInterest]=useState("");
    const [idcb,setIdcb]=useState("");
    const [posted,setPosted]=useState<Posted[]>([]);
    const [postedId,setPostedId]=useState("");
    const [date,setDate]=useState("");
    const [amount,setAmount]=useState("");
    const [reference,setReference]=useState("");
    const [accountId,setAccount]=useState("");
    const [candidates,setCandidates]=useState<Candidate[]>();
    const [movementId,setMovement]=useState("");
    const [confirmed,confirm]=useState(false);
    function reset(){
        setCandidates(undefined);setMovement("");setPosted([]);setPostedId("");confirm(false);setMessage("");
    }
    function open(id:string,p?:Payment){
        reset();select(id);setPayment(p);setPdf("");setNoFile(false);setNotice("");setInterest("");setIdcb("");setDate(p?.date??"");setAmount(p?.amount??"");
        setReference(p?.reference??"");setAccount(p?.accountId??(accounts.find(a=>a.role==="WALLET")??accounts.find(a=>a.role==="BANK"))?.id??"");
    }
    async function run(task:()=>Promise<void>){
        setBusy(true);setMessage("");
        try{await task();}catch(e){setMessage(e instanceof Error?e.message:"No se pudo completar la operación.");}
        finally{setBusy(false);}
    }
    async function send(operation:string,content="",text=""){
        const r=await fetch("/api/clients/"+clientId+"/journal/tax-payment",{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({operation,pdf:content,text,obligationId:selected,entryId:payment?.entryId,postedId,date,amount,interest,idcb,reference,accountId,movementId,confirmed})});
        const json=await r.json().catch(()=>null);
        if(!r.ok||!json)throw Error(json?.error?.message??"Revisá el historial antes de reintentar.");
        return json;
    }
    async function preview(original:Blob,id=selected){
        open(id);
        const file=await shrink(original).catch(()=>{throw Error("No se pudo leer el archivo. Elegí un PDF o una foto JPG.");});
        if(file.size>3000000)throw Error("El archivo supera los 3 MB.");
        const content=await new Promise<string>((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(String(reader.result).split(",")[1]);
            reader.onerror=()=>reject(Error("No se pudo leer el archivo."));
            reader.readAsDataURL(file);
        });
        let data=await send("previewReceipt",content);
        if(data.image){
            const scan=file.type==="image/jpeg"?file:jpegInPdf(new Uint8Array(await file.arrayBuffer()));
            const text=scan?await readImageText(new Blob([scan],{type:"image/jpeg"})).catch(()=>""):"";
            if(text)data=await send("previewReceipt",content,text);
        }
        const debt=debts.find(d=>d.id===id), due=cents(debt?.pending??""), capital=cents(data.capital), extra=cents(data.interest), read=capital?capital+extra:cents(data.amount);
        // Sin el detalle del VEP, si el comprobante trae más que el saldo, la diferencia se propone como intereses.
        const surplus=extra||(debt&&taxOf(debt.kind)&&read>due?read-due:0);
        setPdf(content);setDate(data.date);setReference(data.reference);
        setAmount(read?((read-surplus)/100).toFixed(2):"");setInterest(surplus>0?(surplus/100).toFixed(2):"");setIdcb(data.idcb);
        setNotice([!read&&!data.date&&!data.reference?"No se pudieron leer los datos: completalos a mano.":data.image?"Los datos se leyeron de una foto: comparalos con el comprobante.":"",
            capital&&cents(data.amount)&&cents(data.amount)!==capital+extra?"Lo leído no suma el total del comprobante ($ "+formatMoney(data.amount)+"): revisá cada importe.":"",
            capital&&capital!==due?"El comprobante paga $ "+formatMoney(data.capital)+" de impuesto y el saldo es $ "+formatMoney(debt!.pending)+".":
            !capital&&read&&read!==due?"El comprobante dice $ "+formatMoney(data.amount)+" y el saldo es $ "+formatMoney(debt!.pending)+". Revisá cuánto es impuesto y cuánto intereses.":""].filter(Boolean).join(" "));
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
            setCandidates(data.candidates);setPosted(data.posted??[]);
            return;
        }
        const result=await send(payment?"linkReceipt":"registerReceipt",pdf);
        open("");setMessage(result.linked?"Pago vinculado al asiento "+result.number+": el saldo ya está descontado.":"Pago registrado · Asiento "+result.number);router.refresh();
    }
    return <section className="card stack">
        <h2>Comprobantes de pago</h2>
        <p>Se muestran las deudas con asiento. El saldo descuenta los pagos vinculados. Adjuntá el comprobante y la app completa los datos: los revisás, los corregís si hace falta y se genera el asiento.</p>
        {!debts.length&&<p>Todavía no hay asientos con saldo a pagar.</p>}
        {debts.map(d=><div key={d.id} className="stack">
            <strong>{periods.find(p=>p.id===d.periodId)?.label} · {d.description} · Asiento {d.number}</strong>
            <p>{d.pending==="0.00"?"Pagado":d.payments.length?"Pago parcial":"Pendiente"} · Saldo $ {formatMoney(d.pending)} de $ {formatMoney(d.total)}</p>
            {d.payments.map(p=><div key={p.entryId}>
                {dmy(p.date)} · {p.reference} · $ {formatMoney(p.amount)} · Asiento {p.number} · {" "}
                {!p.backup?"Sin comprobante":p.backup.driveLink?<a href={p.backup.driveLink} target="_blank" rel="noreferrer">Ver comprobante en Drive</a>:"Respaldo "+(p.backup.status==="FAILED"?"con error":"pendiente")}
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
            {canEdit&&d.pending!=="0.00"&&<button className="btn btn-secondary" disabled={busy} onClick={()=>open(d.id)}>Registrar pago</button>}
            {selected===d.id&&<form onSubmit={e=>{e.preventDefault();void run(submit);}}>
                <fieldset className="stack" disabled={busy}>
                    {!payment&&<label>Comprobante de pago: PDF, foto o captura (JPG, PNG)
                        <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={e=>{
                            const f=e.target.files?.[0];if(f)void run(()=>preview(f));else open(selected);
                        }}/>
                    </label>}
                    {!payment&&!pdf&&!noFile&&taxOf(d.kind)&&<button type="button" className="btn btn-secondary" onClick={()=>{reset();setNoFile(true);setAmount(d.pending);}}>No tengo el comprobante</button>}
                    {notice&&<p role="status" className="callout callout-info">{notice}</p>}
                    {(pdf||payment||noFile)&&<>
                        <fieldset className="stack" disabled={!!payment} onChange={reset}>
                            <legend>Verificá los datos del pago</legend>
                            <label>Fecha de pago<input required type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
                            <label>Capital abonado sin intereses ni gastos<input inputMode="decimal" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
                            {taxOf(d.kind)&&!payment&&<>
                                <label>Intereses (si pagaste fuera de término)<input inputMode="decimal" placeholder="0,00" value={interest} onChange={e=>setInterest(e.target.value)}/></label>
                                <label>Impuesto a los débitos y créditos del pago<input inputMode="decimal" placeholder="0,00" value={idcb} onChange={e=>setIdcb(e.target.value)}/></label>
                                <p>Total pagado: <strong>$ {formatMoney(((cents(amount)+cents(interest)+cents(idcb))/100||0).toFixed(2))}</strong></p>
                            </>}
                            <label>VEP o referencia<input required maxLength={60} value={reference} onChange={e=>setReference(e.target.value)}/></label>
                            <label>Cuenta de pago<select required value={accountId} onChange={e=>setAccount(e.target.value)}>
                                <option value="">Elegí una cuenta</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
                            </select></label>
                        </fieldset>
                        {posted.length>0&&<label>Ya hay un asiento de pago por ese importe<select required value={postedId} onChange={e=>setPostedId(e.target.value)}>
                            <option value="">¿Es este mismo pago?</option>
                            {posted.map(e=><option key={e.id} value={e.id}>Sí, es el asiento {e.number} del {dmy(e.date)}: vincularlo sin generar otro</option>)}
                            <option value="NEW">No, es otro pago: generar un asiento nuevo</option>
                        </select></label>}
                        {candidates&&(!posted.length||postedId==="NEW")&&(candidates.length?<label>Débito del extracto<select required value={movementId} onChange={e=>setMovement(e.target.value)}>
                            <option value="">Seleccioná el movimiento</option>
                            {candidates.map(c=><option key={c.id} value={c.id}>{c.financialAccount.label} · {c.description}</option>)}
                        </select></label>:<p>Sin débitos coincidentes por fecha, cuenta e importe. {payment?"Revisá el extracto.":"Podés vincular el débito después."}</p>)}
                        {candidates&&!payment&&<p><label><input type="checkbox" required checked={confirmed} onChange={e=>confirm(e.target.checked)}/> Verifiqué el pago, el período y el importe.</label></p>}
                        </>}
                    <div className="toolbar">
                    {(pdf||payment||noFile)&&<button className="btn btn-primary" disabled={!!payment&&candidates?.length===0}>{!candidates?"Continuar":payment?"Confirmar vínculo":postedId&&postedId!=="NEW"?"Vincular el pago":"Registrar pago y generar asiento"}</button>}
                    <button type="button" className="btn btn-secondary" onClick={()=>open("")}>Cancelar</button>
                    </div>
                    {message&&<p role="alert">{message}</p>}
                    {busy&&<p role="status">Leyendo los datos… Una foto puede demorar unos segundos.</p>}
                </fieldset>
            </form>}
        </div>)}
        {!selected&&message&&<p role="status">{message}</p>}
    </section>;
}
