import {createCipheriv,createDecipheriv,createHash,hkdfSync,randomBytes} from "node:crypto";
import {gzipSync,gunzipSync} from "node:zlib";
import type {PrismaClient} from "@prisma/client";
import {driveTokenKey,openToken,MAX_BACKUP_BYTES} from "./backup-service";
import {driveOAuthConfig,findFile,refreshAccessToken,uploadFile} from "./google";

// Ventana del domingo de 03 a 06 en Argentina. El cron reintenta cada media hora.
export function weeklySlot(now:Date){
    const local=new Date(now.getTime()-3*3600000);
    return local.getUTCDay()===0&&local.getUTCHours()>=3&&local.getUTCHours()<6
        ?local.toISOString().slice(0,10):null;
}

function derive(key:Buffer,salt:Buffer){
    return Buffer.from(hkdfSync("sha256",key,salt,"dero/weekly/v1",32));
}
export function pack(raw:string,key:Buffer){
    const salt=randomBytes(16),iv=randomBytes(12);
    const cipher=createCipheriv("aes-256-gcm",derive(key,salt),iv);
    const data=Buffer.concat([cipher.update(gzipSync(raw)),cipher.final()]);
    return Buffer.concat([Buffer.from("DRV1"),salt,iv,cipher.getAuthTag(),data]);
}
export function unpack(data:Buffer,key:Buffer){
    if(data.subarray(0,4).toString()!=="DRV1")throw Error("VERSION");
    const cipher=createDecipheriv("aes-256-gcm",derive(key,data.subarray(4,20)),data.subarray(20,32));
    cipher.setAuthTag(data.subarray(32,48));
    return gunzipSync(Buffer.concat([cipher.update(data.subarray(48)),cipher.final()])).toString();
}

// Datos de negocio de esta instalación de un solo estudio. Nunca copiar otra organización.
const tables="Organization Client ClientPosActivity ClientIibbProvider ClientIibbRateYear ClientGrossIncomeYear Period Invoice InvoiceVatLine PeriodVatSettings PeriodVatCreditAdjustment PeriodIibbCostAdjustment ImportPendingRow InvoiceIibbCostSplit PeriodIibbPosition TaxRecord InvoiceImportDeletion PeriodLiquidationVersion ChartAccount JournalEntry FiscalYear JournalLine PayrollF931 PayrollUnionSlip ClientJurisdiction ClientActivity ClientActivityRate SupplierPurchaseAccount SupplierOtherTaxesRule ArcaPeriodSetting ClientCounterparty ClientAccountRule FinancialAccount BankStatement BankMovement MovementRule ClientCorporate ClientPartner ClientOfficer ClientMinute ClientCapitalEvent ClientContribution ClientPartnerLoan StudioAuditor FacpceIndex FacpceIndexImport EeccAxiRun FixedAsset EeccFixedAssetRun EeccInventoryItem EeccInventoryRun EeccInvestmentItem EeccInvestmentRun CmSalesRule ClientCmPoint BillingDraft PaymentReceipt CmWorkpaper InvoicePayment".split(" ");

export async function weeklyBackup(db:PrismaClient,slot:string){
    const key=driveTokenKey(),cfg=driveOAuthConfig();
    if(!cfg||!key)throw Error("CONFIG");
    const conn=await db.driveConnection.findFirstOrThrow();
    const org=conn.organizationId;
    const token=await refreshAccessToken(cfg,openToken(conn.refreshTokenSealed,org,key));
    const name="Dero-contabilidad-"+slot+".drv1";
    if(await findFile(token,conn.rootFolderId,name))return "existing";
    const raw=await db.$transaction(async tx=>{
        const orgs=await tx.organization.findMany({select:{id:true},take:2});
        if(orgs.length!==1||orgs[0].id!==org)throw Error("SCOPE");
        const current=await tx.driveConnection.findUniqueOrThrow({where:{organizationId:org}});
        if(current.id!==conn.id||current.updatedAt.getTime()!==conn.updatedAt.getTime())throw Error("CONNECTION");
        // Identificadores fijos, sin entradas del usuario. Se preservan decimales como texto JSON crudo.
        const sql=tables.map(t=>`SELECT '${t}' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."${t}" r`).join(" UNION ALL ");
        const result=await tx.$queryRawUnsafe<{name:string;rows:string}[]>(sql);
        if(result.length!==tables.length)throw Error("INCOMPLETE");
        return '{"version":1,"createdAt":'+JSON.stringify(new Date())+',"tables":{'+result.map(r=>JSON.stringify(r.name)+":"+r.rows).join(",")+"}}";
    },{isolationLevel:"RepeatableRead",timeout:12000});
    const bytes=pack(raw,key);
    if(bytes.length>MAX_BACKUP_BYTES||unpack(bytes,key)!==raw)throw Error("INTEGRITY");
    const file=await uploadFile(token,conn.rootFolderId,name,"application/octet-stream",bytes);
    if(file.md5Checksum!==createHash("md5").update(bytes).digest("hex"))throw Error("CHECKSUM");
    return "uploaded";
}
