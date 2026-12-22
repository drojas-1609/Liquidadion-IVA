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

import { NextRequest } from "next/server";
import { proxy } from "../proxy";
import { deroBody } from "../lib/dero-auth";

it("el proxy no lee ni clona el POST, la función autentica cada byte antes de usarlo",async()=>{
    const key="fa".repeat(32),ts=String(Math.floor(Date.now()/1000));
    vi.stubEnv("DERO_SALES_KEY",key);
    const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
    try {
        const body=JSON.stringify({detalle:"Asesoría",importe:"10.00"});
        function request(payload:string, signed=body, mime="application/json"){
            const signature=createHmac("sha256",Buffer.from(key,"hex")).update(ts+"."+signed).digest("hex");
            return new NextRequest("https://example.org/api/internal/dero",{method:"POST",body:payload,
                headers:{"content-type":mime,"x-dero-time":ts,"x-dero-signature":signature}});
        }
        for(const mime of ["application/json","application/json; charset=utf-8"]){
            const req=request(body,body,mime);
            const clone=vi.spyOn(req,"clone");
            expect((await proxy(req)).headers.get("x-middleware-next")).toBe("1");
            expect(clone).not.toHaveBeenCalled();
            expect(req.bodyUsed).toBe(false);
            expect(await deroBody(req)).toBe(body);
            expect(await deroBody(req)).toBeNull();
        }
        expect(await deroBody(request(body+" "))).toBeNull();
        expect(await deroBody(request("x".repeat(8193),"x".repeat(8193)))).toBeNull();
        const missing=request(body);
        missing.headers.delete("x-dero-signature");
        expect((await proxy(missing)).status).toBe(401);
        expect(await deroBody(missing)).toBeNull();
        expect(JSON.stringify(log.mock.calls)).not.toContain("Asesoría");
    } finally {log.mockRestore();vi.unstubAllEnvs()}
});
