import {readSettlement,compareMP} from "@/lib/bank-statements/mp-settlement";
import {requirePeriodAccess} from "@/lib/auth/authz";
import {ROLES_READ} from "@/lib/auth/roles";
import {queueBackup,processPendingBackups} from "@/lib/drive/backup-service";
import { sheetExtension } from "@/lib/bank-statements/sheet";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { confirmStatement, MAX_STATEMENT_BYTES, previewStatement, readStatement } from "@/lib/bank-statements/service";
import { backupAfterImport } from "@/lib/drive/backup-service";
import { confirmCardStatement, previewCardStatement, readCardStatement } from "@/lib/card-statements/service";
import { ZERO } from "@/lib/decimal";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 26;

// POST /api/clients/[id]/bank-statements { file (PDF en base64), mode: "preview" | "confirm", newAccount?, exchangeRate? }
// Extracto de banco o billetera (Pagos y conciliación). «preview» no escribe;
// «confirm» vuelve a leer el archivo, crea la cuenta si es el primer extracto,
// omite movimientos ya cargados e imputa los nuevos. Volver a confirmar el
// mismo archivo devuelve el resultado anterior (sha256). El PDF confirmado se
// respalda en Drive (categoría BANCOS: <cliente>/BANCOS/<cuenta>/<año>); si el
// respaldo falla no hace fallar la carga (queda para reintentar).
// Resúmenes de TARJETA (fase 3): mismo circuito; la vista previa trae el cierre,
// los saldos en pesos y dólares y el tipo de cambio sugerido; al confirmar se
// indica el tipo de cambio de los consumos en dólares. Respaldo en BANCOS/<tarjeta>.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();

    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > 6 * 1024 * 1024) throw new ValidationError("El archivo supera el tamaño admitido (4 MB).", "file");
    const body = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ValidationError("cuerpo inválido", "file");
    if(body.mode==="usdPdf"||body.mode==="usdRates"){
        const {usdLookup}=await import("@/lib/bank-statements/usd-lookup");
        return NextResponse.json(await usdLookup(prisma,organizationId,id,body));
    }
    if(body.mode==="usdPreview"||body.mode==="usdConfirm"){
        const {usdStatement}=await import("@/lib/bank-statements/usd-service");
        const result=await prisma.$transaction(tx=>usdStatement(tx,{organizationId,clientId:id,profileId},body),
            {isolationLevel:"Serializable",timeout:20000});
        return NextResponse.json(result);
    }
    const extra = Object.keys(body).find((k) => !["file", "mode", "newAccount", "exchangeRate", "opening"].includes(k));
    if (extra) throw new ValidationError("campo no admitido", extra);
    if (typeof body.file !== "string" || body.file.length > Math.ceil((MAX_STATEMENT_BYTES * 4) / 3) + 4) throw new ValidationError("Adjuntá el PDF o Excel del extracto (hasta 4 MB).", "file");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.file)) throw new ValidationError("El archivo no llegó completo. Volvé a elegirlo.", "file");
    const mode = body.mode;
    if (mode !== "preview" && mode !== "confirm") throw new ValidationError("modo inválido", "mode");
    let newAccount: { label: string; chartAccountCode: string } | undefined;
    if (body.newAccount !== undefined) {
        const na = body.newAccount as Record<string, unknown> | null;
        if (!na || typeof na.label !== "string" || typeof na.chartAccountCode !== "string") throw new ValidationError("datos de la cuenta inválidos", "newAccount");
        newAccount = { label: na.label, chartAccountCode: na.chartAccountCode.trim() };
    }
    if (body.exchangeRate !== undefined && (typeof body.exchangeRate !== "string" || body.exchangeRate.length > 20)) throw new ValidationError("tipo de cambio inválido", "exchangeRate");
    const bytes = Uint8Array.from(Buffer.from(body.file, "base64"));
    const scope = { organizationId, clientId: id, profileId };

    const ext = sheetExtension(bytes);
    const report=ext==="xlsx"?readSettlement(bytes):null;
    if(report){
        const [year,month]=report.ym.split("-").map(Number);
        const date={gte:new Date(Date.UTC(year,month-1,1)),lt:new Date(Date.UTC(year,month,1))};
        const accounts=await prisma.financialAccount.findMany({
            where:{organizationId,clientId:id,format:"MERCADOPAGO",kind:"WALLET"},
            select:{id:true,label:true,accountRef:true}
        });
        const movements=await prisma.bankMovement.findMany({
            where:{organizationId,clientId:id,financialAccountId:{in:accounts.map(a=>a.id)},date},
            select:{financialAccountId:true,reference:true,amount:true}
        });
        const keys=new Set(report.rows.map(r=>r.ref+"|"+r.net));
        const ids=new Set(movements.filter(m=>keys.has(m.reference+"|"+m.amount.toFixed(2))).map(m=>m.financialAccountId));
        const account=accounts.find(a=>ids.has(a.id));
        if(!account || ids.size!==1)throw new ValidationError(ids.size?"Se detectaron operaciones de varias cuentas. Revisá el reporte.":"Cargá primero el PDF de Mercado Pago del mismo mes. No se encontraron operaciones coincidentes para este cliente.");
        const period=await prisma.period.findFirst({where:{organizationId,clientId:id,year,month},select:{id:true}});
        if(period)await requirePeriodAccess(profileId,period.id,ROLES_READ,{expectClientId:id});
        const records=period?await prisma.taxRecord.findMany({
            where:{organizationId,periodId:period.id,cbu:account.accountRef,type:"SIRCREB",importSource:{in:["SIFERE_CONSULTAS","SIFERE_SIRCREB","SANTA_CRUZ_BANCARIAS"]}},
            select:{amount:true,jurisdictionCode:true}
        }):[];
        const check=compareMP(report,movements.filter(m=>m.financialAccountId===account.id),records);
        if(mode==="preview")return NextResponse.json({mp:{...check,account:account.label,periodId:period?.id??null}});
        if(check.matched!==report.rows.length)throw new ValidationError("Hay filas sin conciliar con el extracto.");
        const result=await queueBackup(prisma,{...scope,periodId:period?.id??null,year,bank:account.label,category:"BANCOS",
            source:"mp-settlement",description:"Detalle Mercado Pago "+report.ym,originalName:"settlement-report.xlsx",bytes});
        if(result.queued)await processPendingBackups(prisma,organizationId,{clientId:id,limit:3,deadlineMs:Date.now()+5000}).catch(()=>null);
        return NextResponse.json({mpBackup:result.queued?"Reporte encolado para respaldo en Drive.":"El reporte ya estaba registrado para respaldo."});
    }
    const opening = typeof body.opening === "string" ? body.opening.trim() : undefined;
    const card = ext ? null : await readCardStatement(bytes);
    if (card) {
        if (mode === "preview") {
            const p = await previewCardStatement(prisma, scope, card);
            const usd = p.parsed.items.reduce((s, i) => s + (i.usd.isZero() ? 0 : 1), 0);
            return NextResponse.json({
                statementKind: "CARD", format: p.parsed.format, institution: `${p.parsed.institution} · ${p.parsed.brand}`, kind: "CARD",
                accountRefLast4: p.parsed.accountRef ? p.parsed.accountRef.slice(-4) : null, holderMatches: null,
                dateFrom: p.parsed.closeDate, dateTo: p.parsed.closeDate, dueDate: p.parsed.dueDate,
                opening: p.parsed.previous.ars.toFixed(2), closing: p.parsed.total.ars.toFixed(2),
                inflows: p.parsed.payments.ars.abs().toFixed(2), outflows: p.parsed.items.reduce((s, i) => s.plus(i.ars), ZERO).toFixed(2),
                usdOpening: p.parsed.previous.usd.toFixed(2), usdClosing: p.parsed.total.usd.toFixed(2), usdItems: usd,
                installments: p.parsed.items.filter((i) => i.installment).length,
                exchangeRate: p.parsed.exchangeRate ? p.parsed.exchangeRate.toFixed(4) : null,
                movementCount: p.parsed.items.length, newMovements: p.newMovements, statusCounts: p.statusCounts,
                errors: p.parsed.errors.slice(0, 20).map((e) => e.message), warnings: p.parsed.warnings.map((w) => w.message),
                account: p.account ? { id: p.account.id, label: p.account.label, chartAccountCode: p.account.chartAccountCode } : null,
                alreadyLoaded: p.alreadyLoaded,
            });
        }
        const result = await prisma.$transaction((tx) => confirmCardStatement(tx, scope, card, { newAccount, exchangeRate: body.exchangeRate as string | undefined }), { timeout: 25_000, maxWait: 5_000 });
        if (!result.replayed && card.parsed.closeDate) {
            const fa = await prisma.financialAccount.findFirst({ where: { id: result.financialAccountId, organizationId, clientId: id }, select: { label: true } });
            const [year, month] = card.parsed.closeDate.split("-");
            await backupAfterImport(prisma, {
                organizationId, clientId: id, periodId: null, year: Number(year), bank: fa?.label ?? card.parsed.institution,
                category: "BANCOS", source: "card-statement", description: `RESUMEN TARJETA ${year}-${month}`, originalName: "resumen-tarjeta.pdf", bytes, profileId,
            });
        }
        return NextResponse.json(result);
    }

    if (mode === "preview") {
        const p = await previewStatement(prisma, scope, bytes, opening);
        return NextResponse.json({
            format: p.parsed.format,
            institution: p.parsed.institution,
            kind: p.parsed.kind,
            accountRefLast4: p.parsed.accountRef ? p.parsed.accountRef.slice(-4) : null,
            holderMatches: p.holderMatches,
            dateFrom: p.parsed.dateFrom,
            dateTo: p.parsed.dateTo,
            opening: p.parsed.opening.toFixed(2),
            closing: p.parsed.closing.toFixed(2),
            inflows: p.parsed.inflows.toFixed(2),
            outflows: p.parsed.outflows.toFixed(2),
            movementCount: p.parsed.movements.length,
            newMovements: p.newMovements,
            statusCounts: p.statusCounts,
            errors: p.parsed.errors.slice(0, 20).map((e) => e.message),
            warnings: p.parsed.warnings,
            account: p.account ? { id: p.account.id, label: p.account.label, chartAccountCode: p.account.chartAccountCode } : null,
            alreadyLoaded: p.alreadyLoaded,
        });
    }
    const read = await readStatement(bytes, opening);
    const result = await prisma.$transaction((tx) => confirmStatement(tx, scope, read, { newAccount }), { timeout: 25_000, maxWait: 5_000 });
    if (!result.replayed && read.parsed.dateTo) {
        const fa = await prisma.financialAccount.findFirst({ where: { id: result.financialAccountId, organizationId, clientId: id }, select: { label: true } });
        const [year, month] = read.parsed.dateTo.split("-");
        // Extracto mensual (hasta 40 días, p. ej. 30/09 al 30/10): el mes del cierre. Trimestral: el rango.
        const days = (Date.parse(read.parsed.dateTo) - Date.parse(read.parsed.dateFrom ?? read.parsed.dateTo)) / 86_400_000;
        const from = (read.parsed.dateFrom ?? read.parsed.dateTo).slice(0, 7);
        const period = days <= 40 ? `${year}-${month}` : `${from} A ${year}-${month}`;
        await backupAfterImport(prisma, {
            organizationId, clientId: id, periodId: null, year: Number(year), bank: fa?.label ?? read.parsed.institution,
            category: "BANCOS", source: "bank-statement", description: `EXTRACTO ${period}`, originalName: "extracto." + (ext ?? "pdf"), bytes, profileId,
        });
    }
    return NextResponse.json(result);
});
