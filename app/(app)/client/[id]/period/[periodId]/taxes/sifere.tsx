"use client";
import {useState,useRef} from "react";
import {compareSifere,type Registered} from "@/lib/sifere-control";
import {display} from "@/lib/iibb/cm-draft";

export function Sifere({records}:{records:Registered[]}){
    const [rows,setRows]=useState<ReturnType<typeof compareSifere>>([]);
    const [error,setError]=useState("");
    const version=useRef(0);
    async function load(file?:File){
        const id=++version.current;
        setRows([]);setError("");
        if(!file)return;
        try{
            if(file.size>512*1024||!file.name.toLowerCase().endsWith(".xlsx"))throw Error();
            const XLSX=await import("xlsx");
            const data=await file.arrayBuffer();
            if(new DataView(data).getUint32(0)!==0x504b0304)throw Error();
            const book=XLSX.read(data,{type:"array",sheetRows:26,sheets:0});
            const sheet=book.Sheets[book.SheetNames[0]];
            const range=XLSX.utils.decode_range(sheet["!fullref"]??sheet["!ref"]??"A1");
            if(range.e.r>24||range.e.c>8||book.SheetNames.length!==1)throw Error();
            const grid=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,blankrows:false});
            if(id===version.current)setRows(compareSifere(grid,records));
        }catch{if(id===version.current)setError("No se pudo validar el resumen. Usá excelDeduccPais original (.xlsx, hasta 512 KB), con una fila completa por jurisdicción e importes sin separador de miles.")}
    }
    return <section className="card"><h2>Control del resumen de SIFERE</h2>
        <p>Elegí excelDeduccPais del cliente y mes abiertos. El resumen no identifica CUIT ni período. Se compara en este navegador y no genera deducciones.</p>
        <input type="file" accept=".xlsx" aria-label="Resumen de deducciones SIFERE" onChange={e=>load(e.target.files?.[0])}/>
        {error&&<p role="alert">{error}</p>}
        {!!rows.length&&<div className="table-wrap">
            <p>Diferencia = SIFERE menos detalle fiscal importado. Las compras y cargas manuales se muestran aparte. Verificá su respaldo y evitá duplicarlas. Las aduaneras requieren control separado.</p>
            <table className="table"><thead><tr>{["Jur.","Concepto","SIFERE","Importado","Cantidad fiscal / app","Diferencia","Compras y manuales","Control"].map(x=><th key={x}>{x}</th>)}</tr></thead>
            <tbody>{rows.map(r=><tr key={r.code+r.type}><td>{r.code}</td><td>{r.type}</td>
                <td>{r.missing?"—":display(r.total)}</td><td>{display(r.imported)}</td><td>{r.missing?"—":r.count} / {r.qty}</td>
                <td>{r.missing?"—":display(r.total-r.imported)}</td><td>{display(r.local)} ({r.localCount})</td>
                <td>{r.missing?"Sin fila fiscal":r.total!==r.imported||r.count!==r.qty?"Revisar diferencia":r.localCount?"Revisar respaldo":"Totales iguales"}</td></tr>)}</tbody></table>
        </div>}
    </section>
}
