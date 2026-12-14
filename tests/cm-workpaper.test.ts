import {expect,it} from "vitest";
import {calculateCM} from "@/lib/iibb/cm-workpaper";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {Position} from "@/app/(app)/client/[id]/period/[periodId]/position";
const source={codes:["901","920"],groups:[{activity:"692000",article:10,place:"920",amount:"100000"}],rates:{"692000-901":"EXEMPT","692000-920":"3"},credits:[{kind:"SIRCREB",code:"920",amount:"1000"}]};
const fields={office:"multi",active901:"on",active920:"on",rent901:"100",rent920:"100",place0:"920",prior901:"5",prior920:"0",payment901:"0",payment920:"0",debit901:"0",debit920:"0"};
it("recupera oficinas, saldos a favor y deuda sin compensar jurisdicciones",()=>{
    const {rows}=calculateCM(source,JSON.parse(JSON.stringify(fields)));
    expect(rows.map(r=>[String(r.payable),String(r.favor)])).toEqual([["0","500"],["1700","0"]]);
    const saved=rows.map(r=>({code:r.code,payable:String(r.payable),favor:String(r.favor)}));
    const html=renderToStaticMarkup(createElement(Position,{saved,href:"/",cm:true,local:null,pending:false}));
    expect(html).toContain("17,00");
    expect(html).toContain("5,00");
});
it("no acepta alícuotas reemplazadas en el formulario",()=>{
    expect(()=>calculateCM(source,{...fields,"rate692000-920":"0"})).toThrow();
});
