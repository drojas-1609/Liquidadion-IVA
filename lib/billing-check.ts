import {normalizeCuit} from "./cuit";
import {clientConditionCode} from "./client-condition";
import {checkVoucherCombination} from "./arca/voucher-matrix";
import {display,units} from "./iibb/cm-draft";
export function prepareDraft(d:{cuit:string;recipientCuit:string;issuerCondition:string;recipientCondition:string;point:string;date:string;rate:string;amount:string}){
 const buyer=normalizeCuit(d.recipientCuit),seller=normalizeCuit(d.cuit);
 if(!buyer.ok||!seller.ok||buyer.value===seller.value)throw Error("Revisá el CUIT del receptor.");
 if(!/^\d{1,5}$/.test(d.point)||!Number(d.point))throw Error("Revisá el punto de venta.");
 if(!/^20\d\d-\d\d-\d\d$/.test(d.date)||!Number.isFinite(Date.parse(d.date))||new Date(d.date).toISOString().slice(0,10)!==d.date)throw Error("Revisá la fecha.");
 const issuer=clientConditionCode(d.issuerCondition),receiver=Number(d.recipientCondition);
 if(![1,4,5,6].includes(receiver))throw Error("Elegí la condición de IVA del receptor.");
 const voucherCode=issuer===1?([1,6].includes(receiver)?1:6):11;
 const rule=checkVoucherCombination({direction:"SALES",clientCondition:issuer,counterpartyCondition:receiver,voucherCode,dateIso:d.date,
  voucherVariant:voucherCode===1?"NONE":null,turivaRelationCode:null,counterpartyDocType:80});
 if(!rule.ok)throw Error(rule.error);
 if(!(issuer===1?["0","105","210","270"]:["0"]).includes(d.rate))throw Error("Elegí la alícuota.");
 const total=units(d.amount,2),scale=BigInt(1000+Number(d.rate));
 if(total<=0)throw Error("Revisá el importe.");
 const net=(total*BigInt(1000)+scale/BigInt(2))/scale;
 return {letter:voucherCode===1?"A":voucherCode===6?"B":"C",point:d.point.padStart(5,"0"),date:d.date,
  buyer:buyer.value,net:display(net),iva:display(total-net),total:display(total)};
}
