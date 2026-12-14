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
