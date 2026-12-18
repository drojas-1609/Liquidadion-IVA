import {expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {pack,unpack,weeklySlot} from "@/lib/drive/weekly";
it("respalda el domingo desde las 03 hasta antes de las 06 en Argentina",()=>{
 for(const [time,ok] of [["05:59",false],["06:00",true],["08:59",true],["09:00",false]] as const)
    expect(weeklySlot(new Date("2026-12-20T"+time+":00Z"))).toBe(ok?"2026-12-20":null);
 expect(weeklySlot(new Date("2026-12-21T06:00:00Z"))).toBeNull();
});
it("conserva precisión, detecta alteraciones y rechaza otra clave",()=>{
 const key=Buffer.alloc(32,1),raw='{"monto":9999999999999999.99}';
 const bytes=pack(raw,key);
 expect(unpack(bytes,key)).toBe(raw);
 expect(()=>unpack(bytes,Buffer.alloc(32))).toThrow();
 bytes[50]^=1;
 expect(()=>unpack(bytes,key)).toThrow();
});
