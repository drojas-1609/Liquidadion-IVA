import {it,expect} from "vitest";
import {officeSummary,readPurchases} from "../lib/iibb/office-purchases";

const id="00000000000";
const header=[[" CUIT:",id],["Fecha","Comprobante","Cliente","Moneda","Cotización","Importe","IVA","Otros tributos","Total","Fecha IVA","Provincia destino"]];
const row=["01/02/2025","FC 1","A","PESOS","1","100.10","21","0","121.10","","SANTA CRUZ"];
const nc=[...row];nc[1]="NC 2";nc[5]="-10.10";nc[8]="12.10";
it("filtra por año y exige asignación, sin inferir por provincia",()=>{
    const a=readPurchases([...header,row,nc,["01/01/2026",...row.slice(1)]],id,2025);
    expect(a.length).toBe(2);
    const codes=["901","920"];
    const s=officeSummary(a,{},codes,"total");
    expect(s.pending).toBe(2);
    expect(s.missing).toHaveLength(11);
    expect(s.sums.get("920")).toEqual(BigInt(0));
    for(const [basis,n] of [["base",9000],["total",10900]] as const)
        expect(officeSummary(a,{0:"901",1:"901"},codes,basis).sums.get("901")).toEqual(BigInt(n));
    expect(officeSummary(a,{0:"omit",1:"902"},codes,"base")).toMatchObject({pending:1,excluded:1});
});
it("rechaza duplicados, CUIT, moneda y años incorrectos",()=>{
    expect(()=>readPurchases([...header,row,row],id,2025)).toThrow(/repetidos/);
    expect(()=>readPurchases([...header,row],"11111111111",2025)).toThrow(/CUIT/);
    expect(()=>readPurchases([...header,row],id,2026)).toThrow(/año/);
    expect(()=>readPurchases([...header,row.map(v=>v==="PESOS"?"USD":v)],id,2025)).toThrow(/moneda/);
});
