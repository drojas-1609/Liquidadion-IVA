import {it,expect,vi} from "vitest";
import {POST} from "@/app/api/periods/[id]/journal/route";
const mocks=vi.hoisted(()=>({save:vi.fn(async()=>({number:1,replaced:false})),audit:vi.fn(),amount:100}));
vi.mock("@/lib/auth/authz",()=>({
    withApiAuthz:(fn:unknown)=>fn,parseJsonBody:(req:Request)=>req.json(),
    requireAuthenticatedProfile:()=>({profileId:"u"}),resolveActiveOrganization:()=>({organizationId:"o"}),
    requireOrganizationRole:vi.fn(),requirePeriodAccess:()=>({organizationId:"o",period:{clientId:"c"}})
}));
vi.mock("@/lib/auth/audit",()=>({recordAudit:mocks.audit}));
vi.mock("@/lib/prisma",()=>({default:{$transaction:(fn:(tx:unknown)=>unknown)=>fn({journalEntry:{findFirst:()=>null}})}}));
vi.mock("@/lib/accounting/journal-books-service",()=>({buildBookEntry:(_tx:unknown,_s:unknown,_p:string,_k:string,opts:{save:boolean})=>{
    expect(opts.save).toBe(false);
    return {entry:{},saved:null,warnings:[],stats:{}};
}}));
vi.mock("@/lib/accounting/journal-service",()=>({
    resolveLines:()=>[{accountId:"a",debit:mocks.amount,credit:0},{accountId:"b",credit:mocks.amount,debit:0}],
    saveJournalEntry:mocks.save,JournalAccountError:class extends Error{}
}));
const post=(data:object)=>POST(new Request("https://example.test",{method:"POST",body:JSON.stringify({kind:"SALES_BOOK",...data})}),{params:Promise.resolve({id:"p"})});
it("sólo registra el asiento confirmado y vigente",async()=>{
    const {digest,lines}=await (await post({preview:true})).json();
    expect(lines[0].debit).toBe(100);
    await expect(post({})).rejects.toThrow(/confirmá/);
    mocks.amount=200;
    await expect(post({confirm:digest})).rejects.toThrow(/confirmá/);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
    const updated=await (await post({preview:true})).json();
    await post({confirm:updated.digest});
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.audit).toHaveBeenCalledOnce();
});
