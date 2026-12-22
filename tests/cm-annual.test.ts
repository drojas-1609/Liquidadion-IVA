import {expect,it} from "vitest";
import {annual,studio} from "../lib/iibb/cm-annual";
const codes=["901","920"];
const rows=Array.from({length:12},(_,i)=>codes.map(c=>"2025"+String(i+1).padStart(2,"0")+";"+c+";1,01;0;0;0")).flat();
it("concilia meses por jurisdicción",()=>{
 expect(annual(rows.join("\n"),"2025",codes)[1][1][0]).toBe(BigInt(1212));
 for(const r of [rows.slice(1),rows.concat(rows[0]),rows.concat("202601;901;0;0;0;0")])
 expect(()=>annual(r.join("\n"),"2025",codes)).toThrow();
});
it("exige respaldo de comunes y permite primer año",()=>{
 const d=new FormData();
 codes.forEach(c=>d.set("active"+c,"on"));
 d.set("shared901","10");d.set("rent920","20");
 expect(()=>studio(d,codes)).toThrow();
 d.set("note901","m²");
 expect(studio(d,codes)).toEqual([BigInt(1000),BigInt(2000)]);
 d.set("first","on");
 expect(studio(d,codes)).toEqual([BigInt(100),BigInt(100)]);
});
