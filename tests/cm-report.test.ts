import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {it,expect} from "vitest";
import {CmReport} from "@/app/(app)/client/[id]/period/[periodId]/iibb-activities/cm-report";
import {settlement} from "@/lib/iibb/cm-settlement";

const props={
    codes:["901","920"],activities:["123456"],descriptions:{"123456":"Actividad de prueba"},
    rates:{"123456-901":"EXEMPT","123456-920":"3"},origins:{"920":"100000"},
    credits:[{code:"920",kind:"SIRCREB",amount:"3000"}],client:"Ejemplo",period:"01/2026"
};
it("muestra jurisdicciones y deducciones sin presentar un saldo ficticio",()=>{
    const html=renderToStaticMarkup(createElement(CmReport,{...props,rows:[],adjustments:{}}));
    expect(html.match(/Saldo pendiente de cálculo/g)).toHaveLength(2);
    expect(html).toContain("Exento");
    expect(html).toContain("$ 30,00");
    expect(html).not.toContain("Sin saldo");
});
it("separa origen, base y saldo a favor por jurisdicción",()=>{
    const rows=settlement(props.codes,[{article:10,place:"920",activity:"123456",amount:"100000"}],props.credits,
        k=>k==="office"?"901":k==="place0"?"920":k==="rate123456-920"?"3":"0");
    const adjustments=Object.fromEntries(props.codes.flatMap(c=>["prior","payment","debit"].map(k=>[k+c,BigInt(0)])));
    const html=renderToStaticMarkup(createElement(CmReport,{...props,rows,adjustments}));
    for(const v of ["$ 1.000,00","$ 800,00","$ 200,00","$ 24,00","$ 6,00","Saldo a favor del contribuyente","Sin saldo"])expect(html).toContain(v);
});
it("consolida sin netear saldos y detalla las distintas alícuotas por actividad",()=>{
    const groups=["123456","123457"].map(activity=>({activity,article:10,place:"920",amount:"100000"}));
    const credits=[{code:"901",kind:"SIRCREB",amount:"5000"}];
    const rates={"123456-901":"EXEMPT","123457-901":"EXEMPT","123456-920":"3","123457-920":"4"};
    const values:Record<string,string>={office:"901",place0:"920",place1:"920","rate123456-920":"3","rate123457-920":"4",debit920:"5",prior920:"1",payment920:"2"};
    const rows=settlement(props.codes,groups,credits,k=>values[k]??"0");
    const adjustments=Object.fromEntries(props.codes.flatMap(c=>["prior","payment","debit"].map(k=>[k+c,BigInt(Number(values[k+c]??0)*100)])));
    const html=renderToStaticMarkup(createElement(CmReport,{...props,groups,credits,rates,origins:{"920":"200000"},activities:groups.map(g=>g.activity),rows,adjustments}));
    const totals=html.split("<tfoot>")[1].split("</tfoot>")[0];
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
    expect(html).toContain("Varias");
    expect(html).toContain("3 %");
    expect(html).toContain("4 %");
    expect(totals).toContain("$ 58,00");
    expect(totals).toContain("$ 50,00");
    expect(totals).toContain("$ 53,00");
    expect(totals).not.toContain("$ 8,00");
});
