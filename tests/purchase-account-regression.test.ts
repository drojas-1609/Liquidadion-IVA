import { expect, it, vi } from "vitest";
import { suggestSupplierAccounts } from "@/lib/supplier-purchase-account";
import { PATCH } from "@/app/api/periods/[id]/purchase-account/route";

const db=vi.hoisted(()=>({
    invoice:{findFirst:vi.fn(),update:vi.fn()},
    supplierPurchaseAccount:{upsert:vi.fn()},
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
it("distingue combustible entre varias actividades y recuerda solo la cuenta elegida en la empresa",async()=>{
    const choices=suggestSupplierAccounts(["MINIMERCADOS","VENTA DE COMBUSTIBLE"].map((description,i)=>({
        description,code:i?"473000":"471130",order:null,period:null,nomenclator:null,
    })));
    expect(choices[0].account).not.toEqual(choices[1].account);
    const account=choices[1].account;
    expect(account).toBe("Combustibles y lubricantes");
    db.$transaction.mockImplementation(fn=>fn(db));
    const updatedAt=new Date();
    db.invoice.findFirst.mockResolvedValue({counterpartyDocType:80,counterpartyDocNumber:"20123456786",updatedAt});
    const save=(saveRule:boolean)=>PATCH(new Request("https://example.org",{method:"PATCH",body:JSON.stringify({
        invoiceId:"inv",updatedAt,account,saveRule,
    })}),{params:Promise.resolve({id:"period"})});
    await save(false);
    expect(db.supplierPurchaseAccount.upsert).not.toHaveBeenCalled();
    await save(true);
    expect(db.supplierPurchaseAccount.upsert).toHaveBeenCalledWith({
        where:{organizationId_clientId_supplierCuit:{organizationId:"org",clientId:"client",supplierCuit:"20123456786"}},
        create:{organizationId:"org",clientId:"client",supplierCuit:"20123456786",account},update:{account},
    });
});
