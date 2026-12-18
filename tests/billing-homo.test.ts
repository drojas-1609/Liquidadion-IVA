import {it,expect,vi,afterEach} from "vitest";
import {ensayoComprobante} from "../lib/billing-homo";
const input={cuit:"20-12345678-6",recipientCuit:"30-99999999-5",issuerCondition:"Responsable Inscripto",recipientCondition:"1",point:"5",date:"2026-11-12",rate:"210",amount:"1210.00"};
const ticket={token:"test",sign:"test",expiresAt:Date.now()+600000};
afterEach(()=>{vi.unstubAllGlobals()});
function mock(block="N",result="A"){
 const api=vi.fn(async(url:string,init:RequestInit)=>{
 expect(url).toBe("https://wswhomo.afip.gov.ar/wsfev1/service.asmx");
 const m=String(new Headers(init.headers).get("SOAPAction")).split("/").pop();
 const body=m==="FEParamGetPtosVenta"?`<ResultGet><PtoVenta><Nro>5</Nro><Bloqueado>${block}</Bloqueado></PtoVenta></ResultGet>`:
 m==="FECompUltimoAutorizado"?"<PtoVta>5</PtoVta><CbteTipo>1</CbteTipo><CbteNro>4</CbteNro>":
 `<FeCabResp><Cuit>20123456786</Cuit><PtoVta>5</PtoVta><CbteTipo>1</CbteTipo><Resultado>A</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><DocNro>30999999995</DocNro><CbteDesde>5</CbteDesde><CbteHasta>5</CbteHasta><Resultado>${result}</Resultado><CAE>12345678901234</CAE><CAEFchVto>20261122</CAEFchVto></FECAEDetResponse></FeDetResp>`;
 return new Response(`<Envelope xmlns="http://schemas.xmlsoap.org/soap/envelope/"><Body><${m}Response xmlns="http://ar.gov.afip.dif.FEV1/"><${m}Result>${body}</${m}Result></${m}Response></Body></Envelope>`);
 });vi.stubGlobal("fetch",api);return api;
}
it("solo homologación, importes decimales y numeración",async()=>{const api=mock();expect(await ensayoComprobante(input,ticket)).toMatchObject({validezFiscal:false,n:5});expect(api.mock.calls[2][1].body).toContain("<ImpNeto>1000.00</ImpNeto>")});
it("no solicita CAE con punto bloqueado",async()=>{const api=mock("S");await expect(ensayoComprobante(input,ticket)).rejects.toThrow("Punto");expect(api).toHaveBeenCalledTimes(1)});
it("rechazo sin reintento",async()=>{const api=mock("N","R");await expect(ensayoComprobante(input,ticket)).rejects.toThrow("CAE");expect(api).toHaveBeenCalledTimes(3)});
const servicio={desde:"2026-11-01",hasta:"2026-11-10",vencimiento:"2026-11-25"};
it("honorarios con fechas de servicio y de pago",async()=>{
 const api=mock();await ensayoComprobante(input,ticket,servicio);
 expect(api.mock.calls[2][1].body).toContain("<Concepto>2</Concepto>");
 expect(api.mock.calls[2][1].body).toContain("<FchServDesde>20261101</FchServDesde><FchServHasta>20261110</FchServHasta><FchVtoPago>20261125</FchVtoPago>");
});
it("no contacta a ARCA con período invertido",async()=>{
 const api=mock();await expect(ensayoComprobante(input,ticket,{...servicio,hasta:"2026-10-30"})).rejects.toThrow("Período");expect(api).not.toHaveBeenCalled();
});
