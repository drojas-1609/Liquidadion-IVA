import {it,expect} from "vitest";
import {buildIibbImportPreview} from "../lib/iibb-import/service";
import {compareSifere} from "../lib/sifere-control";

const line="0492020-00000000-02026/11"+"0".repeat(22)+"CAP000000000010.00";
const run=(s:string)=>buildIibbImportPreview(Buffer.from(s),{year:2026,month:11},new Map(),"p");
it("identidad bancaria compartida, separada por jurisdicción y ocurrencia",()=>{
    const rows=run([line,line,line.replace("04920","04901")].join("\n")).rows;
    expect(rows.map(r=>r.jurisdictionCode)).toEqual(["920","920","901"]);
    expect(rows[0].identity).toBe(run("202611"+"0".repeat(22)+"000000000010,00").rows[0].identity);
    expect(rows[0].identity).not.toBe(rows[1].identity);
    expect(rows[0].identity).toBe(rows[2].identity);
    expect(run(line.replace("/11","/10")).counts.REVIEW).toBe(1);
    expect(run(line.replace("CAP","XXX")).fileErrors.length).toBe(1);
});
const headers=["JURISDICCION",...["RETENCIONES","RECAUDACIONES_BANCARIAS","PERCEPCIONES","PERCEPCIONES_ADUANERAS"].flatMap(t=>["TOTAL_"+t,"CANTIDAD_"+t])];
const row=["920 - Santa Cruz",0,0,"10.00",1,0,0,0,0];
it("el resumen compara sin sumar manuales ni perder jurisdicciones",()=>{
    const r=compareSifere([headers,row],[{code:"920",type:"SIRCREB",reported:true,amount:"1000"},{code:"920",type:"SIRCREB",reported:false,amount:"1000"},{code:null,type:"RETENCION IIBB",reported:false,amount:"500"}]);
    expect(r[1].imported).toEqual(r[1].total);
    expect(r[1].localCount).toBe(1);
    expect(r[4].missing).toBe(true);
    expect(()=>compareSifere([headers,row,row],[])).toThrow();
});
