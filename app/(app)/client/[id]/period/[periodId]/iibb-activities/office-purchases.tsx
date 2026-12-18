"use client";
import {useState} from "react";
import {officeSummary,readPurchases,type Purchase} from "@/lib/iibb/office-purchases";
import {jurisdictionLabel} from "@/lib/iibb/jurisdictions";
import {display} from "@/lib/iibb/cm-draft";

export function OfficePurchases({onApply,load,cuit,codes,year}:{onApply:()=>void;load:()=>Promise<Purchase[]|null>;cuit:string;codes:string[];year:number}){
    const [rows,setRows]=useState<Purchase[]>([]);
    const [source,setSource]=useState("");
    const [basis,setBasis]=useState<"base"|"total">("base");
    const [choices,setChoices]=useState<Record<number,string>>({});
    const [message,say]=useState("");
    const [busy,setBusy]=useState(false);
    const [checked,check]=useState(false);
    async function read(file?:File){
        setRows([]);setChoices({});say("");check(false);setBusy(true);
        try{
            if(!file){
                const purchases=await load();
                if(!purchases)throw Error("Hay moneda extranjera o más de 10.000 filas. Revisá los importes manualmente.");
                if(!purchases.length)throw Error("Sin compras en los períodos de "+year+". Podés abrir un Excel histórico.");
                setSource("Sistema");setRows(purchases);
            }else{
                if(file.size>5000000||!file.name.toLowerCase().endsWith(".xlsx"))throw Error("Usá un XLSX de hasta 5 MB.");
                const x=await import("xlsx");
                const book=x.read(await file.arrayBuffer(),{type:"array",sheets:0,sheetRows:10012});
                const data=x.utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]],{header:1,raw:false,defval:""});
                if(data.length>=10012)throw Error("El libro supera el límite de filas.");
                setRows(readPurchases(data,cuit,year));setSource("Excel histórico");
            }
        }catch(e){say(e instanceof Error?e.message:"No se pudo leer el origen.");}
        finally{setBusy(false);}
    }
    const {sums,missing,pending,excluded}=officeSummary(rows,choices,codes,basis);
    const groups=new Map<string,number[]>();
    rows.forEach((r,i)=>{
        const key=[r.supplier,r.destination].filter(Boolean).join(" · ");
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key)!.push(i);
    });
    function choose(ids:number[],value:string){
        const next={...choices};
        ids.forEach(i=>next[i]=value);
        setChoices(next);check(false);say("");
    }
    function selector(ids:number[],label:string){
        const v=choices[ids[0]]||"";
        return <select aria-label={label} value={ids.every(i=>(choices[i]||"")===v)?v:"mixed"} onChange={e=>choose(ids,e.target.value)}>
            <option value="">Revisar</option><option disabled value="mixed">Varias</option>
            {codes.map(c=><option key={c} value={c}>{jurisdictionLabel(c)}</option>)}
            <option value="omit">Excluir</option>
        </select>;
    }
    function apply(form:HTMLFormElement|null){
        if(!form||!checked||pending)return;
        const input=(k:string)=>form.elements.namedItem(k) as HTMLInputElement;
        if(input("first").checked)return say("El primer año usa partes iguales. Revisá la selección.");
        if(codes.filter(c=>input("active"+c).checked).length<2)return say("Marcá las oficinas que correspondan.");
        for(const [c,n] of sums){
            if(n<0||(!input("active"+c).checked&&rows.some((_,i)=>choices[i]===c)))return say("Revisá la oficina y el saldo de "+c+".");
        }
        if(![...sums.values()].some(v=>v>0))return say("Sin gastos positivos para trasladar.");
        if(codes.some(c=>Number(input("other"+c).value.replace(",",".")))&&!window.confirm("¿Reemplazar todos los importes de Otros directos por estos totales?"))return;
        for(const [c,n] of sums)input("other"+c).value=display(n).replaceAll(".","");
        onApply();
        say("Importes trasladados. Revisá y pulsá Recalcular IIBB para guardar los totales.");
    }
    return <details onChange={e=>e.stopPropagation()} className="card">
        <summary>Tomar gastos de compras de {year}</summary>
        <p>Usá una fuente por vez. El Excel de Aconpy se lee localmente y reemplaza la selección. No se crean períodos.</p>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={()=>void read()}>Consultar compras del sistema</button>
        <label> o abrir Comprobantes de compras <input type="file" accept=".xlsx" disabled={busy} onChange={e=>{
            const f=e.target.files?.[0];e.target.value="";if(f)void read(f);
        }}/></label>
        {busy&&<p>Leyendo compras…</p>}
        {!!rows.length&&<>
            <p>{source} · {rows.length} comprobantes. Seleccioná la oficina que soportó el gasto. La provincia destino es orientativa. Desplegá un proveedor para corregir excepciones.</p>
            {!!missing.length&&<p role="alert">Meses sin comprobantes: {missing.join(", ")}. Controlá la cobertura anual.</p>}
            <label>Importe de referencia <select value={basis} onChange={e=>{setBasis(e.target.value as "base"|"total");check(false);say("");}}>
                <option value="base">Importe sin IVA ni otros tributos separados</option><option value="total">Total del comprobante</option>
            </select></label>
            {[...groups].map(([key,ids])=><div key={key}>
                {selector(ids,"Grupo "+key)}
                <details><summary>{key} · {ids.length} · $ {display(ids.reduce((s,i)=>s+BigInt(rows[i][basis]),BigInt(0)))}</summary>
                {ids.map(i=><div key={i}>{selector([i],rows[i].label)} {rows[i].label} · $ {display(BigInt(rows[i][basis]))}</div>)}</details>
            </div>)}
            <p>{pending} pendientes · {excluded} excluidos</p>
            {[...sums].map(([c,n])=><p key={c}>{jurisdictionLabel(c)} · $ {display(n)}</p>)}
            <label><input type="checkbox" checked={checked} onChange={e=>check(e.target.checked)}/> Revisé el año, el importe y la asignación. No dupliqué gastos en otros rubros. Solo se guardan totales al recalcular.</label>
            <button type="button" disabled={!checked||!!pending} className="btn btn-secondary" onClick={e=>apply(e.currentTarget.form)}>Trasladar a Otros directos</button>
        </>}
        {message&&<p role="status">{message}</p>}
    </details>;
}
