import {it,expect} from "vitest";
import {monthlyPaper} from "../lib/cm-history";
const grid=[[],[],[],[],[],["","00000000000"],["","01/10/2026"],["","31/10/2026"],[],
["Actividad","Regimen","Total Ventas","Coeficiente","Base Imp.","Alicuota","Imp. Det.","Saldo Favor","Retenciones","Percepciones","SIRCREB","Percep Adua","Créditos","Saldo"],
["920 - Santa Cruz",null,null,null,null,null,3,0,0,0,4,0,0,-1],
[692000,"Articulo 10",100,0,100,3,3]];
it("conserva el saldo a favor y valida cliente, período y detalle",()=>{
 expect(monthlyPaper(grid,"00000000000","10/2026")[0].balance).toEqual(BigInt(-100));
 expect(()=>monthlyPaper(grid,"00000000001","10/2026")).toThrow();
 expect(()=>monthlyPaper(grid,"00000000000","11/2026")).toThrow();
 expect(()=>monthlyPaper(grid.slice(0,-1),"00000000000","10/2026")).toThrow();
});
