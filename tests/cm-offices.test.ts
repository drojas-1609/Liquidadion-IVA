import {it,expect} from "vitest";
import { offices,settlement } from "../lib/iibb/cm-settlement";
import {parsePoint,rulesAt} from "../lib/iibb/cm-point";
import {draftInput} from "../lib/billing-portal";
const codes=["901","920"];
it("el artículo del PDV conserva vigencias y se valida",()=>{
    const p={pointOfSale:5,article:10,jurisdiction:"901",since:202610,until:null};
    expect(parsePoint(p)).toEqual(p);
    expect(parsePoint({...p,article:15})).toBeNull();
    expect(rulesAt([p],202610).get(5)?.article).toBe(10);
});
it("artículo 10 con oficinas múltiples conserva el total e impide gastos sin sustento",()=>{
    expect(offices(BigInt(10000),"920",codes,[60,40].map(BigInt))).toEqual([1200,8800].map(BigInt));
    expect(()=>offices(BigInt(100),"901",codes,[0,0].map(BigInt))).toThrow();
    for(let n=0;n<100;n++)expect(offices(BigInt(n),"901",codes,[7,3].map(BigInt)).reduce((a,b)=>a+b)).toBe(BigInt(n));
    const values:Record<string,string>={place0:"920",office:"multi",cost901:"60",cost920:"40","rate11-901":"0","rate11-920":"3"};
    const rows=settlement(codes,[{activity:"11",article:10,place:"920",amount:"10000"}],[],k=>values[k]??"0");
    expect(rows.map(r=>Number(r.tax))).toEqual([0,264]);
});
it("los borradores descartan identificadores de cliente recibidos y montos inválidos",()=>{
    const f=new FormData();
    f.set("recipient","Receptor"); f.set("concept","Servicio");f.set("amount","15,40"); f.set("clientId","otro");
    expect(draftInput(f)).toEqual({recipient:"Receptor",concept:"Servicio",amount:"15.40"});
    f.set("amount","0,00");expect(draftInput(f)).toBeNull();
});
