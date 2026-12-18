import {it,expect} from "vitest";
import {prepareDraft} from "../lib/billing-check";
const input={cuit:"20-12345678-6",recipientCuit:"30-99999999-5",issuerCondition:"Responsable Inscripto",recipientCondition:"1",point:"5",date:"2026-11-12",rate:"210",amount:"121.00"};
it("prepara factura A sin redondeo binario",()=>expect(prepareDraft(input)).toMatchObject({letter:"A",point:"00005",net:"100,00",iva:"21,00"}));
it("prepara una B",()=>expect(prepareDraft({...input,recipientCondition:"5"}).letter).toBe("B"));
it("prepara una C",()=>expect(prepareDraft({...input,issuerCondition:"Monotributo",rate:"0"}).letter).toBe("C"));
it("no admite autofactura, PDV cero ni fecha inválida",()=>{
 for(const bad of [{recipientCuit:input.cuit},{point:"00000"},{date:"2026-02-29"}])expect(()=>prepareDraft({...input,...bad})).toThrow();
});
