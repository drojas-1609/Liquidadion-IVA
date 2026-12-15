import Link from "next/link";
import {formatMoney} from "@/lib/format";
import type {MPControl} from "@/lib/bank-statements/mp-settlement";

export function SettlementControl({clientId,report:r,busy,backup}:{
    clientId:string;report:MPControl;busy:boolean;backup:()=>void
}){
    const complete=r.matched===r.rows.length;
    const same=r.difference==="0.00";
    const status=!complete?"Revisar movimientos":r.official===null?"Falta el detalle fiscal":same?"Totales coincidentes":"Diferencia a revisar";
    return <section className="stack" style={{marginTop:20}}>
        <h3>Mercado Pago · Control de IIBB · {r.ym.split("-").reverse().join("/")}</h3>
        <p>{r.account} · {r.matched} de {r.rows.length} filas coinciden por ID e importe neto. El extracto tiene {r.other} movimientos adicionales.</p>
        <p>El Excel complementa el PDF. Este control no agrega movimientos, asientos ni deducciones.</p>
        <table className="table"><tbody>
            <tr><td>Neto del Excel</td><td>$ {formatMoney(r.net)}</td></tr>
            <tr><td>Impuestos descontados en {r.affected} operaciones</td><td>$ {formatMoney(r.taxes)}</td></tr>
            {r.fiscal.map(f=><tr key={f.code}><td>Recaudaciones importadas · CM {f.code}</td><td>$ {formatMoney(f.amount)}</td></tr>)}
            <tr><th>{status}</th><td>{r.difference===null?"Sin comparar":"Diferencia $ "+formatMoney(r.difference)}</td></tr>
        </tbody></table>
        <p>Mercado Pago agrupa los impuestos en TAXES_AMOUNT. Verificá la naturaleza de los descuentos con la documentación fiscal. La comparación es mensual por CVU.</p>
        {r.periodId?<Link href={`/client/${clientId}/period/${r.periodId}/taxes`}>Revisar o importar deducciones de IIBB</Link>:<p>Creá el período para comparar con SIFERE.</p>}
        <details open={!complete}>
            <summary>Ver operaciones, descuentos y diferencias</summary>
            <div style={{overflow:"auto",maxHeight:410}}>
                <table className="table"><thead><tr>{["Fecha","ID","Tipo","Bruto","Comisión","Impuestos descontados","Neto","PDF"].map(h=><th key={h}>{h}</th>)}</tr></thead>
                <tbody>{r.rows.map((row,i)=><tr key={i}>
                    <td>{row.date.split("-").reverse().join("/")}</td><td>{row.ref}</td><td>{row.type}</td>
                    {[row.gross,row.fee,row.deduction,row.net].map((v,j)=><td key={j}>{formatMoney(v)}</td>)}
                    <td>{row.matched?"Coincide":"Revisar"}</td>
                </tr>)}</tbody></table>
            </div>
        </details>
        {complete&&<button className="btn btn-secondary" type="button" onClick={backup} disabled={busy}>Respaldar Excel en Drive</button>}
    </section>;
}
