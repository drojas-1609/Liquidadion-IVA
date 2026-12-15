import {expect,it,vi} from "vitest";
import {createHmac} from "node:crypto";
import {deroSignature} from "../lib/dero-auth";
import {buildInvoiceInputV2} from "../lib/api-input";
import {resolveManualInvoice} from "../lib/manual-invoice";
it("rechaza firmas vencidas y cambios de importe",()=>{
 const key="cf".repeat(32),ts="1760000000";
 vi.stubEnv("DERO_SALES_KEY",key);
 try{
 const h=new Headers({"x-dero-time":ts,"x-dero-signature":createHmac("sha256",Buffer.from(key,"hex")).update(ts+".121").digest("hex")});
 expect(deroSignature(h,"121",+ts*1000)).toBe(true);
 expect(deroSignature(h,"125",+ts*1000)).toBe(false);
 expect(deroSignature(h,"121",+ts*1000+121000)).toBe(false);
 }finally{vi.unstubAllEnvs()}
});
it.each([1,3,6,8])("resuelve venta y signo del tipo %i",voucherCode=>{
 const sale=buildInvoiceInputV2({contractVersion:2,category:"SALES",periodId:"p",date:"2026-05-10",voucherCode,voucherVariant:voucherCode<6?"NONE":null,pointOfSale:5,number:1,netAmount:"100.00",vatRate:"21",counterparty:{name:"Receptor",docType:80,docNumber:"30999999995",vatConditionCode:voucherCode<6?1:5}});
 if(!sale.ok)throw Error(sale.error);
 const r=resolveManualInvoice(sale.data,1);
 if(!r.ok)throw Error(r.error);
 expect(r.data.model.voucherTotalAmount.toFixed(2)).toBe("121.00");
 expect(r.data.legacy.totalAmount.toFixed(2)).toBe([3,8].includes(voucherCode)?"-121.00":"121.00");
});
