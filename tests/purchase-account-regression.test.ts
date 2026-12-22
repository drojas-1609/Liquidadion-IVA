import { beforeEach, expect, it, vi } from "vitest";
import { addRefresh, completeFromArca, hasMoreBatches } from "@/app/(app)/client/[id]/contrapartes/arca-sync-panel";
import { completeAllFromArca } from "@/app/(app)/clients/_components/complete-all-arca";
import { PATCH } from "@/app/api/periods/[id]/purchase-account/route";

const db=vi.hoisted(()=>({
    invoice:{findFirst:vi.fn(),update:vi.fn()},
    supplierPurchaseAccount:{upsert:vi.fn()},
    chartAccount:{findFirst:vi.fn()},
    $transaction:vi.fn(),
}));
vi.mock("@/lib/prisma",()=>({default:db}));
vi.mock("@/lib/auth/authz",()=>({
    withApiAuthz:(handler:unknown)=>handler,
    parseJsonBody:(request:Request)=>request.json(),
    requireAuthenticatedProfile:async()=>({profileId:"user"}),
    resolveActiveOrganization:async()=>({organizationId:"org"}),
    requirePeriodAccess:async()=>({period:{organizationId:"org",clientId:"client"}}),
}));
vi.mock("@/lib/auth/audit",()=>({recordAudit:vi.fn()}));
vi.mock("@/lib/period-lock",()=>({lockPeriodForWrite:vi.fn()}));
const updatedAt=new Date();
const save=(accountCode:unknown,saveRule:boolean)=>PATCH(new Request("https://example.org",{method:"PATCH",body:JSON.stringify({
    invoiceId:"inv",updatedAt,accountCode,saveRule,
})}),{params:Promise.resolve({id:"period"})});
beforeEach(()=>{
    vi.clearAllMocks();
    db.$transaction.mockImplementation(fn=>fn(db));
    db.invoice.findFirst.mockResolvedValue({counterpartyDocType:80,counterpartyDocNumber:"20123456786",updatedAt});
    db.chartAccount.findFirst.mockImplementation(async({where}:{where:{code:string}})=>where.code==="5.01.01.05"?{code:"5.01.01.05",name:"Combustibles y lubricantes"}:null);
});
it("guarda la cuenta del plan en la compra y, si se pide, en la ficha del proveedor",async()=>{
    const account="5.01.01.05 Combustibles y lubricantes";
    await save("5.01.01.05",false);
    expect(db.invoice.update).toHaveBeenCalledWith({where:{id:"inv"},data:{purchaseAccount:account,updatedById:"user"}});
    expect(db.supplierPurchaseAccount.upsert).not.toHaveBeenCalled();
    await save("5.01.01.05",true);
    expect(db.supplierPurchaseAccount.upsert).toHaveBeenCalledWith({
        where:{organizationId_clientId_supplierCuit:{organizationId:"org",clientId:"client",supplierCuit:"20123456786"}},
        create:{organizationId:"org",clientId:"client",supplierCuit:"20123456786",account},update:{account},
    });
});
it("automática borra la cuenta propia; texto libre o cuenta ajena al plan se rechazan",async()=>{
    await save(null,false);
    expect(db.invoice.update).toHaveBeenCalledWith({where:{id:"inv"},data:{purchaseAccount:null,updatedById:"user"}});
    db.invoice.update.mockClear();
    for(const [code,rule] of [["Seguros",false],[undefined,false],[null,true]] as const)await expect(save(code,rule)).rejects.toThrow();
    expect(db.invoice.update).not.toHaveBeenCalled();
});
it("las tandas de ARCA siguen mientras avancen y nada las frene",()=>{
    const r=(found:number,pending:number,stopped:"BUDGET"|"RATE_LIMITED"|null=null)=>({checked:10,found,notFound:0,errors:10-found,changed:0,stopped,pending});
    expect(hasMoreBatches(r(10,20))).toBe(true);
    expect(hasMoreBatches(r(3,20,"BUDGET"))).toBe(true);
    expect(hasMoreBatches(r(10,20,"RATE_LIMITED"))).toBe(false);
    expect(hasMoreBatches(r(10,0))).toBe(false);
    const total=addRefresh(r(10,1),r(0,1));
    expect(total).toMatchObject({checked:20,found:10,errors:10,pending:1});
    expect(hasMoreBatches(total)).toBe(false);
});
const batch=(checked:number,pending:number,stopped:"BUDGET"|"RATE_LIMITED"|"UNAVAILABLE"|null=null)=>({checked,found:checked,notFound:0,errors:0,changed:0,stopped,pending});
it("un clic: espera el cupo por minuto y corta si después de esperar sigue sin cupo",async()=>{
    const replies=[batch(10,30),batch(5,25,"RATE_LIMITED"),batch(10,15),batch(0,15,"RATE_LIMITED"),batch(0,15,"RATE_LIMITED")];
    const fetchMock=vi.fn(async()=>Response.json({arca:replies.shift()}));
    vi.stubGlobal("fetch",fetchMock);
    const wait=vi.fn(async()=>{});
    const r=await completeFromArca("c1",()=>{},wait);
    vi.unstubAllGlobals();
    expect(r).toMatchObject({error:null,arca:{checked:25,pending:15,stopped:"RATE_LIMITED"}});
    expect(wait).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(5);
});
it("todos los clientes: un error no frena al resto; sin cupo corta y dice cuáles faltaron",async()=>{
    const clients=["A","B","C","D"].map((n)=>({id:n,name:n}));
    const results:Record<string,{arca:ReturnType<typeof batch>|null;error:string|null}>={A:{arca:batch(4,1),error:null},B:{arca:null,error:"x"},C:{arca:batch(3,2,"RATE_LIMITED"),error:null}};
    const complete=vi.fn(async(id:string)=>results[id]);
    const text=await completeAllFromArca(clients,()=>{},complete);
    expect(complete.mock.calls.map((c)=>c[0])).toEqual(["A","B","C"]);
    expect(text).toContain("7 consultadas");
    expect(text).toContain("Quedan 3 pendientes");
    expect(text).toContain("No se pudo completar: B.");
    expect(text).toContain("Faltó recorrer: D.");
});
