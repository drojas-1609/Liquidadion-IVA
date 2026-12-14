"use client";
import {useState,useRef} from "react";
import {monthlyPaper} from "@/lib/cm-history";
import {display} from "@/lib/iibb/cm-draft";
import {jurisdictionLabel} from "@/lib/iibb/jurisdictions";

export function History({cuit,period}:{cuit:string;period:string}){
    const [rows,setRows]=useState<ReturnType<typeof monthlyPaper>>([]);
    const [message,setMessage]=useState("");
    const version=useRef(0);
    async function load(file?:File){
        const id=++version.current;
        setRows([]);setMessage("");
        if(!file)return;
        try{
            if(file.size>2097152||!file.name.toLowerCase().endsWith(".xlsx"))throw Error();
            const x=await import("xlsx");
            const bytes=await file.arrayBuffer();
            if(new DataView(bytes).getUint32(0)!==0x504b0304)throw Error();
            const b=x.read(bytes,{type:"array",sheets:0,sheetRows:3000});
            const sheet=b.Sheets[b.SheetNames[0]];
            const range=x.utils.decode_range(sheet["!fullref"]??sheet["!ref"]??"A1");
            if(range.e.r>=3000||range.e.c>=30||b.SheetNames.length!==1)throw Error();
            if(id!==version.current)return;
            const grid=x.utils.sheet_to_json<unknown[]>(sheet,{header:1,range:0,blankrows:true});
            setRows(monthlyPaper(grid,cuit,period));
        }catch{if(id===version.current)setMessage("Revisá el CUIT, mes completo, columnas e importes del archivo SIFERE_WEB_DDJJ (.xlsx, hasta 2 MB).")}
    }
    return <section className="card stack">
        <h2>Consultar una liquidación anterior</h2>
        <p>Abrí el papel mensual SIFERE_WEB_DDJJ de {period}. La consulta es local, no guarda cambios ni acredita presentación.</p>
        <input type="file" accept=".xlsx" aria-label="Papel mensual de IIBB" onChange={e=>load(e.target.files?.[0])}/>
        {message&&<p role="alert">{message}</p>}
        {!!rows.length&&<div className="table-wrap"><table className="table"><caption>Resultado del archivo · {period}</caption>
            <thead><tr>{["Jurisdicción","Base","Impuesto","SIRCREB","A pagar","A favor"].map(h=><th key={h}>{h}</th>)}</tr></thead>
            <tbody>{rows.map(r=><tr key={r.code}><td>{jurisdictionLabel(r.code)}</td><td>{display(r.base)}</td><td>{display(r.tax)}</td><td>{display(r.bank)}</td><td>{r.balance>0?display(r.balance):"0,00"}</td><td>{r.balance<0?display(-r.balance):"0,00"}</td></tr>)}</tbody>
        </table></div>}
    </section>
}
