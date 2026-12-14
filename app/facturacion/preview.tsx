"use client";
import {useState} from "react";
import {display,units} from "@/lib/iibb/cm-draft";

export function Preview({amount}:{amount:string}){
    const [rate,setRate]=useState("");
    const total=units(amount,2);
    const factor=BigInt(1000+Number(rate));
    const net=(total*BigInt(1000)+factor/BigInt(2))/factor;
    return <details><summary>Simular IVA incluido</summary>
        <label>Alícuota de la operación
            <select value={rate} onChange={e=>setRate(e.target.value)}>
                <option value="">Elegir</option>
                {[0,105,210,270].map(v=><option key={v} value={v}>{v/10} %</option>)}
            </select>
        </label>
        {rate&&<p>Neto $ {display(net)} · IVA $ {display(total-net)} · Total $ {display(total)}</p>}
        <small>Estimación para una única alícuota sin otros tributos. No se guarda ni solicita CAE.</small>
    </details>
}
