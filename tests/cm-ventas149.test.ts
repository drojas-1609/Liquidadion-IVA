import {it,expect} from "vitest";
import {learnConcepts} from "../lib/dero-learning";
import {settlement} from "../lib/iibb/cm-settlement";

const note=(s:string)=>"Dero Gestión · CAE 12345678901234 · Revisar actividad · "+s;
const example=(s:string,code="1")=>({workNote:note(s),iibbActivityCode:code});
it("aprende por concepto y omite combinaciones ambiguas",()=>{
    const suggest=learnConcepts([example("Liquidación de sueldos 11/2026"),example("IVA"),example("Asesoramiento"),example("Asesoramiento","2"),example("Constitución SAS","3")],["1","2"]);
    expect(suggest(note("Liquidacion de sueldos 12/2026 · IVA"))?.suggestion).toBe("1");
    expect(suggest(note("IVA · Otro"))?.suggestion).toBeNull();
    expect(suggest(note("Asesoramiento"))?.conflict).toBe(true);
    expect(suggest(note("Constitución SAS"))?.suggestion).toBeNull();
    expect(suggest("IVA")).toBeNull();
});
it("IVA informado con NC y alícuotas distintas, sin alterar bases ni impuesto",()=>{
    const groups=[{activity:"a",article:10,place:"920",amount:"10000"},{activity:"b",article:2,place:"",amount:"5000"}];
    const read=(k:string)=>({office:"901",place0:"920",cu901:"0.5",cu920:"0.5","ratea-920":"3"} as Record<string,string>)[k]??"0";
    const codes=["901","920"];
    const rows=settlement(codes,groups,[],read,["1050","-101"]);
    expect(rows.map(r=>r.vat)).toEqual([BigInt(159),BigInt(790)]);
    expect(rows.map(({vat,...r})=>({...r,check:!!vat}))).toEqual(settlement(codes,groups,[],read).map(r=>({...r,check:true})));
});
it("conserva el centavo de diferencia entre IVA facturado y tasa teórica",()=>{
    const groups=["10000","20000"].map((amount,i)=>({activity:"a",article:10,place:i?"920":"901",amount}));
    const rows=settlement(["901","920"],groups,[],k=>({office:"901",place0:"901",place1:"920"} as Record<string,string>)[k]??"0",["2101","4200"]);
    expect(rows.map(r=>r.vat)).toEqual([BigInt(2941),BigInt(3360)]);
});
