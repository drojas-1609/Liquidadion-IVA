import type {Prisma, PrismaClient} from "@prisma/client";
import {recordAudit} from "../auth/audit";
import {ValidationError} from "../auth/errors";
import {D, ZERO, sum} from "../decimal";
import {saveJournalEntry,JournalAccountError} from "../accounting/journal-service";
import {randomUUID} from "node:crypto";
import {cuitsIn} from "./match";
import type {BankScope} from "./service";

type Db=Prisma.TransactionClient;
type Candidate={id:string,key:string,date:string};
export function uniquePairs(invoices:Candidate[],moves:Candidate[]){
    function index(items:Candidate[]){
        const map=new Map<string,Candidate|null>();
        for(const row of items)map.set(row.key,map.has(row.key)?null:row);
        return map;
    }
    const byAmount=index(invoices),bank=index(moves);
    return moves.flatMap(m=>{
        const inv=byAmount.get(m.key);
        return inv && bank.get(m.key) && inv.date<=m.date ? [{invoiceId:inv.id,movementId:m.id}]:[];
    });
}
const iso=(d:Date)=>d.toISOString().slice(0,10);
export async function ledger(db:Db,scope:{organizationId:string;clientId:string},sales:boolean){
    const {organizationId,clientId}=scope;
    const category=sales?"SALES":"PURCHASES";
    const [docs,movements]=await Promise.all([
        db.invoice.findMany({where:{organizationId,period:{clientId,organizationId},category,
            voucherCode:{in:[1,6,11,51,201,206,211,3,8,13,53,203,208,213]},currencyCode:"PES",totalAmount:{not:0}},
            select:{id:true,counterpartyDocNumber:true,counterpartyDocType:true,counterpartyName:true,pointOfSale:true,number:true,numberTo:true,
                voucherDate:true,voucherCode:true,totalAmount:true,credits:{select:{amount:true}},payments:{select:{id:true,amount:true,date:true,source:true,reference:true,
                    credit:{select:{pointOfSale:true,number:true}},movement:{select:{description:true,financialAccount:{select:{label:true}}}},entry:{select:{number:true}}}}},
            orderBy:{voucherDate:"desc"}}),
        db.bankMovement.findMany({where:{organizationId,clientId,receipt:null,status:"CONFIRMED",target:"COUNTERPARTY",
            accountCode:{not:null},amount:sales?{gt:0}:{lt:0},financialAccount:{kind:{in:["BANK","WALLET"]},OR:[{currency:"ARS"},{currency:null}]}},
            select:{invoicePayment:{select:{amount:true}},id:true,statementId:true,financialAccountId:true,amount:true,description:true,date:true,matchSource:true,counterparty:{select:{docNumber:true,docType:true,category:true}},
                financialAccount:{select:{label:true}}},orderBy:{date:"desc"}})
    ]);
    const all=docs.flatMap(i=>{
        if(!i.voucherDate || (i.numberTo!=null&&i.numberTo!==i.number))return [];
        const credit=[3,8,13,53,203,208,213].includes(i.voucherCode??0);
        if(!credit&&i.totalAmount.lte(0))return [];
        const due=i.totalAmount.abs().minus(sum((credit?i.credits:i.payments).map(p=>p.amount)));
        const doc=i.counterpartyDocType+"|"+i.counterpartyDocNumber;
        return [{...i,credit,date:iso(i.voucherDate),doc,due,key:doc+"|"+due.toFixed(2),
            label:[i.counterpartyName,i.counterpartyDocNumber,(credit?"NC ":"FC ")+i.voucherCode,i.pointOfSale+"-"+i.number].join(" · ")}];
    });
    const invoices=all.filter(i=>!i.credit);
    const credits=all.filter(i=>i.credit&&i.due.gt(0)&&i.counterpartyDocNumber&&i.counterpartyDocType!==99&&i.counterpartyDocType!==null);
    const moves=movements.flatMap(m=>{
        const cp=m.counterparty;
        if(!cp||cp.category&&cp.category!==category||!cp.docNumber||cp.docType===99)return [];
        const doc=cp.docType+"|"+cp.docNumber;
        const cuits=cuitsIn(m.description);
        const consistent=cuits.length===1&&cuits[0]===cp.docNumber;
        const applied=sum((m.invoicePayment??[]).map(p=>p.amount));
        const remaining=m.amount.abs().minus(applied);
        if(!remaining.gt(0))return [];
        return [{...m,amount:sales?remaining:remaining.negated(),date:iso(m.date),doc,key:doc+"|"+m.amount.abs().toFixed(2),strong:applied.isZero()&&cp.docType===80&&/^\d{11}$/.test(cp.docNumber)&&(m.matchSource==="MANUAL"||consistent&&(m.matchSource==="CUIT"||m.matchSource==="RULE"))}];
    });
    return {invoices,moves,credits};
}
export async function applyPayment(db:PrismaClient,scope:BankScope,b:Record<string,unknown>,limit?:{statementId?:string;movementId?:string;account?:string;month?:string}){
    const {clientId,organizationId,profileId:createdById}=scope;
    const base={clientId,organizationId,createdById};
    return db.$transaction(async tx=>{
        if(b.mode==="releaseBank"){
            const link=await tx.invoicePayment.findFirst({where:{id:String(b.paymentId),clientId,organizationId,invoiceId:String(b.invoiceId),source:{in:["AUTO","BANK","CREDIT"]}}});
            if(!link)throw new ValidationError("La aplicación bancaria ya no está disponible.");
            await tx.invoicePayment.delete({where:{id:link.id}});
            await recordAudit(tx,{organizationId,actorProfileId:createdById,action:"bank.invoice_payment",targetType:"Client",targetId:clientId,metadata:{count:1,kind:"releaseBank"}});
            return {count:1};
        }
        if(b.mode!=="allocate"&&b.mode!=="matchInvoices"&&b.mode!=="applyBank"&&b.mode!=="cashInvoice")throw new ValidationError("Operación no válida.");
        let count=0;
        for(const sales of typeof b.sales==="boolean"?[b.sales]:[true,false]){
            const {invoices,moves,credits}=await ledger(tx,scope,sales);
            if(b.mode==="allocate"){
                if(typeof b.sales!=="boolean")throw new ValidationError("Elegí el libro.");
                const bank=moves.find(m=>m.id===b.movementId);
                const credit=credits.find(c=>c.id===b.creditId);
                if((!bank&&!credit)||(bank&&credit))throw new ValidationError("Origen no disponible.");
                const available=bank?.amount.abs()??credit!.due;
                const rows=Object.entries(b).filter(([k,v])=>k.startsWith("part_")&&v!=="").map(([key,v])=>{
                    const i=invoices.find(i=>i.id===key.slice(5)&&i.doc===(bank??credit)!.doc);
                    const raw=String(v).replace(",",".");
                    if(!i||!/^\d{1,16}(\.\d{1,2})?$/.test(raw)||!D(raw).gt(0)||D(raw).gt(i.due))throw new ValidationError("Revisá ficha, importe y saldo de las facturas.");
                    const day=(bank??credit)!.date;
                    return {...base,invoiceId:i.id,amount:D(raw),movementId:bank?.id,creditId:credit?.id,source:bank?"BANK":"CREDIT",
                        date:new Date(i.date>day?i.date:day),reference:randomUUID()};
                });
                if(!rows.length||rows.length>500||sum(rows.map(r=>r.amount)).gt(available))throw new ValidationError("Aplicá hasta el saldo disponible en 1 a 500 facturas.");
                count=(await tx.invoicePayment.createMany({data:rows})).count;
                continue;
            }
            if(b.mode==="matchInvoices"){
                const pairs=uniquePairs(invoices.filter(i=>i.due.gt(0)),moves);
                const byId=new Map(moves.map(m=>[m.id,m]));
                const data=pairs.flatMap(pair=>{
                    const m=byId.get(pair.movementId)!;
                    if(limit&&!(limit.statementId&&limit.statementId===m.statementId||limit.movementId===m.id||limit.account&&limit.account===m.financialAccountId&&m.date.startsWith(limit.month??"")))return [];
                    return m.strong?[{...base,...pair,amount:m.amount.abs(),date:new Date(m.date),reference:"BANK:"+m.id,source:"AUTO"}]:[];
                });
                if(data.length)count+=(await tx.invoicePayment.createMany({data})).count;
                continue;
            }
            const inv=invoices.find(i=>i.id===b.invoiceId);
            if(!inv||!inv.due.gt(0)||typeof b.sales!=="boolean")throw new ValidationError("Revisá la factura y su saldo.");
            const invoiceId=inv.id;
            if(b.mode==="applyBank"){
                const m=moves.find(m=>m.id===b.movementId&&m.doc===inv.doc&&m.date>=inv.date&&m.amount.abs().lte(inv.due));
                if(!m)throw new ValidationError("El movimiento no corresponde a la ficha, fecha o saldo.");
                await tx.invoicePayment.create({data:{...base,invoiceId,movementId:m.id,amount:m.amount.abs(),date:new Date(m.date),source:"BANK",reference:"BANK:"+m.id}});
            }else{
                const date=String(b.date),raw=String(b.amount).replace(",","."),ref=String(b.reference??"").trim().toUpperCase();
                if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||iso(new Date(date))!==date||date<inv.date||date>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Argentina/Buenos_Aires"}).format(new Date()))throw new ValidationError("Revisá la fecha de caja.");
                if(!/^\d{1,16}(\.\d{1,2})?$/.test(raw)||!D(raw).gt(0)||D(raw).gt(inv.due)||!ref||ref.length>48)throw new ValidationError("Revisá el importe y el número de recibo.");
                const reference=(sales?"COBRO:":"PAGO:")+ref;
                if(await tx.invoicePayment.findUnique({where:{clientId_reference:{clientId,reference}}}))throw new ValidationError("El recibo ya fue registrado.");
                const [year,month]=date.split("-").map(Number);
                if(await tx.period.findFirst({where:{clientId,organizationId,year,month,status:"CLOSED"}}))throw new ValidationError("El período del movimiento está cerrado.");
                const cp=inv.counterpartyDocNumber&&inv.counterpartyDocType!==null?await tx.clientCounterparty.findFirst({where:{clientId,organizationId,docType:inv.counterpartyDocType,docNumber:inv.counterpartyDocNumber}}):null;
                const code=cp?.category===(sales?"SALES":"PURCHASES")?cp.contraAccountCode:null;
                const acc=code?await tx.chartAccount.findFirst({where:{clientId,organizationId,code}}):null;
                if(code&&!acc)throw new ValidationError("Revisá la contrapartida de la ficha.");
                const amount=D(raw),memo=reference;
                const entry=await saveJournalEntry(tx,scope,{kind:"CASH_INVOICE",date,description:(reference+" · "+inv.label).slice(0,200),lines:[
                    {role:"CASH",debit:sales?amount:ZERO,credit:sales?ZERO:amount,memo},
                    {...(acc?{accountId:acc.id}:{role:sales?"CUSTOMERS" as const:"SUPPLIERS" as const}),counterpartyId:cp?.id,debit:sales?ZERO:amount,credit:sales?amount:ZERO,memo}
                ]},{periodId:null,sourceKey:"CAJA:"+reference}).catch(e=>{if(e instanceof JournalAccountError)throw new ValidationError(e.message);throw e;});
                await tx.invoicePayment.create({data:{...base,invoiceId,entryId:entry.id,date:new Date(date),amount,source:"CASH",reference}});
            }
            count++;
        }
        if(count)await recordAudit(tx,{organizationId,actorProfileId:createdById,action:"bank.invoice_payment",targetType:"Client",targetId:clientId,metadata:{count,kind:String(b.mode)}});
        return {count};
    },{isolationLevel:"Serializable",timeout:15000});
}

export async function reconcile(db:PrismaClient,scope:BankScope,limit:NonNullable<Parameters<typeof applyPayment>[3]>){
    try{return (await applyPayment(db,scope,{mode:"matchInvoices"},limit)).count;}
    catch{return null;}
}
