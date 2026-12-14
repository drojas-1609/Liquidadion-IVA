import {display} from "@/lib/iibb/cm-draft";
import {kinds,type Credit,type settlement} from "@/lib/iibb/cm-settlement";
import {jurisdictionLabel} from "@/lib/iibb/jurisdictions";

type Props = {
    codes:string[]; activities:string[]; descriptions:Record<string,string>; rates:Record<string,string>;
    origins:Record<string,string>; credits:Credit[]; rows:ReturnType<typeof settlement>;
    adjustments:Record<string,bigint>; period:string; client:string;
};
const zero=BigInt(0);
const money=(v?:bigint)=>v===undefined?"Pendiente":"$ "+display(v);
const labels=["Retenciones de IIBB","Percepciones de IIBB","Recaudaciones bancarias (SIRCREB)","Retenciones SIRTAC"];
const excel=(v?:bigint)=>v===undefined?"Pendiente":Number(v)/100;

export function CmReport({codes,activities,descriptions,rates,origins,credits,rows,adjustments,period,client}:Props){
    const cards=codes.map(code=>{
        const row=rows.find(r=>r.code===code);
        const detail=activities.map(activity=>{
            const rate=rates[activity+"-"+code];
            const a=row?.detail.find(d=>d.activity===activity);
            return {name:[activity,descriptions[activity]].filter(Boolean).join(" · "),rate:rate==="EXEMPT"?"Exento":rate?rate.replace(".",",")+" %":"Pendiente",base:a?.base,tax:a?.amount};
        });
        const base=row?.detail.reduce((a,d)=>a+d.base,zero);
        const items:[string,bigint|undefined][]=[
            ["Saldo a favor de períodos anteriores",adjustments["prior"+code]],
            ...kinds.map((k,i):[string,bigint]=>[labels[i],credits.filter(c=>c.code===code&&c.kind===k).reduce((v,c)=>v+BigInt(c.amount),zero)]),
            ["Otros créditos y pagos a cuenta",adjustments["payment"+code]],
            ["Otros débitos (suman al impuesto)",adjustments["debit"+code]],
            ["Total deducciones",row?row.deductions+adjustments["prior"+code]+adjustments["payment"+code]:undefined]
        ];
        return {code,title:jurisdictionLabel(code),origin:BigInt(origins[code]??0),row,detail,base,items};
    });
    async function download(){
        const x=await import("xlsx");
        const book=x.utils.book_new();
        for(const c of cards){
            const sheet=x.utils.aoa_to_sheet([
                ["Liquidación de Ingresos Brutos",period],[client],["Convenio Multilateral",c.title],
                [c.row?"Papel de trabajo CM03":"Borrador pendiente de cálculo"],
                ["Ingresos de origen",excel(c.origin)],["Base imponible distribuida",excel(c.base)],
                ["Actividad","Base","Alícuota","Impuesto"],
                ...c.detail.map(d=>[d.name,excel(d.base),d.rate,excel(d.tax)]),
                ["Total liquidación del impuesto",excel(c.row?.tax)],["Deducciones y ajustes"],
                ...c.items.map(([l,v])=>[l,excel(v)]),
                ["Saldo a favor de DGR",excel(c.row?.payable)],["Saldo a favor del contribuyente",excel(c.row?.favor)]
            ]);
            sheet["!cols"]=[{wch:65},{wch:28},{wch:18},{wch:22}];
            for(const key of Object.keys(sheet))if(sheet[key]?.t==="n")sheet[key].z='#,##0.00';
            x.utils.book_append_sheet(book,sheet,c.code);
        }
        x.writeFile(book,"IIBB-CM03-"+period.replace("/","-")+".xlsx");
    }
    return <>
        <div style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap"}}>
            <a className="btn btn-secondary" href="#datos-cm03">Datos de la DDJJ y cálculo</a>
            {!!codes.length&&<button className="btn btn-primary" type="button" onClick={download}>Exportar a Excel{!rows.length?" · borrador":""}</button>}
        </div>
        {cards.map(({code,title,origin,row,detail,base,items})=><section className="card" key={code}>
            <h2 style={{borderBottom:"1px solid var(--border)",paddingBottom:14,marginBottom:18}}>Ingresos Brutos (IIBB) — {title}</h2>
            <h3>Liquidación del impuesto</h3>
            <p style={{marginBlock:12}}>Ingresos de origen antes de distribuir · {money(origin)}</p>
            <div className="table-wrap"><table className="table">
                <thead><tr><th>Actividad</th><th className="num">Base</th><th className="num">Alícuota</th><th className="num">Impuesto</th></tr></thead>
                <tbody>{detail.map(d=><tr key={d.name}><td>{d.name}</td><td className="num">{money(d.base)}</td><td className="num">{d.rate}</td><td className="num">{money(d.tax)}</td></tr>)}</tbody>
                <tfoot><tr><th>Total liquidación del impuesto</th><th className="num">{money(base)}</th><td/><th className="num">{money(row?.tax)}</th></tr></tfoot>
            </table></div>
            <h3 style={{marginBlock:14}}>Deducciones y ajustes</h3>
            {items.map(([label,value],i)=><div key={label} style={{display:"flex",justifyContent:"space-between",gap:12,paddingBlock:5,...(i===items.length-1?{borderTop:"1px dashed var(--border)",fontWeight:600}:{})}}>
                <span>{label}</span><span>{money(value)}</span>
            </div>)}
            <div style={{display:"flex",justifyContent:"space-between",gap:12,marginTop:16,padding:16,fontWeight:700,fontSize:"1.15rem",background:"var(--surface-hover)",borderRadius:"var(--radius-md)"}}>
                {row?<><span>{row.favor>zero?"Saldo a favor del contribuyente":row.payable>zero?"Saldo a favor de DGR":"Sin saldo"}</span>
                    <span style={{color:row.payable>zero?"var(--error)":"var(--success)"}}>{money(row.favor||row.payable)}</span></>:<><span>Saldo pendiente de cálculo</span><a href="#datos-cm03">Completar datos</a></>}
            </div>
        </section>)}
    </>;
}
