import {it,expect,vi} from "vitest";
import {readFileSync,readdirSync} from "node:fs";
import * as XLSX from "xlsx";
import {D} from "@/lib/decimal";
import {JOURNAL_KINDS} from "@/lib/accounting/journal";
import {applyPayment,uniquePairs} from "@/lib/bank-statements/collections";
import {taxLabel,makeBook,workbook} from "@/lib/bank-statements/workbook";
import {usdLookup} from "@/lib/bank-statements/usd-lookup";
import type {PrismaClient} from "@prisma/client";

const scope={organizationId:"test",clientId:"cliente",profileId:"test"};
const inv={id:"a",key:"80|1|100.00",date:"2025-12-01"};
const mov={...inv,id:"m"};
it("solo aplica uno a uno, respeta fecha, documento e importe",()=>{
    expect(uniquePairs([inv],[mov])).toEqual([{invoiceId:"a",movementId:"m"}]);
    expect(uniquePairs([inv,inv],[mov])).toEqual([]);
    expect(uniquePairs([inv],[mov,mov])).toEqual([]);
    expect(uniquePairs([inv],[{...mov,date:"2025-11-30"}])).toEqual([]);
    expect(uniquePairs([inv],[{...mov,key:"80|2|100.00"}])).toEqual([]);
});
it("mantiene el catálogo de asientos en Postgres y RLS",()=>{
    const sql=readFileSync("prisma/migrations/20261215140000_invoice_payments/migration.sql","utf8");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    // El CHECK vigente es el de la última migración que lo redefine.
    const dirs=readdirSync("prisma/migrations",{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort();
    const last=dirs.map(d=>readFileSync("prisma/migrations/"+d+"/migration.sql","utf8")).filter(s=>s.includes('ADD CONSTRAINT "JournalEntry_kind_check"')).at(-1)!;
    expect(last.match(/"JournalEntry_kind_check" CHECK \("kind" IN \(([^)]*)\)\)/)?.[1]).toBe(JOURNAL_KINDS.map(k=>"'"+k+"'").join(", "));
});
it("genera un libro numérico con identificadores de texto y sin ejecutar fórmulas externas",()=>{
    const sheet=XLSX.read(makeBook({Resumen:[["CUIT","Texto","Importe"],["000005","=1+1",-500.12]]})).Sheets.Resumen;
    expect(sheet.A2.v).toBe("000005");expect(sheet.B2.f).toBeUndefined();expect(sheet.C2.v).toBe(-500.12);
    expect(taxLabel("SIRCREB RG")).toBe("SIRCREB");
    expect(taxLabel("IVA")).toBe("IVA");
    expect(taxLabel("SIRCUPA")).toBe("SIRCUPA");
});
it("separa recaudación bancaria de lo informado y descuenta devoluciones",async()=>{
    const cbu="1".repeat(22);
    const db={auditLog:{create:vi.fn()},bankMovement:{findMany:async()=>[-50,5].map(amount=>({
        financialAccount:{id:"a",accountRef:cbu,label:"Banco",chartAccountCode:"1"},date:new Date("2025-12-01"),description:"SIRCREB",amount:D(amount),balance:D(150)
    }))},taxRecord:{findMany:async()=>[{amount:D(40),cbu,period:{year:2025,month:12}}]}} as unknown as PrismaClient;
    const file=await workbook(db,scope,{from:"2025-12",to:"2025-12"},false,true);
    const sheets=XLSX.read(file.bytes).Sheets;
    expect(sheets["Control fiscal"].F2.v).toBe(5);
    expect(sheets.Impuestos.C3.v).toBe("Banco");
});
function fixture(){
    const lines=vi.fn(),payment=vi.fn(),auto=vi.fn();
    const tx={invoice:{findMany:async()=>[{...inv,totalAmount:D(100),voucherDate:new Date(inv.date),counterpartyDocType:80,counterpartyDocNumber:"20123456786"}]},
        bankMovement:{findMany:async()=>[{id:"m",amount:D(90),matchSource:"MANUAL",date:new Date(inv.date),description:"Pago",counterparty:{docType:80,docNumber:"20123456786"}}]},
        invoicePayment:{findMany:async():Promise<{invoiceId:string;creditId?:string;amount:ReturnType<typeof D>}[]>=>[{invoiceId:"a",amount:D(10)}],create:payment,findUnique:async()=>null,createMany:auto.mockResolvedValue({count:1})},
        chartAccount:{findMany:async()=>["CASH","CUSTOMERS","SUPPLIERS"].map(role=>({role,id:role,imputable:true,active:true}))},
        period:{findFirst:async()=>null},fiscalYear:{findFirst:async()=>null},clientCounterparty:{findFirst:async()=>null},
        journalEntry:{findUnique:async()=>null,aggregate:async()=>({_max:{number:0}}),create:async()=>({id:"entry"})},journalLine:{createMany:lines},auditLog:{create:vi.fn()}};
    return {db:{$transaction:(f:(arg:typeof tx)=>unknown)=>f(tx)} as unknown as PrismaClient,lines,payment,auto,tx};
}
it.each([true,false])("registra caja parcial y rechaza superar saldo, ventas %s",async sales=>{
    const {db,lines,payment}=fixture();
    const body={mode:"cashInvoice",invoiceId:"a",sales,amount:"30,20",date:inv.date,reference:"123"};
    await applyPayment(db,scope,body);
    expect(lines.mock.calls[0][0].data[0][sales?"debit":"credit"].toFixed(2)).toBe("30.20");
    expect(lines.mock.calls[0][0].data[1][sales?"credit":"debit"].toFixed(2)).toBe("30.20");
    await expect(applyPayment(db,scope,{...body,amount:"90.01"})).rejects.toThrow();
    expect(payment).toHaveBeenCalledTimes(1);
});
it("no duplica el asiento bancario y acota la aplicación automática",async()=>{
    const {db,auto,lines}=fixture();
    const body={mode:"matchInvoices",sales:true};
    expect(await applyPayment(db,scope,body,{movementId:"otro"})).toEqual({count:0});
    expect(await applyPayment(db,scope,body,{movementId:"m"})).toEqual({count:1});
    expect(auto.mock.calls[0][0].data[0].invoiceId).toBe("a");
    expect(lines).not.toHaveBeenCalled();
});
it("prueba BCRA sin caché ni datos del cliente",async()=>{
    const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({status:200,results:[{fecha:"2025-12-31",detalle:[{codigoMoneda:"USD",tipoCotizacion:1400}]}]})});
    vi.stubGlobal("fetch",fetch);
    try{
        const data=await usdLookup({} as PrismaClient,"org","cliente",{mode:"bcraTest",date:"2026-01-01",text:"",rate:""});
        expect(data).toMatchObject({date:"2025-12-31",rate:"1400.0000"});
        expect(fetch.mock.calls[0][0]).toContain("fechadesde=2025-12-25&fechahasta=2026-01-01");
        for(const date of ["2025-02-29","2099-02-01",""])await expect(usdLookup({} as PrismaClient,"org","cliente",{mode:"bcraTest",date,text:"",rate:""})).rejects.toThrow(/fecha/);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0][1].cache).toBe("no-store");
        expect(fetch.mock.calls[0][0]).not.toContain("cliente");
    }finally{vi.unstubAllGlobals();}
});
it("aplica un anticipo en dos facturas y evita sobreaplicar",async()=>{
    const {db,auto,tx}=fixture();
    const [doc]=await tx.invoice.findMany();
    tx.invoice.findMany=async()=>[doc,{...doc,id:"b",voucherDate:new Date("2026-01-02")}];
    const data={mode:"allocate",movementId:"m",sales:true,part_a:"25",part_b:"60,25"};
    await expect(applyPayment(db,scope,{...data,part_b:"66"})).rejects.toThrow();
    auto.mockResolvedValue({count:2});
    expect(await applyPayment(db,scope,data)).toEqual({count:2});
    expect(auto.mock.calls[0][0].data[1].date.toISOString()).toContain("2026-01-02");
});
it("descuenta compensaciones previas del saldo de la NC",async()=>{
    const {db,auto,tx,lines}=fixture();
    const [doc]=await tx.invoice.findMany();
    tx.invoice.findMany=async()=>[doc,{...doc,id:"nc",voucherCode:3}];
    tx.invoicePayment.findMany=async()=>[{invoiceId:"a",amount:D(10)},{invoiceId:"otra",creditId:"nc",amount:D(75)}];
    const data={mode:"allocate",creditId:"nc",sales:true,part_a:"25"};
    await expect(applyPayment(db,scope,{...data,part_a:"26"})).rejects.toThrow();
    await applyPayment(db,scope,data);
    expect(auto.mock.calls[0][0].data[0].source).toBe("CREDIT");
    expect(lines).not.toHaveBeenCalled();
});
