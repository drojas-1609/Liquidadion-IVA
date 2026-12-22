import "server-only";
import {prepareDraft} from "./billing-check";
import {postSoap} from "./arca-padron/http";
import {child,childText,childrenNamed,parseXml,soapBody,escapeXml,SOAP_NAMESPACE} from "./arca-padron/xml";
import {buildLoginTicketRequest,buildLoginCmsRequest,parseLoginCmsResponse,WSAA_ENDPOINTS,ticketUsable,type CmsSigner,type WsaaTicket} from "./arca-padron/wsaa";

const ns="http://ar.gov.afip.dif.FEV1/";
const url="https://wswhomo.afip.gov.ar/wsfev1/service.asmx";
const deps=()=>({fetchImpl:fetch,timeoutMs:20000});
export async function ticketPrueba(signer:CmsSigner){
 const nowMs=Date.now();
 const cms=await signer(buildLoginTicketRequest({service:"wsfe",nowMs,uniqueId:Math.floor(nowMs/1000)}));
 const t=parseLoginCmsResponse(await postSoap(deps(),WSAA_ENDPOINTS.homologacion,buildLoginCmsRequest(cms),""));
 if(t.kind!=="TICKET"||!ticketUsable(t.ticket,Date.now()))throw Error("Sin autorización de homologación");
 return t.ticket;
}
// Uso interno con datos ficticios de productos o servicios en pesos. No persistir como venta.
type PeriodoServicio={desde:string;hasta:string;vencimiento:string};
export async function ensayoComprobante(d:Parameters<typeof prepareDraft>[0],ticket:WsaaTicket,servicio?:PeriodoServicio){
 let fechas="";
 if(servicio){
  const {desde,hasta,vencimiento}=servicio;
  for(const date of [desde,hasta,vencimiento]){
   if(!/^20\d\d-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)
    throw Error("Fecha de servicio inválida");
  }
  if(desde>hasta||vencimiento<d.date)throw Error("Período o vencimiento inválido");
  fechas=(`<FchServDesde>${desde}</FchServDesde><FchServHasta>${hasta}</FchServHasta><FchVtoPago>${vencimiento}</FchVtoPago>`).replaceAll("-","");
 }
 const f=prepareDraft(d);
 if(!ticketUsable(ticket,Date.now())||!ticket.token||!ticket.sign)throw Error("Ticket vencido");
 const type={A:1,B:6,C:11}[f.letter as "A"|"B"|"C"], point=Number(f.point);
 const id=({105:4,210:5,270:6} as Record<string,number>)[d.rate];
 if(type!==11&&!id)throw Error("El ensayo requiere una tasa gravada");
 const auth='<Auth><Token>'+escapeXml(ticket.token)+'</Token><Sign>'+escapeXml(ticket.sign)+'</Sign><Cuit>'+d.cuit.replace(/\D/g,"")+'</Cuit></Auth>';
 async function call(method:string,args=""){
  const body='<Envelope xmlns="'+SOAP_NAMESPACE+'"><Body><'+method+' xmlns="'+ns+'">'+auth+args+'</'+method+'></Body></Envelope>';
  const response=child(soapBody(parseXml(await postSoap(deps(),url,body,ns+method))),method+"Response");
  const result=child(response,method+"Result");
  if(response?.namespaceUri!==ns||result?.namespaceUri!==ns||child(result,"Errors"))throw Error("Revisar "+method+" en homologación");
  return result;
 }
 const points=child(await call("FEParamGetPtosVenta"),"ResultGet");
 if(!childrenNamed(points,"PtoVenta").some(p=>Number(childText(p,"Nro"))===point&&childText(p,"Bloqueado")==="N"&&!childText(p,"FchBaja")))throw Error("Punto no habilitado");
 const last=await call("FECompUltimoAutorizado",'<PtoVta>'+point+'</PtoVta><CbteTipo>'+type+'</CbteTipo>');
 const prev=childText(last,"CbteNro")??"";
 if(!/^\d{1,8}$/.test(prev)||Number(prev)>=99999999||Number(childText(last,"PtoVta"))!==point||Number(childText(last,"CbteTipo"))!==type)throw Error("Numeración inválida");
 const n=Number(prev)+1, money=(s:string)=>s.replaceAll(".","").replace(",",".");
 const net=money(type===11?f.total:f.net),iva=money(f.iva);
 const extra=type===11?"":`<Iva><AlicIva><Id>${id}</Id><BaseImp>${net}</BaseImp><Importe>${iva}</Importe></AlicIva></Iva>`;
 const payload=`<FeCAEReq><FeCabReq><CantReg>1</CantReg><PtoVta>${point}</PtoVta><CbteTipo>${type}</CbteTipo></FeCabReq><FeDetReq><FECAEDetRequest><Concepto>${servicio?2:1}</Concepto><DocTipo>80</DocTipo><DocNro>${f.buyer.replace(/\D/g,"")}</DocNro><CbteDesde>${n}</CbteDesde><CbteHasta>${n}</CbteHasta><CbteFch>${d.date.replaceAll("-","")}</CbteFch><ImpTotal>${money(f.total)}</ImpTotal><ImpTotConc>0</ImpTotConc><ImpNeto>${net}</ImpNeto><ImpOpEx>0</ImpOpEx><ImpTrib>0</ImpTrib><ImpIVA>${iva}</ImpIVA>${fechas}<MonId>PES</MonId><MonCotiz>1</MonCotiz><CondicionIVAReceptorId>${Number(d.recipientCondition)}</CondicionIVAReceptorId>${extra}</FECAEDetRequest></FeDetReq></FeCAEReq>`;
 const out=await call("FECAESolicitar",payload);
 const head=child(out,"FeCabResp"),details=childrenNamed(child(out,"FeDetResp"),"FECAEDetResponse"),row=details[0];
 const cae=childText(row,"CAE")??"",vence=childText(row,"CAEFchVto")??"";
 if(details.length!==1||childText(head,"Resultado")!=="A"||Number(childText(head,"PtoVta"))!==point||Number(childText(head,"CbteTipo"))!==type||
 childText(head,"Cuit")!==d.cuit.replace(/\D/g,"")||childText(row,"DocNro")!==f.buyer.replace(/\D/g,"")||childText(row,"Resultado")!=="A"||
 Number(childText(row,"CbteDesde"))!==n||Number(childText(row,"CbteHasta"))!==n||!/^\d{14}$/.test(cae)||!/^\d{8}$/.test(vence))throw Error("CAE de prueba no confirmado");
 return {ambiente:"homologacion",validezFiscal:false,point,type,n,cae,vence};
}
