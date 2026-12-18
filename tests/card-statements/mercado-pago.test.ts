import { expect,it } from "vitest";
import { parseCardStatement,detectCardFormat } from "@/lib/card-statements/parse";
import { cardFingerprints,previewCardStatement,confirmCardStatement } from "@/lib/card-statements/service";
import type {Prisma} from "@prisma/client";

function example(){
    return [
        "Tarjeta de crédito", "Consolidado", "Saldo del periodo anterior  $ 0,00",
        "Consumos  $ 200,00  US$ 4,01", "Impuestos e intereses  $ 1,25",
        "Pagos anticipados  -$ 20,00", "Ajustes y reembolsos  -$ 10,00",
        "Total a pagar  $ 171,25  US$ 4,01", "DETALLE DE MOVIMIENTOS",
        "Composición del saldo del periodo anterior","12/dic  Total a pagar del periodo anterior  $ 50,00",
        "17/dic  Pago del resumen  -$ 50,00", "Consumos",
        "2/dic  LOCAL  2 de 3  001  $ 100,00","2/dic  LOCAL  2 de 3  002  $ 100,00",
        "1/ene  TIENDA  003  US$ 4,01","Impuestos e intereses","2/ene  PERCEP IVA  $ 1,25",
        "Pagos anticipados","3/ene  Pago anticipado  -$ 20,00","Ajustes y reembolsos",
        "4/ene  Reembolso  1 de 2  005  -$ 10,00", "Total a pagar  $ 171,25  US$ 4,01",
        "INFORMACIÓN ADICIONAL","Cierre actual  12 de enero  Vencimiento actual  17 de enero",
        "Este resumen pertenece a Cliente Sintético, CUIT 20111111112, DNI 11111111","Mercado Pago"
    ].map((text,y)=>({text,y,page:1,cells:text.split("  ").map((text,x)=>({text,x}))}));
}
it("separa el pago del mes anterior, anticipos, impuestos y devolución en cuotas",()=>{
    const p=parseCardStatement(example(),"2026-01");
    expect(p.errors).toEqual([]);
    expect([p.format,p.closeDate,p.dueDate]).toEqual(["CARD_MP","2026-01-12","2026-01-17"]);
    expect(p.previous.ars.toFixed(2)).toBe("50.00");
    expect(p.payments.ars.toFixed(2)).toBe("-70.00");
    expect(p.items.map(i=>i.kind)).toEqual(["INSTALLMENT","INSTALLMENT","PURCHASE","TAX","CREDIT"]);
    expect(p.items[0]).toMatchObject({coupon:"001",date:"2025-12-02",installment:{n:2,of:3}});
    expect(p.items[4].installment).toBeNull();
    expect(p.total.usd.toFixed(2)).toBe("4.01");
    expect(new Set(cardFingerprints("a",p.closeDate!,p.items)).size).toBe(5);
});
it("no toma la billetera como tarjeta",()=>{
    expect(detectCardFormat(example().slice(-2))).toBeNull();
});
it("exige año y mes coincidente y bloquea detalles incompletos",()=>{
    expect(parseCardStatement(example()).errors.length).toBeGreaterThan(0);
    expect(parseCardStatement(example(),"2026-02").errors.length).toBeGreaterThan(0);
    expect(parseCardStatement(example().filter(r=>!r.text.includes("002")),"2026-01").errors.length).toBeGreaterThan(0);
});
it("bloquea el CUIT de otro cliente",async()=>{
    const db={client:{findFirst:async()=>({cuit:"20222222223"})}} as unknown as Prisma.TransactionClient;
    await expect(previewCardStatement(db,{organizationId:"o",clientId:"c",profileId:"p"},{sha:"test",parsed:parseCardStatement(example(),"2026-01")})).rejects.toThrow(/CUIT/);
});

it("la confirmación guarda una vez y el reintento no agrega movimientos",async()=>{
 const read={parsed:parseCardStatement(example(),"2026-01"),sha:"test"};
 let saved=false,count=0;
 const list={findMany:async()=>[]};
 const tx={client:{findFirst:async()=>({cuit:read.parsed.accountRef})},financialAccount:{...list,findFirst:async()=>null,create:async()=>({id:"mp",active:true})},
 chartAccount:{...list,findFirst:async()=>({code:"card"})},movementRule:list,clientCounterparty:list,
 bankStatement:{findFirst:async()=>saved?{id:"s",financialAccountId:"mp"}:null,create:async()=>{saved=true;return {id:"s"}}},
 bankMovement:{...list,createMany:async({data}:{data:unknown[]})=>{count+=data.length}},auditLog:{create:async()=>({})}} as unknown as Prisma.TransactionClient;
 const scope={organizationId:"o",profileId:"p",clientId:"c"},input={exchangeRate:"1500",newAccount:{label:"MP",chartAccountCode:"card"}};
 expect((await previewCardStatement(tx,scope,read)).newMovements).toBe(5);
 expect((await confirmCardStatement(tx,scope,read,input)).inserted).toBe(5);
 expect((await confirmCardStatement(tx,scope,read,input)).inserted).toBe(0);
 expect(count).toBe(5);
});
