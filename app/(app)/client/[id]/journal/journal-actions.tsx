"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Msg = { tone: "status" | "alert"; text: string } | null;

async function send(url: string, method: string, body?: unknown) {
    const res = await fetch(url, { method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => null);
    return { ok: res.ok, json };
}

/** Generar asientos del período. */
export function JournalActions({ periods }: {
    periods: { id: string; label: string }[];
}) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [busy, setBusy] = useState(false);
    const [periodId, setPeriodId] = useState(periods[0]?.id ?? "");
    const [genMsg, setGenMsg] = useState<Msg>(null);

    async function run(fn: () => Promise<void>) {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true);
        try { await fn(); } finally { inFlight.current = false; setBusy(false); }
    }

    const generate = (kind: "VAT_POSITION" | "IIBB_POSITION" | "PURCHASES_BOOK" ) => run(async () => {
        setGenMsg(null);
        try {
            const { ok, json } = await send(`/api/periods/${encodeURIComponent(periodId)}/journal`, "POST", { kind });
            if (!ok) setGenMsg({ tone: "alert", text: json?.error?.message ?? "No se pudo generar el asiento." });
            else { setGenMsg({ tone: "status", text: `Asiento N.º ${json.number} ${json.replaced ? "regenerado" : "registrado"}.${Array.isArray(json.warnings) && json.warnings.length > 0 ? ` Avisos: ${json.warnings.join(" ")}` : ""}` }); router.refresh(); }
        } catch { setGenMsg({ tone: "alert", text: "No se pudo generar el asiento." }); }
    });

    return (
        <div className="stack-lg">
            <section className="card" aria-labelledby="gen-title">
                <h2 id="gen-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>Asientos del período</h2>
                {periods.length === 0 ? <p>El cliente no tiene períodos.</p> : (
                    <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", alignItems: "end" }}>
                        <label>Período
                            <select className="input" value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
                                {periods.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                            </select>
                        </label>
                        <button type="button" className="btn btn-primary" onClick={() => void generate("VAT_POSITION")}>Generar asiento de IVA</button>
                        <button type="button" className="btn btn-primary" onClick={() => void generate("IIBB_POSITION")}>Generar asiento de IIBB</button>
                        <button type="button" className="btn btn-secondary" onClick={() => void generate("PURCHASES_BOOK")}>Generar libro de compras por ficha</button>

                    </fieldset>
                )}
                <p className="hint">Sale de la liquidación vigente del período. Si ya existe, se reemplaza conservando el número.</p>
                {periodId&&<SalesProposal key={periodId} periodId={periodId}/>}
                {genMsg && <p role={genMsg.tone}>{genMsg.text}</p>}
            </section>
        </div>
    );
}

export function DeleteEntryButton({ clientId, entryId, number }: { clientId: string; entryId: string; number: number }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    async function del() {
        setBusy(true); setErr(null);
        try {
            const { ok, json } = await send(`/api/clients/${encodeURIComponent(clientId)}/journal/${encodeURIComponent(entryId)}`, "DELETE");
            if (!ok) setErr(json?.error?.message ?? "No se pudo anular.");
            else router.refresh();
        } catch { setErr("No se pudo anular."); } finally { setBusy(false); setConfirm(false); }
    }
    if (!confirm) return <button type="button" className="btn btn-secondary" onClick={() => setConfirm(true)}>Anular</button>;
    return (
        <span style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
            <span>¿Anular el asiento N.º {number}?</span>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void del()}>Sí, anular</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(false)}>No</button>
            {err && <span role="alert">{err}</span>}
        </span>
    );
}

function SalesProposal({periodId}:{periodId:string}){
    const router=useRouter();
    const [revision,refresh]=useState(0);
    const [proposal,show]=useState<{digest:string;existing?:number;warnings:string[];lines:{account:string;memo:string;debit:string;credit:string}[]} | null>(null);
    const [issue,report]=useState("");
    const [busy,setBusy]=useState(false);
    const url="/api/periods/"+encodeURIComponent(periodId)+"/journal";
    useEffect(()=>{
        let active=true;
        send(url,"POST",{kind:"SALES_BOOK",preview:true}).then(({ok,json})=>{
            if(!active)return;
            if(ok&&json?.digest)show(json);
            else report(json?.error?.message??"No se pudo sugerir el asiento.");
        }).catch(()=>{if(active)report("No se pudo consultar el libro de ventas.");});
        return ()=>{active=false;};
    },[url,revision]);
    async function confirm(){
        if(!proposal||busy)return;
        setBusy(true);
        try{
            const {ok,json}=await send(url,"POST",{kind:"SALES_BOOK",confirm:proposal.digest});
            report(ok?"Asiento registrado N.º "+json.number:json?.error?.message??"Revisá el asiento.");
            if(ok)router.refresh();
        }catch{report("Verificá el libro antes de volver a confirmar.");}
        finally{setBusy(false);show(null);}
    }
    const money=(v:string)=>Number(v).toLocaleString("es-AR",{minimumFractionDigits:2,maximumFractionDigits:2});
    return <section style={{overflowX:"auto",marginTop:16}}>
        <h3>Asiento sugerido de ventas</h3>
        {proposal?<div>
            {proposal.warnings.map((w,i)=><p key={i}>{w}</p>)}
            <table className="table"><thead><tr><th>Cuenta</th><th>Detalle</th><th>Debe</th><th>Haber</th></tr></thead>
            <tbody>{proposal.lines.map((l,i)=><tr key={i}><td>{l.account}</td><td>{l.memo}</td><td>{money(l.debit)}</td><td>{money(l.credit)}</td></tr>)}</tbody></table>
            <button type="button" disabled={busy} className="btn btn-primary" onClick={()=>void confirm()}>
                {proposal.existing?"Confirmar reemplazo del asiento N.º "+proposal.existing:"Confirmar asiento de ventas"}</button>
        </div>:<p role="status">{issue||"Consultando ventas…"}</p>}
        <button type="button" disabled={busy} className="btn btn-secondary" onClick={()=>{show(null);report("");refresh(n=>n+1);}}>Actualizar sugerencia</button>
    </section>;
}
