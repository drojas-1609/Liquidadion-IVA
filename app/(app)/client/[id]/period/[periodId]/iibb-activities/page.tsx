import { closedBalances } from "@/lib/closed-balances";
import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { recordAudit } from "@/lib/auth/audit";
import { calculateCM, type Workpaper } from "@/lib/iibb/cm-workpaper";
import { History } from "./history";
import {learnConcepts} from "@/lib/dero-learning";
import { CmSettlement } from "./cm-settlement";
import type { Group } from "@/lib/iibb/cm-settlement";
import { profileActivities, fiscalFields } from "@/lib/iibb/fiscal-activities";
import { CmDraft } from "./cm-draft";
import { rulesAt } from "@/lib/iibb/cm-point";
import { Prisma } from "@prisma/client";
import { CmEditor } from "./cm-editor";
import { resolveCm, emptyRule, regime } from "@/lib/iibb/cm-rule";
import { jurisdictionLabel } from "@/lib/iibb/jurisdictions";
import { docKey } from "@/lib/cm-sales-jurisdiction";
import { voucherSign } from "@/lib/invoice-model";
import { isExportVoucher } from "@/lib/arca/catalogs";
import { ITEM_IIBB_SELECT, iibbItemSlices } from "@/lib/invoice-items";
import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requirePeriodAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { isPeriodClosed } from "@/lib/period-status";
import { formatMoney } from "@/lib/format";
import { localIibbJurisdiction } from "@/lib/liquidation-totals";
import { resolveActivity, type IibbActivityConfig } from "@/lib/iibb/activity-base";
import { ActivityAssignmentTable } from "./assignment-table";
import { HeaderFilter } from "@/app/(app)/_components/header-filter";
import { columnOptions, filterParam, filterRows, isFiltered, parseTableState, tableParams, type FilterColumn } from "@/lib/table-filter";
import { CostAdjustments } from "./cost-adjustments";
import { CostSplits, type SplitInvoiceView } from "./cost-splits";
import { iibbProviderCosts } from "@/lib/liquidation-totals";

export const dynamic = "force-dynamic";

const PAGE = 200;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const SOURCE = { MANUAL: "corrección manual", POS: "punto de venta", PRINCIPAL: "actividad principal", NONE: "sin actividad" } as const;

// Asignación de las ventas del período a actividades de IIBB, con corrección
// manual por comprobante (la de punto de venta y la principal son automáticas).
export default async function IibbActivitiesPeriodPage({ params, searchParams }: {
    params: Promise<{ id: string; periodId: string }>;
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { id, periodId } = await params;
    const sp = await searchParams;
    const pageNum = Math.max(1, Number.parseInt(one(sp?.page) ?? "1", 10) || 1);
    const state = parseTableState(sp, ["fecha", "comprobante", "cliente", "base", "actividad", "jurisdiccion", "regimen", "articulo"].map((key) => ({ key })));
    const filtered = isFiltered(state);
    const pvRaw = one(sp?.pv);
    const pv = pvRaw && /^\d{1,5}$/.test(pvRaw) ? Number(pvRaw) : null;

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, period } = await requirePeriodAccess(profileId, periodId, ROLES_READ, { expectClientId: id });
        const client = await prisma.client.findFirst({
            where: { id, organizationId },
            select: {
                cuit: true, name: true, iibbRegistration: true, iibbPrincipalActivityCode: true,
                jurisdictions: { select: { jurisdictionCode: true, isHeadquarters: true } },
                activities: { select: { ...fiscalFields, description: true, rates: { select: { jurisdictionCode:true, treatment:true, rate:true } } }, orderBy: { code: "asc" } },
                posActivities: { select: { pointOfSale: true, activityCode: true } },
            },
        });
        if (!client) throw new NotFoundError();
        client.activities = profileActivities(client);
        const pm = await prisma.period.findFirst({ where: { id: periodId, organizationId }, select: { month: true, year: true, closedAt: true, cmDraft:true } });
        if (!pm) throw new NotFoundError();
        const where = { organizationId, periodId, category: "SALES", ...(pv != null ? { pointOfSale: pv } : {}) };
        const [total, byPos, invoices] = await Promise.all([
            prisma.invoice.count({ where }),
            prisma.invoice.groupBy({ by: ["pointOfSale", "iibbActivityCode"], where: { organizationId, periodId, category: "SALES" }, _count: { _all: true } }),
            prisma.invoice.findMany({
                where,
                select: { id: true, workNote:true, totalVatAmount:true, vatAmount:true, counterpartyDocType: true, counterpartyDocNumber: true, entityCuit: true, voucherDate: true, date: true, type: true, voucherCode: true, pointOfSale: true, number: true, counterpartyName: true, entityName: true, grossIncomeTaxBaseAmount: true, netAmount: true, iibbActivityCode: true, items: { select: { iibbActivityCode: true }, orderBy: { position: "asc" } } },
                orderBy: [{ pointOfSale: "asc" }, { number: "asc" }, { id: "asc" }],
                // Con filtros de columna se necesitan todas para filtrar antes de paginar.
                ...(filtered ? {} : { skip: (pageNum - 1) * PAGE, take: PAGE }),
            }),
        ]);
        const [{ byProvider, invoices: costInvoices, pendingCount }, adjustments] = await Promise.all([
            iibbProviderCosts(prisma, { organizationId, periodId, clientId: id }),
            prisma.periodIibbCostAdjustment.findMany({ where: { organizationId, periodId }, select: { activityCode: true, amount: true, note: true }, orderBy: { activityCode: "asc" } }),
        ]);
        const splitRows = await prisma.invoiceIibbCostSplit.findMany({ where: { organizationId, invoiceId: { in: costInvoices.filter((i) => i.manual).map((i) => i.id) } }, select: { invoiceId: true, activityCode: true, amount: true } });
        const cm = client.iibbRegistration === "CONVENIO_MULTILATERAL" && sp?.vista === "cm";
        const points = cm ? rulesAt(await prisma.clientCmPoint.findMany({
            where: { clientId: id, organizationId, ...(pm.closedAt ? { createdAt: { lt: pm.closedAt } } : {}) },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }), pm.year * 100 + pm.month) : new Map<number, import("@/lib/iibb/cm-point").Point>();
        const annual = cm ? await prisma.clientIibbRateYear.findMany({
            where: { organizationId, clientId:id, fiscalYear:pm.year },
            select: { activityCode:true, jurisdictionCode:true, treatment:true, rate:true },
        }) : [];
        const rates: Record<string,string> = {};
        for (const activity of client.activities) for (const {jurisdictionCode} of client.jurisdictions) {
            const selected = annual.find(r=>r.activityCode===activity.code && r.jurisdictionCode===jurisdictionCode)
                ?? activity.rates.find(r=>r.jurisdictionCode===jurisdictionCode);
            if (selected?.treatment==="EXEMPT") rates[activity.code+"-"+jurisdictionCode]="EXEMPT";
            else if (selected?.rate != null) rates[activity.code+"-"+jurisdictionCode]=selected.rate.toString();
        }
        const rules = cm ? await prisma.cmSalesRule.findMany({ where: { organizationId, periodId } }) : [];
        const records = cm ? await prisma.clientCounterparty.findMany({
            where: { organizationId, clientId: id }, select: { docType: true, docNumber: true, province: true },
        }) : [];
        const sales = cm ? await prisma.invoice.findMany({
            where: { organizationId, periodId, category: "SALES" },
            select: { id: true, totalVatAmount:true, vatAmount:true, iibbActivityCode: true, pointOfSale: true, counterpartyDocType: true, counterpartyDocNumber: true,
                entityCuit: true, voucherCode: true, grossIncomeTaxBaseAmount: true, netAmount: true, items: { select: ITEM_IIBB_SELECT } },
        }) : [];
        const deductions = cm ? await prisma.taxRecord.findMany({
            where: { organizationId, periodId, OR: [{ type: { contains: "IIBB" } }, { type: { in: ["SIRCREB","SIRTAC"] } }] },
            select: { jurisdictionCode:true, type:true, amount:true },
        }) : [];
        const credits = deductions.map(t=>({ code:t.jurisdictionCode ?? "", kind:t.type, amount:t.amount.times(100).toFixed(0) }));
        const history = !cm && invoices.some(i=>i.workNote?.includes("Revisar actividad")) ? await prisma.invoice.findMany({
            where:{organizationId,period:{clientId:id,organizationId},category:"SALES",iibbActivityCode:{not:null},
                workNote:{startsWith:"Dero Gestión · CAE ",contains:" · Revisar actividad · "}},
            select:{workNote:true,iibbActivityCode:true},distinct:["workNote","iibbActivityCode"]
        }) : [];
        return { history, prior:cm?await closedBalances(prisma,{organizationId,clientId:id,month:pm.month,year:pm.year}):{}, saved:pm.cmDraft?.data as Workpaper|null, rates, credits, points, sales, cm, rules, records, client, total, byPos, invoices, byProvider, adjustments, costInvoices, pendingCount, splitRows, canEdit: ROLES_UPDATE.includes(role) && !isPeriodClosed(period.status), label: `${String(pm.month).padStart(2, "0")}/${pm.year}` };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, total, byPos, invoices, byProvider, adjustments, costInvoices, pendingCount, splitRows, canEdit, label } = guard.data;
    const { points, cm, rules, records, sales } = guard.data;
    const ruleMap = new Map(rules.map(r => [r.target, { jurisdiction: r.jurisdiction, article: r.article }]));
    const provinces = new Map(records.map(r => [docKey(r.docType, r.docNumber), r.province]));
    const seat = client.jurisdictions.find(j => j.isHeadquarters)?.jurisdictionCode ??
        (client.jurisdictions.length === 1 ? client.jurisdictions[0].jurisdictionCode : null);
    function editor(target: string) {
        const rule = ruleMap.get(target) ?? emptyRule;
        return canEdit && <CmEditor key={target} periodId={periodId} target={target} rule={rule} />;
    }
    const actLabel = (c: string) => (c === "" ? "no resta" : c);
    const splitViews: SplitInvoiceView[] = costInvoices.map((i) => ({
        id: i.id,
        providerName: i.providerName,
        label: i.label,
        date: i.date,
        net: formatMoney(i.net.toFixed(2)),
        netAbs: i.net.abs().toFixed(2).replace(".", ","),
        allocation: i.byActivity.length === 0 ? "—" : i.byActivity.map((b) => `${actLabel(b.activityCode)}: $ ${formatMoney(b.amount.toFixed(2))}`).join(" · "),
        pending: i.pending,
        manual: i.manual,
        manualMode: i.mode === "MANUAL",
        splits: splitRows.filter((r) => r.invoiceId === i.id).map((r) => ({ activityCode: r.activityCode, amount: r.amount.toFixed(2).replace(".", ",") })),
    }));
    const jur = localIibbJurisdiction(client);
    const cfg: IibbActivityConfig = {
        jurisdictionCode: jur ?? "",
        strictFiscalCodes: true,
        principalCode: client.iibbPrincipalActivityCode,
        posMap: Object.fromEntries(client.posActivities.map((p) => [p.pointOfSale, p.activityCode])),
        activities: client.activities.map((a) => ({ code: a.code, description: a.description, rate: null, exempt: false })),
    };
    const base = `/client/${id}/period/${periodId}/iibb-activities`;

    // Resumen por punto de venta: actividad resuelta y cantidad de comprobantes.
    const summary = new Map<number, Map<string, number>>();
    for (const g of byPos) {
        const r = resolveActivity({ pointOfSale: g.pointOfSale, manualCode: g.iibbActivityCode }, cfg);
        const k = `${r.code ?? "—"} (${SOURCE[r.source]})`;
        const m = summary.get(g.pointOfSale) ?? new Map<string, number>();
        m.set(k, (m.get(k) ?? 0) + g._count._all);
        summary.set(g.pointOfSale, m);
    }
    function classify(inv: Omit<(typeof sales)[number], "items">) {
        const legacy = inv.voucherCode == null;
        const doc = legacy ? inv.entityCuit?.replace(/\D/g, "") : inv.counterpartyDocNumber?.trim();
        const type = legacy ? 80 : inv.counterpartyDocType;
        const province = doc && !/^0+$/.test(doc) && type != null ? provinces.get(docKey(type, doc)) : null;
        const resolved = resolveCm(ruleMap.get("inv:" + inv.id) ?? emptyRule, ruleMap.get("pv:" + inv.pointOfSale) ?? emptyRule, province ?? null, seat, points.get(inv.pointOfSale)?.jurisdiction,points.get(inv.pointOfSale)?.article);
        return {
            resolved,
            signed: inv.voucherCode != null && inv.grossIncomeTaxBaseAmount != null
                ? inv.grossIncomeTaxBaseAmount.times(voucherSign(inv.voucherCode)) : inv.netAmount,
        };
    }
    const totals = new Map<string, { count: number; amount: Prisma.Decimal }>();
    const eligible = new Map<string, Prisma.Decimal>();
    const vatByGroup = new Map<string,bigint>();
    const consolidated = new Map<string,Group>();
    let missingService = 0;
    let pending = 0;
    let excluded = 0;
    for (const sale of guard.data.sales) {
        const { resolved, signed } = classify(sale);
        // Con renglones clasificados, cada uno va a su actividad; la jurisdicción es la del comprobante.
        const slices = sale.items.length && sale.voucherCode != null ? iibbItemSlices({ ...sale, voucherCode: sale.voucherCode }) : [{
            pointOfSale: sale.pointOfSale, manualCode: sale.iibbActivityCode, base: signed,
            vat: sale.voucherCode != null && sale.totalVatAmount != null ? sale.totalVatAmount.times(voucherSign(sale.voucherCode)) : sale.vatAmount,
        }];
        const parts = slices.map(s => ({ base: s.base, vat: s.vat, activity: resolveActivity(s, cfg).code }));
        if(resolved.article===10 && !resolved.jurisdiction){
            missingService++;
            pending++;
        } else if (parts.every(p => p.activity) && resolved.article) for (const { activity: code, base, vat } of parts) {
            const activity = code as string;
            const place = resolved.article === 10 ? resolved.jurisdiction ?? "" : "";
            const groupKey = JSON.stringify([activity,resolved.article,place]);
            const cents = BigInt(base.times(100).toFixed(0)) + BigInt(consolidated.get(groupKey)?.amount ?? "0");
            vatByGroup.set(groupKey,(vatByGroup.get(groupKey)??BigInt(0))+BigInt(vat.times(100).toFixed(0)));
            consolidated.set(groupKey,{activity, article:resolved.article, place, amount:cents.toString()});
        } else pending++;
        if (parts.every(p => p.activity) && resolved.article === 2) for (const { activity, base } of parts) eligible.set(activity as string, (eligible.get(activity as string) ?? new Prisma.Decimal(0)).plus(base));
        else excluded++;
        const key = resolved.jurisdiction ? jurisdictionLabel(resolved.jurisdiction) : "Sin jurisdicción";
        const group = totals.get(key) ?? { count: 0, amount: new Prisma.Decimal(0) };
        totals.set(key, { count: group.count + 1, amount: group.amount.plus(signed) });
    }
    const suggest=learnConcepts(guard.data.history,client.activities.map(a=>a.code));
    const allRows = invoices.map((inv) => {
        const r = resolveActivity({ pointOfSale: inv.pointOfSale, manualCode: inv.iibbActivityCode }, cfg);
        const d = inv.voucherDate ?? inv.date;
        return {
            id: inv.id, recognition:suggest(inv.workNote),
            ...classify(inv),
            date: d ? d.toISOString().slice(0, 10).split("-").reverse().join("/") : "",
            voucher: `${inv.type ?? inv.voucherCode ?? ""} ${String(inv.pointOfSale).padStart(5, "0")}-${String(inv.number).padStart(8, "0")}`,
            name: inv.counterpartyName ?? inv.entityName ?? "",
            amount: formatMoney((inv.grossIncomeTaxBaseAmount ?? inv.netAmount).toFixed(2)),
            code: inv.items.length ? [...new Set(inv.items.map((i) => i.iibbActivityCode ?? r.code ?? "—"))].join(" · ") : r.code,
            source: inv.voucherCode != null && isExportVoucher(inv.voucherCode) ? "exportación: no suma a IIBB" : inv.items.length ? "por renglón de la factura" : SOURCE[r.source],
            manual: r.source === "MANUAL",
            byItem: inv.items.length > 0,
        };
    });
    type SaleRow = (typeof allRows)[number];
    const columns: FilterColumn<SaleRow>[] = [
        { key: "fecha", label: "Fecha", kind: "date", text: (r) => r.date },
        { key: "comprobante", label: "Comprobante", text: (r) => r.voucher },
        { key: "cliente", label: "Cliente", text: (r) => r.name },
        { key: "base", label: "Base IIBB", kind: "amount", text: (r) => (cm ? formatMoney(r.signed.toFixed(2)) : r.amount) },
        { key: "actividad", label: "Actividad", kind: "options", text: (r) => r.code ?? "Pendiente" },
        ...(cm ? [
            { key: "jurisdiccion", label: "Jurisdicción", kind: "options", text: (r) => (r.resolved.jurisdiction ? jurisdictionLabel(r.resolved.jurisdiction) : "Sin jurisdicción") },
            { key: "regimen", label: "Régimen", kind: "options", text: (r) => regime(r.resolved.article) },
            { key: "articulo", label: "Artículo", kind: "options", text: (r) => String(r.resolved.article ?? "—") },
        ] satisfies FilterColumn<SaleRow>[] : []),
    ];
    const found = filterRows(allRows, columns, state);
    const shownTotal = filtered ? found.length : total;
    const pages = Math.max(1, Math.ceil(shownTotal / PAGE));
    const rows = filtered ? found.slice((Math.min(pageNum, pages) - 1) * PAGE, Math.min(pageNum, pages) * PAGE) : allRows;
    const heads = Object.fromEntries(columns.map((c) => [c.key, <HeaderFilter key={c.key} label={c.label} sortKey={c.key} align={c.kind === "amount" ? "right" : "left"}
        filter={c.kind === "options"
            ? { kind: "options", param: filterParam(c.key), options: [...new Map([...columnOptions(allRows, c), ...(state.values[c.key] ? [{ value: state.values[c.key], label: state.values[c.key] }] : [])].map((o) => [o.value, o])).values()] }
            : { kind: c.kind ?? "text", param: filterParam(c.key) }} />]));
    const href = (p: number, pvv: number | null = pv, showCm = cm) => `${base}?${new URLSearchParams({ ...(showCm ? { vista: "cm" } : {}), ...(p > 1 ? { page: String(p) } : {}), ...(pvv != null ? { pv: String(pvv) } : {}), ...tableParams(state) }).toString()}`;

    if(cm && sp?.liquidar==="1"){
        const periodUrl=`/client/${id}/period/${periodId}`;
        const {saved,rates,credits}=guard.data;
        const source={
            codes:client.jurisdictions.map(j=>j.jurisdictionCode).sort(),
            groups:[...consolidated.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
            credits:[...credits].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
            rates:Object.fromEntries(Object.entries(rates).sort()),pending
        };
        const signature=createHash("sha256").update(JSON.stringify(source)).digest("hex");
        const version=saved?.savedAt;
        const expenseYear=Number(label.slice(-4))-1;
        async function loadPurchases(){
            "use server";
            const {profileId}=await requireAuthenticatedProfile();
            const {organizationId}=await requirePeriodAccess(profileId,periodId,ROLES_UPDATE,{expectClientId:id});
            const rows=await prisma.invoice.findMany({
                where:{organizationId,period:{clientId:id,organizationId,year:expenseYear},category:"PURCHASES"},
                select:{counterpartyName:true,entityName:true,period:{select:{month:true}},type:true,pointOfSale:true,number:true,
                    totalAmount:true,netAmount:true,nonTaxedAmount:true,exemptAmount:true,voucherCode:true,purchaseAccount:true,workNote:true,currencyCode:true},
                orderBy:[{counterpartyName:"asc"},{id:"asc"}],take:10001
            });
            if(rows.length>10000||rows.some(r=>r.currencyCode && !["PES","ARS"].includes(r.currencyCode)))return null;
            return rows.map(r=>{
                // Los campos de compatibilidad totalAmount y netAmount ya incluyen el signo.
                const sign=r.voucherCode==null?1:voucherSign(r.voucherCode);
                const extra=new Prisma.Decimal(r.nonTaxedAmount??0).plus(r.exemptAmount??0).times(sign);
                return {month:r.period.month,supplier:r.counterpartyName||r.entityName||"Sin proveedor",
                    label:[r.period.month+"/"+expenseYear,r.type,r.pointOfSale+"-"+r.number,r.purchaseAccount,r.workNote].filter(Boolean).join(" · "),
                    destination:"",total:r.totalAmount.times(100).toFixed(0),base:r.netAmount.plus(extra).times(100).toFixed(0)};
            });
        }
        const reviewOffices=source.codes.length>1 && source.groups.some(g=>g.article===10);
        async function saveAction(fields:Record<string,string>,expected?:string,singleOfficeConfirmed?:boolean){
            "use server";
            if(process.env.ARCA_LOCAL_HOMO==="1") throw Error("Solo lectura");
            const {profileId}=await requireAuthenticatedProfile();
            const {organizationId}=await requirePeriodAccess(profileId,periodId,ROLES_UPDATE,{expectClientId:id});
            if(reviewOffices && fields.office!=="multi" && singleOfficeConfirmed!==true) throw Error("Confirmá la oficina única.");
            if(source.pending) throw Error("Hay ventas pendientes");
            const {rows}=calculateCM(source,fields);
            const balances=rows.map(({code,payable,favor})=>({code,payable:String(payable),favor:String(favor)}));
            const savedAt=new Date().toISOString();
            const ok=await prisma.$transaction(async tx=>{
                await lockPeriodForWrite(tx,periodId,organizationId);
                const where={id:periodId,organizationId,clientId:id};
                const current=await tx.period.findFirst({where,select:{cmDraft:true}});
                if(!current || (current.cmDraft?.data as Workpaper|null)?.savedAt!==expected)return false;
                const data={signature,fields,balances,savedAt};
                await tx.cmWorkpaper.upsert({where:{periodId_organizationId:{periodId,organizationId}},create:{periodId,organizationId,data},update:{data}});
                await recordAudit(tx,{organizationId,actorProfileId:profileId,action:"period.cm_saved",targetType:"Period",targetId:periodId,metadata:{periodId}});
                return true;
            }, { maxWait: 5000, timeout: 10000 });
            if(!ok)return null;
            revalidatePath(periodUrl);
            return savedAt;
        }
        return <div className="container stack-lg">
            <header className="page-header"><div>
                <Link href={periodUrl}>← Volver al período</Link>
                <h1>Liquidación de Ingresos Brutos</h1>
                <p className="subtitle">Cliente: {client.name} · Período: {label} · Convenio Multilateral · {sales.length} comprobantes · Ingresos antes de distribuir $ {formatMoney([...totals.values()].reduce((n,g)=>n.plus(g.amount),new Prisma.Decimal(0)).toFixed(2))}</p>
            </div></header>
            <nav aria-label="Preparar CM03" style={{display:"flex",gap:12,flexWrap:"wrap"}}>
                <Link className="btn btn-secondary" href={href(1,null,true)}>Ventas por actividad</Link>
                <Link className="btn btn-secondary" href={periodUrl+"/taxes"}>Revisar deducciones</Link>
            </nav>
            {missingService>0&&<p role="alert">{missingService} comprobante(s) del art. 10 sin lugar de prestación. <Link href={href(1,null,true)}>Revisar por comprobante o PDV</Link></p>}
            {cm && <CmSettlement loadPurchases={loadPurchases} cuit={client.cuit} vat={source.groups.map(g=>String(vatByGroup.get(JSON.stringify([g.activity,g.article,g.place]))))} prior={guard.data.prior} year={Number(guard.data.label.split("/")[1])} key={periodId+signature}
                saveAction={saveAction} canEdit={canEdit} version={version} saved={saved} signature={signature}
                client={client.name} period={label}
                descriptions={Object.fromEntries(client.activities.map(a=>[a.code,a.description]))}
                origins={Object.fromEntries(client.jurisdictions.map(({jurisdictionCode:c})=>[c,totals.get(jurisdictionLabel(c))?.amount.times(100).toFixed(0)??"0"]))}
                rates={guard.data.rates} clientId={id} codes={client.jurisdictions.map(j=>j.jurisdictionCode).sort()} groups={source.groups} credits={guard.data.credits} pending={pending} />}
            <History key={periodId} cuit={client.cuit} period={label}/>
            <Link href={periodUrl+"/liquidation"}>Ver la liquidación de IVA del período →</Link>
        </div>;
    }
    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/period/${periodId}/iibb-liquidation`}>← Volver a la liquidación de IIBB</Link></p>
                    <h1>Ventas por actividad de IIBB · {label}</h1>
                    <p className="subtitle">
                        {client.name}. Por defecto cada venta va a la actividad de su punto de venta o, si no tiene, a la principal (<Link href={`/client/${id}/iibb`}>configurar</Link>). Corregí acá sólo los comprobantes que correspondan a otra actividad.
                    </p>
                </div>
            </header>
            {client.iibbRegistration === "CONVENIO_MULTILATERAL" && <nav aria-label="Vistas de ventas" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Link className={cm ? "btn btn-secondary" : "btn btn-primary"} href={href(pageNum, pv, false)}>Por actividad</Link>
                <Link className={cm ? "btn btn-primary" : "btn btn-secondary"} href={href(pageNum, pv, true)}>Por jurisdicción (CM)</Link>
                <Link className="btn btn-secondary" href={`/client/${id}/iibb/cm-ventas?anio=${label.slice(-4)}`}>Informe anual por domicilio</Link>
                <Link className="btn btn-secondary" href={`/client/${id}/iibb#pdv-cm`}>Vincular PDV a jurisdicción</Link>
            </nav>}
            {cm && <p>Clasificación de ingresos del período. Se prioriza la corrección individual, luego la regla mensual, el vínculo habitual del PDV, y, fuera del art. 10, la ficha del comprador y la sede. En el art. 10 verificá que el PDV coincida con el lugar de prestación y corregí las excepciones antes de liquidar. Revisá los casos especiales. Estas reglas alimentan el CM03. El informe anual por domicilio se conserva por separado.</p>}
            {cm && totals.size > 0 && <section className="card">
                <h2>Ingresos por jurisdicción · todos los puntos del período</h2>
                <table className="table">
                    <thead><tr><th>Jurisdicción de origen</th><th>Comprobantes</th><th>Base IIBB</th></tr></thead>
                    <tbody>{[...totals].sort(([a], [b]) => a.localeCompare(b)).map(([key, group]) =>
                        <tr key={key}><td>{key}</td><td>{group.count}</td><td>{formatMoney(group.amount.toFixed(2))}</td></tr>)}</tbody>
                    <tfoot><tr><th>Total</th><td>{sales.length}</td><td>{formatMoney([...totals.values()].reduce((n, g) => n.plus(g.amount), new Prisma.Decimal(0)).toFixed(2))}</td></tr></tfoot>
                </table>
            </section>}
            {cm && <CmDraft rates={guard.data.rates} key={JSON.stringify([...eligible]) + excluded + periodId} codes={client.jurisdictions.map(j => j.jurisdictionCode).sort()}
                bases={[...eligible].map(([a,b]) => [a,b.toFixed(2)])} excluded={excluded} />}
            {!cm && !jur && <p role="alert">El cliente no es local de una sola jurisdicción: esta asignación todavía no cambia la liquidación.</p>}
            {client.activities.length > 0 && <p>Clasificación IIBB · {client.activities[0].nomenclator} · {client.activities.map(a=>a.code).join(" · ")}</p>}
            {client.activities.length === 0 && <p role="alert">Faltan actividades NAES o del nomenclador provincial aplicable en la ficha.</p>}
            <section className="card" aria-labelledby="pos-title">
                <h2 id="pos-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>Resumen por punto de venta</h2>
                {summary.size === 0 ? <p>El período no tiene ventas.</p> : (
                    <table className="table" style={{ width: "100%" }}>
                        <thead><tr><th>Punto de venta</th><th>Actividad (comprobantes)</th>{cm && <th>Regla del período</th>}<th /></tr></thead>
                        <tbody>
                            {[...summary.entries()].sort((a, b) => a[0] - b[0]).map(([p, m]) => (
                                <tr key={p}>
                                    <td>{String(p).padStart(5, "0")}</td>
                                    <td>{[...m.entries()].map(([k, n]) => `${k}: ${n}`).join(" · ")}</td>
                                    {cm && <td>
                                        {ruleMap.get("pv:" + p)?.jurisdiction ?? (points.get(p)?.jurisdiction ? points.get(p)?.jurisdiction + " (habitual)" : "Automática")} · Art. {ruleMap.get("pv:" + p)?.article ?? points.get(p)?.article ?? "pendiente"}
                                        {editor("pv:" + p)}
                                    </td>}
                                    <td><Link href={href(1, p)}>Ver comprobantes</Link></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </section>
            {!cm && (byProvider.length > 0 || adjustments.length > 0) && (
                <section className="card" aria-labelledby="dif-title">
                    <h2 id="dif-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-xs)" }}>Base por diferencia: pagado a prestadores</h2>
                    <p style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-sm)" }}>
                        Criterio del estudio: la base de la actividad es lo vendido menos lo pagado a los prestadores marcados en <Link href={`/client/${id}/iibb`}>la ficha IIBB</Link>. Compras del período netas de IVA (facturas C por el total); las notas de crédito restan.
                    </p>
                    {byProvider.length > 0 && (
                        <table className="table" style={{ width: "100%", marginBottom: "var(--spacing-md)" }}>
                            <thead><tr><th>Prestador</th><th>CUIT</th><th>Reparto</th><th style={{ textAlign: "right" }}>Comprobantes</th><th style={{ textAlign: "right" }}>Costo que resta</th></tr></thead>
                            <tbody>
                                {byProvider.map((p) => (
                                    <tr key={p.cuit}>
                                        <td>{p.name}</td>
                                        <td>{`${p.cuit.slice(0, 2)}-${p.cuit.slice(2, 10)}-${p.cuit[10]}`}</td>
                                        <td>{p.mode === "SINGLE" ? p.activityCode : p.mode === "BY_VAT_RATE" ? "por alícuota de IVA" : `manual${p.pending > 0 ? ` (${p.pending} pendiente/s)` : ""}`}</td>
                                        <td style={{ textAlign: "right" }}>{p.count}</td>
                                        <td style={{ textAlign: "right" }}>$ {formatMoney(p.amount.toFixed(2))}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    {splitViews.length > 0 && (
                        <>
                            <h3 style={{ fontSize: "1rem", fontWeight: 600 }}>Compras de prestadores del período</h3>
                            {pendingCount > 0 && <p role="alert">Hay {pendingCount} compra(s) de prestadores con reparto manual sin repartir: no restan hasta que las repartas.</p>}
                            <CostSplits
                                periodId={periodId}
                                activities={client.activities.map((a) => ({ code: a.code, label: `${a.nomenclator} ${a.code} · ${a.description}` }))}
                                invoices={splitViews}
                                canEdit={canEdit && client.activities.length > 0}
                            />
                        </>
                    )}
                    <h3 style={{ fontSize: "1rem", fontWeight: 600 }}>Ajustes manuales del período</h3>
                    <CostAdjustments
                        periodId={periodId}
                        activities={client.activities.map((a) => ({ code: a.code, label: `${a.nomenclator} ${a.code} · ${a.description}` }))}
                        initial={adjustments.map((a) => ({ activityCode: a.activityCode, amount: a.amount.toFixed(2).replace(".", ","), note: a.note }))}
                        canEdit={canEdit && client.activities.length > 0}
                    />
                </section>
            )}
            <section className="card" aria-labelledby="inv-title" style={{ overflowX: "auto" }}>
                <h2 id="inv-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>
                    Comprobantes{pv != null ? ` del punto de venta ${pv}` : ""} ({filtered ? `${shownTotal} de ${total}` : total})
                    {pv != null && <> · <Link href={href(1, null)} style={{ fontSize: "0.875rem", fontWeight: "normal" }}>ver todos</Link></>}
                </h2>
                {cm ? <table className="table">
                    <thead><tr>{columns.map((c) => <th key={c.key}>{heads[c.key]}</th>)}</tr></thead>
                    <tbody>{rows.map(row => <tr key={row.id}>
                        <td>{row.date}</td><td>{row.voucher}</td><td>{row.name}</td><td>{formatMoney(row.signed.toFixed(2))}</td>
                        <td>{row.code ?? "Pendiente"}</td>
                        <td>{row.resolved.jurisdiction && jurisdictionLabel(row.resolved.jurisdiction)}
                            <div className="muted">{row.resolved.source}</div>{editor("inv:" + row.id)}</td>
                        <td>{regime(row.resolved.article)}</td><td>{row.resolved.article ?? "—"}</td>
                    </tr>)}</tbody>
                </table> : <ActivityAssignmentTable key={JSON.stringify(state)} heads={heads} periodId={periodId} rows={rows} activities={client.activities.map((a) => ({ code: a.code, label: `${a.nomenclator} ${a.code} · ${a.description}` }))} canEdit={canEdit && client.activities.length > 0} />}
                {pages > 1 && (
                    <nav aria-label="Páginas" style={{ display: "flex", gap: "0.75rem", marginTop: "var(--spacing-sm)" }}>
                        {pageNum > 1 && <Link href={href(pageNum - 1)}>← Anterior</Link>}
                        <span>Página {pageNum} de {pages}</span>
                        {pageNum < pages && <Link href={href(pageNum + 1)}>Siguiente →</Link>}
                    </nav>
                )}
            </section>
        </div>
    );
}
