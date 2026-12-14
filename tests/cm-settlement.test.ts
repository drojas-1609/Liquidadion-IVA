import {it,expect} from "vitest";
import {fiscalActivities} from "../lib/iibb/fiscal-activities";
import {professional, settlement} from "../lib/iibb/cm-settlement";
const list = ["ARCA","NAES","PROVINCIAL","PROVINCIAL"].map((n,i)=>({nomenclator:n,nomenclatorJurisdiction:["","","901","920"][i],code:["11","11","23","24"][i]}));
it("no mezcla CLAE, NAES y nomencladores locales incluso con el mismo código",()=>{
    expect(fiscalActivities(list,"CONVENIO_MULTILATERAL",["901","920"])).toEqual([list[1]]);
    expect(fiscalActivities(list,"LOCAL",["920"])).toEqual([list[3]]);
    expect(fiscalActivities(list,"LOCAL",["902"])).toEqual([list[1]]);
    expect(fiscalActivities([list[0]],"LOCAL",["901"])).toEqual([]);
});
const codes=["901","920"];
it("art. 10 conserva centavos y no duplica honorarios dentro de una jurisdicción",()=>{
    expect(professional(BigInt(10001),"920","901",codes)).toEqual([2000,8001].map(BigInt));
    expect(professional(BigInt(10001),"901","901",codes)).toEqual([10001,0].map(BigInt));
    expect(()=>professional(BigInt(10),"","901",codes)).toThrow();
});
it("combina artículos y aplica cada crédito una vez sin compensación entre fiscos",()=>{
    const groups=[{activity:"11",article:10,place:"920",amount:"10000"},{activity:"11",article:2,place:"",amount:"10000"}];
    const inputs: Record<string,string>={office:"901",place0:"920",cu901:"0,5",cu920:"0,5","rate11-901":"3","rate11-920":"4",prior920:"1"};
    const read=(k:string)=>inputs[k]??"0";
    const credit={code:"901",kind:"SIRCREB",amount:"300"};
    const result=settlement(codes,groups,[credit],read);
    expect(result.map(r=>[Number(r.payable),Number(r.favor)])).toEqual([[0,90],[420,0]]);
    expect(()=>settlement(codes,groups,[{...credit,code:""}],read)).toThrow();
    expect(()=>settlement(codes,[{...groups[0],article:6}],[],read)).toThrow();
});
