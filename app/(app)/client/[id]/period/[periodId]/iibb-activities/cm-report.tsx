import {useState} from "react";
import styles from "./cm-report.module.css";
import {display} from "@/lib/iibb/cm-draft";
import {kinds,type Credit,type Group,type settlement} from "@/lib/iibb/cm-settlement";
import {jurisdictionLabel} from "@/lib/iibb/jurisdictions";

type Props = {
    groups?:Group[]; codes:string[]; activities:string[]; descriptions:Record<string,string>; rates:Record<string,string>;
    origins:Record<string,string>; credits:Credit[]; rows:ReturnType<typeof settlement>;
    adjustments:Record<string,bigint>; period:string; client:string;
};
const zero=BigInt(0);
const money=(v?:bigint)=>v===undefined?"Pendiente":"$ "+display(v);
const labels=["Retenciones de IIBB","Percepciones de IIBB","Recaudaciones bancarias (SIRCREB)","Retenciones SIRTAC"];
const excel=(v?:bigint)=>v===undefined?"Pendiente":Number(v)/100;

export function CmReport({groups=[],codes,activities,descriptions,rates,origins,credits,rows,adjustments,period,client}:Props){
    const [expanded,setExpanded]=useState<string[]>([]);
    const cards=codes.map(code=>{
        const row=rows.find(r=>r.code===code);
        const detail=activities.map(activity=>{
            const rate=rates[activity+"-"+code];
            const a=row?.detail.find(d=>d.activity===activity);
            const articles=[...new Set(groups.filter(g=>g.activity===activity).map(g=>g.article))].join(", ");
            return {articles,name:[activity,descriptions[activity]].filter(Boolean).join(" · "),rate:rate==="EXEMPT"?"Exento":rate?rate.replace(".",",")+" %":"Pendiente",base:a?.base,tax:a?.amount};
        });
        const base=row?.detail.reduce((a,d)=>a+d.base,zero);
        const items:[string,bigint|undefined][]=[
            ["Saldo a favor de períodos anteriores",adjustments["prior"+code]],
            ...kinds.map((k,i):[string,bigint]=>[labels[i],credits.filter(c=>c.code===code&&c.kind===k).reduce((v,c)=>v+BigInt(c.amount),zero)]),
            ["Otros créditos y pagos a cuenta",adjustments["payment"+code]],
            ["Otros débitos (suman al impuesto)",adjustments["debit"+code]],
            ["Total deducciones",row?row.deductions+adjustments["prior"+code]+adjustments["payment"+code]:undefined]
        ];
        const ratesUsed=[...new Set(detail.filter(a=>!row||a.base!==zero).map(a=>a.rate))];
        const rate=ratesUsed.length>1?"Varias":ratesUsed[0]??"—";
        const deductions=items.at(-1)?.[1];
        const debit=adjustments["debit"+code];
        return {code,title:jurisdictionLabel(code),origin:BigInt(origins[code]??0),row,detail,base,items,rate,deductions,debit};
    });
    const complete=cards.length>0 && cards.every(c=>c.row);
    const sum=(fn:(c:typeof cards[number])=>bigint|undefined)=>complete?cards.reduce((a,c)=>a+(fn(c)??zero),zero):undefined;
    const totals={
        origin:cards.reduce((a,c)=>a+c.origin,zero),base:sum(c=>c.base),tax:sum(c=>c.row?.tax),
        deductions:sum(c=>c.deductions),debit:sum(c=>c.debit),payable:sum(c=>c.row?.payable),favor:sum(c=>c.row?.favor)
    };
    const headers=["Jurisdicción","Origen","Base imp.","Alícuota","Imp. det.","Deducciones","Débitos","A pagar","A favor"];
    const columns=["Jurisdicción","A · Gravados","B · No gravados (IVA)","C · Exentos","Total A+B+C"];
    const income=cards.map(c=>{
        const exempt=c.row?.detail.reduce((s,d)=>s+(rates[d.activity+"-"+c.code]==="EXEMPT"?d.base:zero),zero)??zero;
        const vat=c.row?.vat;
        return {name:c.title,values:[(c.base??zero)-exempt,vat,exempt,vat===undefined?undefined:vat+(c.base??zero)]};
    });
    if(complete) income.push({name:"Total",values:columns.slice(1).map((_,i)=>income.some(r=>r.values[i]===undefined)?undefined:income.reduce((s,r)=>s+(r.values[i]??zero),zero))});
    const summary=[
        ...cards.map(c=>[c.title,excel(c.origin),excel(c.base),c.rate,excel(c.row?.tax),excel(c.deductions),excel(c.debit),excel(c.row?.payable),excel(c.row?.favor)]),
        ["Total",excel(totals.origin),excel(totals.base),"",excel(totals.tax),excel(totals.deductions),excel(totals.debit),excel(totals.payable),excel(totals.favor)]
    ];
    async function download(){
        const x=await import("xlsx");
        const book=x.utils.book_new();
        const overview=x.utils.aoa_to_sheet([
            ["Convenio Multilateral · CM03",period,complete?"Papel de trabajo":"Borrador pendiente de cálculo"],[client],headers,...summary
        ]);
        overview["!cols"]=headers.map((_,i)=>({wch:i===0?42:19}));
        for(const key of Object.keys(overview))if(overview[key].t==="n")overview[key].z='#,##0.00';
        x.utils.book_append_sheet(book,overview,"Resumen CM03");
        if(complete){
            const sheet=x.utils.aoa_to_sheet([columns,...income.map(r=>[r.name,...r.values.map(excel)])]);
            sheet["!cols"]=columns.map(()=>({wch:29}));
            for(const key of Object.keys(sheet))if(sheet[key]?.t==="n")sheet[key].z='#,##0.00';
            x.utils.book_append_sheet(book,sheet,"Ingresos SIFERE");
        }
        for(const c of cards){
            const sheet=x.utils.aoa_to_sheet([
                ["Liquidación de Ingresos Brutos",period],[client],["Convenio Multilateral",c.title],
                [c.row?"Papel de trabajo CM03":"Borrador pendiente de cálculo"],
                ["Ingresos de origen",excel(c.origin)],["Base imponible distribuida",excel(c.base)],
                ["Actividad","Base","Alícuota","Impuesto","Artículo"],
                ...c.detail.map(d=>[d.name,excel(d.base),d.rate,excel(d.tax),d.articles]),
                ["Total liquidación del impuesto",excel(c.row?.tax)],["Deducciones y ajustes"],
                ...c.items.map(([l,v])=>[l,excel(v)]),
                ["Saldo a favor de DGR",excel(c.row?.payable)],["Saldo a favor del contribuyente",excel(c.row?.favor)]
            ]);
            sheet["!cols"]=[{wch:65},{wch:28},{wch:18},{wch:22},{wch:14}];
            for(const key of Object.keys(sheet))if(sheet[key]?.t==="n")sheet[key].z='#,##0.00';
            x.utils.book_append_sheet(book,sheet,c.code);
        }
        x.writeFile(book,"IIBB-CM03-"+period.replace("/","-")+".xlsx");
    }
    const amount=(value?:bigint)=>value===undefined?<span className={styles.muted}>—</span>:money(value);
    const all=expanded.length===codes.length;
    return <section className={styles.report}>
        <div className={styles.toolbar}>
            <h2>Resumen CM03</h2>
            <a className="btn btn-secondary" href="#datos-cm03">Datos de la DDJJ y cálculo</a>
            {!!codes.length&&<button className="btn btn-primary" type="button" onClick={download}>Exportar a Excel{!complete?" · borrador":""}</button>}
        </div>
        {!!codes.length && <>
        <div className={styles.legend}>
            <span>{complete?"Importes en pesos. Los saldos se totalizan por separado.":"Los guiones indican importes pendientes de cálculo."}</span>
            <button type="button" onClick={()=>setExpanded(all?[]:codes)}>{all?"Ocultar detalle":"Desplegar todas"}</button>
        </div>
        <div className={styles.scroll} tabIndex={0} role="region" aria-label="Liquidación por jurisdicción">
            <table className={styles.grid}>
                <thead>
                    <tr><th rowSpan={2} scope="col">Jurisdicción</th><th colSpan={4} scope="colgroup">Liquidación del impuesto</th>
                        <th colSpan={2} scope="colgroup">Deducciones y ajustes</th><th colSpan={2} scope="colgroup">Saldos</th></tr>
                    <tr>{headers.slice(1).map(h=><th key={h} scope="col">{h}</th>)}</tr>
                </thead>
                {cards.map(({code,title,origin,base,rate,row,detail,items,deductions,debit})=>{
                    const open=expanded.includes(code);
                    return <tbody key={code}>
                        <tr>
                            <th scope="row"><button type="button" aria-expanded={open} aria-controls={"cm-"+code} title={title}
                                onClick={()=>setExpanded(prev=>prev.includes(code)?prev.filter(c=>c!==code):[...prev,code])}>
                                <span aria-hidden="true">{open?"▾":"▸"}</span> {code==="901"?"901 · CABA":title}
                            </button></th>
                            <td>{money(origin)}</td><td>{amount(base)}</td><td>{rate}</td><td>{amount(row?.tax)}</td>
                            <td>{amount(deductions)}</td><td>{amount(debit)}</td>
                            <td className={row?.payable?styles.pay:undefined} title={!row?"Saldo pendiente de cálculo":row.payable?"Saldo a favor de DGR":"Sin saldo a pagar"}>{amount(row?.payable)}</td>
                            <td className={row?.favor?styles.favor:undefined} title="Saldo a favor del contribuyente">{amount(row?.favor)}</td>
                        </tr>
                        <tr id={"cm-"+code} hidden={!open}><td colSpan={9} className={styles.detail}>
                            <div className={styles.split}>
                                <table className="table" aria-label={"Actividades de "+title}>
                                    <thead><tr><th>Actividad NAES</th><th>Art.</th><th className="num">Base</th><th className="num">Alícuota</th><th className="num">Impuesto</th></tr></thead>
                                    <tbody>{detail.map(d=><tr key={d.name}><td>{d.name}</td><td>{d.articles||"—"}</td>
                                        <td className="num">{amount(d.base)}</td><td className="num">{d.rate}</td><td className="num">{amount(d.tax)}</td></tr>)}</tbody>
                                </table>
                                <dl>{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{amount(value)}</dd></div>)}</dl>
                            </div>
                        </td></tr>
                    </tbody>;
                })}
                <tfoot><tr><th scope="row">Total</th><td>{money(totals.origin)}</td><td>{amount(totals.base)}</td><td/>
                    <td>{amount(totals.tax)}</td><td>{amount(totals.deductions)}</td><td>{amount(totals.debit)}</td>
                    <td className={totals.payable?styles.pay:undefined}>{amount(totals.payable)}</td>
                    <td className={totals.favor?styles.favor:undefined}>{amount(totals.favor)}</td>
                </tr></tfoot>
            </table>
        </div>
        </>}
        {complete&&<div style={{overflowX:"auto"}}>
            <h3>Totales por jurisdicción · SIFERE</h3>
            <p className="muted">A + C coincide con la base. B propone el IVA de ventas neto de notas de crédito, distribuido como los ingresos. Revisá otros no gravados por separado. El IVA no modifica el impuesto.</p>
            <table className="table"><thead><tr>{columns.map(t=><th key={t}>{t}</th>)}</tr></thead>
            <tbody>{income.map(r=><tr key={r.name}><th scope="row">{r.name}</th>{r.values.map((v,i)=><td key={i}>{money(v)}</td>)}</tr>)}</tbody></table>
        </div>}
    </section>;
}
