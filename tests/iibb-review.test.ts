import {expect,it} from "vitest";
import {Prisma} from "@prisma/client";
import {reviewIibb} from "../lib/iibb-review";
const amount=new Prisma.Decimal(10);
const date=new Date("2025-09-01");
const doc={id:"x",pointOfSale:3,number:1,counterpartyDocNumber:null,voucherCode:1,voucherDate:date,date,iibbPerceptionAmount:amount,otherTaxesAmount:null};
const tax={invoiceId:"x",type:"PERCEPCION IIBB",amount,date,agentCuit:null,pointOfSale:"00003",importSource:"TEST",jurisdictionCode:"920",voucherNumber:"1",certificateNumber:null,description:null};
it("mantiene visible la compra incluso sin deducción o sin cruce",()=>{
 expect(reviewIibb([doc],[])[0].amount).toBeNull();
 expect(reviewIibb([doc],[{...tax,importSource:null}])[0].issues.length).toBe(1);
 expect(reviewIibb([doc],[tax])[0].issues).toEqual([]);
 expect(reviewIibb([doc],[{...tax,amount:amount.plus(1),pointOfSale:"5"}])[0].issues).toEqual(["Importe distinto","PDV distinto"]);
});
it("no concilia por monto solo y conserva el signo de NC",()=>{
 expect(reviewIibb([doc],[{...tax,invoiceId:null}])).toHaveLength(2);
 expect(reviewIibb([{...doc,voucherCode:3}],[{...tax,amount:amount.negated()}])[0].issues).toEqual([]);
 expect(reviewIibb([],[{...tax,type:"RETENCION IIBB",invoiceId:null}])[0].issues).toContain("Controlar certificado");
 expect(reviewIibb([{...doc,iibbPerceptionAmount:null,otherTaxesAmount:amount}],[])[0].physical).toBeNull();
});
