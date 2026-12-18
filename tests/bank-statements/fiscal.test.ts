import {it,expect,vi} from "vitest";
import {Prisma,type PrismaClient} from "@prisma/client";
import {identify,plan,type Movement} from "@/lib/bank-statements/fiscal";
import {syncFiscal,onStatement} from "@/lib/bank-statements/fiscal-service";

const D=(n:number)=>new Prisma.Decimal(n);
const date=new Date("2026-11-12");
const client={iibbRegistration:"LOCAL",jurisdictions:[{jurisdictionCode:"920"}]};
const m:Movement={id:"one",date,originDate:null,amount:D(-100),usdAmount:null,reference:"1234567",description:"Perc. IVA",
    statementId:"s",financialAccount:{format:"BNA",label:"Banco",currency:"ARS",accountRef:"1"}};
const tax={id:"a",date,type:"PERCEPCION IVA",amount:D(100),voucherNumber:"0001234567",certificateNumber:null,agentCuit:"30500010912",
    jurisdictionCode:null,cbu:null,review:"REPORTED",fromInvoice:false,importSource:"ARCA_IVA",evidence:null};
const actor={clientId:"c",organizationId:"o",profileId:"p"},month={id:"nov",year:2026,month:11};
it.each([["Ret. IVA","RETENCION IVA"],["PERCEPCIÓN IVA","PERCEPCION IVA"],["PERC. ING. BRUTOS","PERCEPCION IIBB"],["RET IIBB","RETENCION IIBB"],["SIRCREB","SIRCREB"],["SIRTAC","SIRTAC"],["SIRCUPA","RETENCION IIBB"]])("identifica %s",(description,type)=>{
    const r=identify({...m,description},client);
    expect(r?.type).toBe(type);
    expect(r?.amount.toFixed(2)).toBe("100.00");
    expect(r?.jurisdictionCode).toBe(type.includes("IVA")?null:"920");
});
it("no infiere el impuesto, la moneda ni la provincia de CM",()=>{
    for(const description of ["IVA 21%","PERC GANANCIAS","IVA RET IIBB","TRANSFERENCIA"])expect(identify({...m,description},client)).toBeNull();
    expect(identify({...m,usdAmount:D(10)},client)).toBeNull();
    const cm={...client,iibbRegistration:"CONVENIO_MULTILATERAL"};
    expect(identify({...m,description:"RET IIBB"},cm)?.unresolved).toBe(true);
    expect(identify({...m,description:"RET IIBB CABA"},cm)?.jurisdictionCode).toBe("901");
});
it("respeta agente, exclusión, reverso y referencias distintas",()=>{
    expect(plan([m],[{...tax,agentCuit:"11111111111"}],client,"s")[0].match).toBeNull();
    expect(plan([m],[{...tax,review:"REJECTED"}],client,"s")[0].blocked).toBe(true);
    expect(identify({...m,amount:D(10),description:"REVERSO PERCEP IVA"},client)?.amount.toNumber()).toBe(-10);
    expect(plan([m,{...m,id:"two",reference:"7654321"}],[tax,{...tax,id:"b",voucherNumber:"7654321"}],client,"s").map(p=>p.match?.id)).toEqual(["a","b"]);
});
it("no consume dos veces ni decide empates por orden",()=>{
    expect(plan([m],[{...tax,evidence:"MOV#one"}],client,"s")).toHaveLength(0);
    expect(plan([m],[tax,{...tax,id:"b"}],client,"s")[0].blocked).toBe(true);
    expect(plan([m,{...m,id:"two"}],[tax],client,"s").every(p=>p.blocked)).toBe(true);
});
it("tarjeta usa fecha original y preserva la diferencia",()=>{
    const card={...m,date:new Date("2026-11-30"),originDate:date,financialAccount:{...m.financialAccount,format:"CARD_BNA_VISA"}};
    const p=plan([card],[{...tax,amount:D(98)}],client,"s")[0];
    expect(p.match?.id).toBe("a");
    expect(p.proof).toContain("Diferencia");
});
for(const type of ["PERCEPCION IVA","RETENCION IVA","RETENCION IIBB","PERCEPCION IIBB"])for(const bankFirst of [true,false]){
    it(type+" banco primero "+bankFirst,async()=>{
        const rows:typeof tax[]=[];
        const db={bankMovement:{findMany:async()=>[{...m,description:type}]},client:{findFirstOrThrow:async()=>client},
            taxRecord:{findMany:async()=>rows,createMany:({data}:{data:typeof tax[]})=>rows.push({...tax,...data[0],id:"bank"}),
                deleteMany:()=>rows.splice(rows.findIndex(t=>t.id==="bank"),1),
                updateMany:({data,where}:{data:Partial<typeof tax>;where:{id:string}})=>Object.assign(rows.find(t=>t.id===where.id)!,data)},
            auditLog:{create:vi.fn()}} as unknown as Prisma.TransactionClient;
        if(bankFirst){
            await syncFiscal(db,actor,month,"s");
            expect(rows[0].importSource).toBe("MOV#one");
            expect(rows[0].amount.toNumber()).toBe(100);
        }
        rows.push({...tax,type,jurisdictionCode:type.includes("IIBB")?"920":null} as typeof tax);
        await syncFiscal(db,actor,month,bankFirst?undefined:"s");
        await syncFiscal(db,actor,month);
        expect(rows).toHaveLength(1);
        expect(rows[0].id).toBe("a");
        expect(rows[0].evidence).toContain("MOV#one");
        expect(await onStatement(db as PrismaClient,actor,{statementId:"s",replayed:true})).toBe("");
    });
}
it("SIRCREB mensual por CBU, importe y jurisdicción",()=>{
    const cbu="1".repeat(22);
    const debit={...m,description:"SIRCREB",financialAccount:{...m.financialAccount,accountRef:cbu}};
    const monthly={...tax,type:"SIRCREB",date:new Date("2026-11-30"),cbu,jurisdictionCode:"920",voucherNumber:null};
    expect(plan([debit],[monthly],client,"s")[0].match?.id).toBe("a");
    expect(plan([debit],[{...monthly,cbu:"2".repeat(22)}],client,"s")[0].match).toBeNull();
});
it("dos débitos iguales y una sola referencia coincidente conservan el segundo",()=>{
    const second={...m,id:"two",reference:"7654321"};
    const rows=plan([m,second],[tax],client,"s");
    expect(rows[0].match?.id).toBe("a");
    expect(rows[1]).toMatchObject({match:null,blocked:false});
});
it("no vuelve a generar registros bancarios borrados al recibir el archivo oficial",()=>{
    expect(plan([m],[],client)).toEqual([]);
});
