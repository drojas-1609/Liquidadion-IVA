import {it,expect,vi} from "vitest";
import {destination,newPeriod} from "../lib/dero-period";
const nov={month:11,year:2026},dec={...nov,month:12},sep={...nov,month:9};
it("usa noviembre abierto aun después de abrir diciembre",()=>expect(destination(nov,{status:"OPEN"},dec)).toBe("use"));
it("no reabre un mes cerrado",()=>expect(destination(sep,{status:"CLOSED"},nov)).toBe("closed"));
it("septiembre ausente queda en revisión",()=>expect(destination(sep,null,nov)).toBe("review"));
it("abre diciembre después de noviembre",()=>expect(destination(dec,null,nov)).toBe("create"));
it("admite el primer período",()=>expect(destination(nov,null,null)).toBe("create"));
it("cambia de año",()=>expect(destination({month:1,year:2027},null,dec)).toBe("create"));
it("comprueba el último mes después de bloquear al cliente",async()=>{
 const create=vi.fn();
 const tx={$queryRaw:vi.fn().mockResolvedValue([{id:"c"}]),period:{findFirst:vi.fn().mockResolvedValue(dec),create}};
 await expect(newPeriod(tx as never,{clientId:"c",organizationId:"o",actorProfileId:"p"},nov)).rejects.toThrow("Cambió");
 expect(create).not.toHaveBeenCalled();
});
