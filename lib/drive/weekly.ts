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
const tables="Organization Client ClientPosActivity ClientIibbProvider ClientIibbRateYear ClientGrossIncomeYear Period Invoice InvoiceVatLine PeriodVatSettings PeriodVatCreditAdjustment PeriodIibbCostAdjustment ImportPendingRow InvoiceIibbCostSplit PeriodIibbPosition TaxRecord InvoiceImportDeletion PeriodLiquidationVersion ChartAccount JournalEntry FiscalYear JournalLine PayrollF931 PayrollUnionSlip ClientJurisdiction ClientActivity ClientActivityRate SupplierPurchaseAccount SupplierOtherTaxesRule ArcaPeriodSetting ClientCounterparty ClientAccountRule FinancialAccount BankStatement BankMovement MovementRule ClientCorporate ClientPartner ClientOfficer ClientMinute ClientCapitalEvent ClientContribution ClientPartnerLoan StudioAuditor FacpceIndex FacpceIndexImport EeccAxiRun FixedAsset FixedAssetInvoice EeccFixedAssetRun EeccInventoryItem EeccInventoryRun EeccInvestmentItem EeccInvestmentRun CmSalesRule ClientCmPoint BillingDraft PaymentReceipt CmWorkpaper InvoicePayment ClientIncomeTaxYear".split(" ");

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
        const result=await tx.$queryRaw<{name:string;rows:string}[]>`SELECT 'Organization' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."Organization" r
 UNION ALL SELECT 'Client' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."Client" r
 UNION ALL SELECT 'ClientPosActivity' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientPosActivity" r
 UNION ALL SELECT 'ClientIibbProvider' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientIibbProvider" r
 UNION ALL SELECT 'ClientIibbRateYear' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientIibbRateYear" r
 UNION ALL SELECT 'ClientGrossIncomeYear' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientGrossIncomeYear" r
 UNION ALL SELECT 'Period' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."Period" r
 UNION ALL SELECT 'Invoice' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."Invoice" r
 UNION ALL SELECT 'InvoiceVatLine' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."InvoiceVatLine" r
 UNION ALL SELECT 'PeriodVatSettings' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PeriodVatSettings" r
 UNION ALL SELECT 'PeriodVatCreditAdjustment' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PeriodVatCreditAdjustment" r
 UNION ALL SELECT 'PeriodIibbCostAdjustment' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PeriodIibbCostAdjustment" r
 UNION ALL SELECT 'ImportPendingRow' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ImportPendingRow" r
 UNION ALL SELECT 'InvoiceIibbCostSplit' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."InvoiceIibbCostSplit" r
 UNION ALL SELECT 'PeriodIibbPosition' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PeriodIibbPosition" r
 UNION ALL SELECT 'TaxRecord' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."TaxRecord" r
 UNION ALL SELECT 'InvoiceImportDeletion' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."InvoiceImportDeletion" r
 UNION ALL SELECT 'PeriodLiquidationVersion' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PeriodLiquidationVersion" r
 UNION ALL SELECT 'ChartAccount' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ChartAccount" r
 UNION ALL SELECT 'JournalEntry' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."JournalEntry" r
 UNION ALL SELECT 'FiscalYear' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FiscalYear" r
 UNION ALL SELECT 'JournalLine' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."JournalLine" r
 UNION ALL SELECT 'PayrollF931' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PayrollF931" r
 UNION ALL SELECT 'PayrollUnionSlip' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PayrollUnionSlip" r
 UNION ALL SELECT 'ClientJurisdiction' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientJurisdiction" r
 UNION ALL SELECT 'ClientActivity' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientActivity" r
 UNION ALL SELECT 'ClientActivityRate' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientActivityRate" r
 UNION ALL SELECT 'SupplierPurchaseAccount' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."SupplierPurchaseAccount" r
 UNION ALL SELECT 'SupplierOtherTaxesRule' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."SupplierOtherTaxesRule" r
 UNION ALL SELECT 'ArcaPeriodSetting' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ArcaPeriodSetting" r
 UNION ALL SELECT 'ClientCounterparty' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientCounterparty" r
 UNION ALL SELECT 'ClientAccountRule' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientAccountRule" r
 UNION ALL SELECT 'FinancialAccount' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FinancialAccount" r
 UNION ALL SELECT 'BankStatement' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."BankStatement" r
 UNION ALL SELECT 'BankMovement' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."BankMovement" r
 UNION ALL SELECT 'MovementRule' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."MovementRule" r
 UNION ALL SELECT 'ClientCorporate' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientCorporate" r
 UNION ALL SELECT 'ClientPartner' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientPartner" r
 UNION ALL SELECT 'ClientOfficer' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientOfficer" r
 UNION ALL SELECT 'ClientMinute' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientMinute" r
 UNION ALL SELECT 'ClientCapitalEvent' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientCapitalEvent" r
 UNION ALL SELECT 'ClientContribution' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientContribution" r
 UNION ALL SELECT 'ClientPartnerLoan' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientPartnerLoan" r
 UNION ALL SELECT 'StudioAuditor' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."StudioAuditor" r
 UNION ALL SELECT 'FacpceIndex' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FacpceIndex" r
 UNION ALL SELECT 'FacpceIndexImport' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FacpceIndexImport" r
 UNION ALL SELECT 'EeccAxiRun' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccAxiRun" r
 UNION ALL SELECT 'FixedAsset' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FixedAsset" r
 UNION ALL SELECT 'FixedAssetInvoice' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."FixedAssetInvoice" r
 UNION ALL SELECT 'EeccFixedAssetRun' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccFixedAssetRun" r
 UNION ALL SELECT 'EeccInventoryItem' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccInventoryItem" r
 UNION ALL SELECT 'EeccInventoryRun' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccInventoryRun" r
 UNION ALL SELECT 'EeccInvestmentItem' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccInvestmentItem" r
 UNION ALL SELECT 'EeccInvestmentRun' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."EeccInvestmentRun" r
 UNION ALL SELECT 'CmSalesRule' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."CmSalesRule" r
 UNION ALL SELECT 'ClientCmPoint' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientCmPoint" r
 UNION ALL SELECT 'BillingDraft' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."BillingDraft" r
 UNION ALL SELECT 'PaymentReceipt' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."PaymentReceipt" r
 UNION ALL SELECT 'CmWorkpaper' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."CmWorkpaper" r
 UNION ALL SELECT 'InvoicePayment' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."InvoicePayment" r
 UNION ALL SELECT 'ClientIncomeTaxYear' AS name,coalesce(json_agg(r)::text,'[]') AS rows FROM public."ClientIncomeTaxYear" r`;
        if(result.length!==tables.length)throw Error("INCOMPLETE");
        return '{"version":1,"createdAt":'+JSON.stringify(new Date())+',"tables":{'+result.map(r=>JSON.stringify(r.name)+":"+r.rows).join(",")+"}}";
    },{isolationLevel:"RepeatableRead",timeout:12000});
    const bytes=pack(raw,key);
    if(bytes.length>MAX_BACKUP_BYTES||unpack(bytes,key)!==raw)throw Error("INTEGRITY");
    const file=await uploadFile(token,conn.rootFolderId,name,"application/octet-stream",bytes);
    if(file.md5Checksum!==createHash("md5").update(bytes).digest("hex"))throw Error("CHECKSUM");
    return "uploaded";
}
