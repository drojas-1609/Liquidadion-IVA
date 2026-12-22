import {beforeEach,afterEach,expect,it,vi} from "vitest";
import {POST} from "../app/api/internal/dero/route";
const db=vi.hoisted(()=>({
 client:{findFirst:vi.fn()},membership:{findFirst:vi.fn()},period:{findFirst:vi.fn(),create:vi.fn()},
 deroReview:{findFirst:vi.fn(),upsert:vi.fn(),updateMany:vi.fn()},invoice:{findFirst:vi.fn(),create:vi.fn()},
 invoiceImportDeletion:{findFirst:vi.fn()},$queryRaw:vi.fn(),$transaction:vi.fn()
}));
vi.mock("@/lib/prisma",()=>({default:db}));
vi.mock("@/lib/dero-auth",()=>({deroBody:(r:Request)=>r.text()}));
vi.mock("@/lib/auth/authz",()=>({withApiAuthz:(f:unknown)=>f}));
vi.mock("@/lib/auth/audit",()=>({recordAudit:vi.fn()}));
vi.mock("@/lib/period-lock",()=>({lockPeriodForWrite:vi.fn()}));
const nov={id:"nov",year:2026,month:11,status:"OPEN"};
const dec={...nov,id:"dec",month:12};
const send=(fecha:string,tipo=1)=>POST(new Request("https://example.org",{method:"POST",body:JSON.stringify({
 emisor:"20123456786",fecha,tipo,pto_vta:5,numero:7,rate:"21",neto:"100.00",iva:"21.00",total:"121.00",
 cae:"12345678901234",doc_tipo:80,doc_nro:"30999999995",condicion_iva:tipo<6?1:5,nombre:"Prueba"
})}));
beforeEach(()=>{
 vi.resetAllMocks();
 for(const name of ["CLIENT_ID","OWNER_ID","ORG_ID"]) vi.stubEnv("DERO_"+name,name);
 vi.stubEnv("DERO_ISSUER_CUIT","20123456786");
 db.client.findFirst.mockResolvedValue({condition:"Responsable Inscripto",cuit:"20123456786"});
 db.membership.findFirst.mockResolvedValue({});db.$queryRaw.mockResolvedValue([{}]);
 db.$transaction.mockImplementation(fn=>fn(db));db.invoice.create.mockResolvedValue({id:"invoice"});
 db.deroReview.updateMany.mockResolvedValue({count:1});
});
afterEach(()=>vi.unstubAllEnvs());
it("03/12 genera diciembre y registra una venta",async()=>{
 db.period.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(nov).mockResolvedValueOnce(nov).mockResolvedValueOnce(dec);
 db.period.create.mockResolvedValue(dec);
 await send("2026-12-03");
 expect(db.period.create.mock.calls[0][0].data).toMatchObject({month:12,year:2026});
 expect(db.invoice.create.mock.calls[0][0].data.periodId).toBe("dec");
});
it("20/09 solo crea un pendiente",async()=>{
 db.period.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(nov);
 await expect(send("2026-09-20")).rejects.toThrow("Pendiente");
 expect(db.deroReview.upsert).toHaveBeenCalledOnce();
 expect(db.invoice.create).not.toHaveBeenCalled();expect(db.period.create).not.toHaveBeenCalled();
});
it("respeta fecha original tras confirmar noviembre",async()=>{
 db.deroReview.findFirst.mockResolvedValue({targetId:"nov",approvedBy:"owner",id:"review",approvedAt:new Date()});
 db.period.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(nov).mockResolvedValueOnce(nov).mockResolvedValueOnce(null);
 await send("2026-09-20");
 expect(db.invoice.create.mock.calls[0][0].data).toMatchObject({periodId:"nov",voucherDate:new Date("2026-09-20")});
});
it("si octubre está cerrado no escribe",async()=>{
 db.period.findFirst.mockResolvedValue({status:"CLOSED"});
 await expect(send("2026-10-20")).rejects.toThrow("cerrado");
 expect(db.$transaction).not.toHaveBeenCalled();expect(db.deroReview.upsert).not.toHaveBeenCalled();
});

it.each(["SIGNED_BODY","CONFIG","ISSUER_FORMAT","ISSUER_MISMATCH","CLIENT_SCOPE","CLIENT_ISSUER","OWNER"])(
 "403 %s conserva respuesta uniforme, sin escrituras ni datos privados",async reason=>{
    const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
    try{
        if(reason==="CONFIG")vi.stubEnv("DERO_CLIENT_ID","");
        if(reason==="ISSUER_MISMATCH")vi.stubEnv("DERO_ISSUER_CUIT","20123456787");
        if(reason==="CLIENT_SCOPE")db.client.findFirst.mockResolvedValue(null);
        if(reason==="CLIENT_ISSUER")db.client.findFirst.mockResolvedValue({cuit:"20123456787"});
        if(reason==="OWNER")db.membership.findFirst.mockResolvedValue(null);
        const response=reason==="SIGNED_BODY"||reason==="ISSUER_FORMAT"
            ?await POST(new Request("https://example.org",{method:"POST",body:reason==="SIGNED_BODY"?"":"{}"}))
            :await send("2026-12-03");
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({result:"denied"});
        expect(log.mock.calls).toEqual([["[dero] denied",reason]]);
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.deroReview.upsert).not.toHaveBeenCalled();
    }finally{log.mockRestore()}
 });

it.each([1,3,6,8])("tipo %i respeta Invoice_voucher_variant_manual_check al importar",async tipo=>{
 db.period.findFirst.mockResolvedValue(nov);
 const response=await send("2026-11-10",tipo);
 expect(response.status).toBe(201);
 expect(db.invoice.create.mock.calls[0][0].data).toMatchObject({source:"IMPORT",voucherVariant:null,voucherCode:tipo});
});
