import "server-only";
import { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, NotFoundError } from "../auth/errors";
import { computeLiquidation } from "../liquidation-calc";
import { loadReadiness, packageFor } from "../vat-export/service";
import { F2051_FILE_NAMES } from "../vat-export/f2051-csv";
import { readZip } from "../vat-export/zip";
import type { ArcaFilingTask } from "./filing-browser";
import { filingPlan, filingUnsupported, loadedBookMatches, type FilingLine } from "./filing-plan";
import { storedInitialData, usesPortalIva } from "./initial-data";
import { connectorConfig, hasClientCredential } from "./service";

/**
 * Corridas de carga del Libro IVA (PRE-01, etapa 1): de a una por cliente y sin
 * reintentos automáticos. Salen del período sin bloqueos, ABIERTO o cerrado: el
 * cierre exige el PDF de la DDJJ presentada, así que cargar es un paso anterior.
 */
const LEASE_MS = 12 * 60_000;
type Scope = { organizationId: string; periodId: string };

/** Archivos listos para presentar, o un ConflictError con el motivo. */
async function readyPackage(scope: Scope) {
    const loaded = await loadReadiness(prisma, scope);
    if (!loaded) throw new NotFoundError();
    const { data, readiness } = loaded;
    if (readiness.blocked) throw new ConflictError("El período tiene bloqueos de exportación. Resolvelos antes de cargarlo en ARCA.");
    const liquidation = computeLiquidation(data.calc);
    const pkg = packageFor(data, liquidation, "DRAFT", null, new Date());
    const files = readZip(pkg.zip);
    const unsupported = filingUnsupported({ files, creditProrationMode: data.settings.creditProrationMode });
    if (unsupported) throw new ConflictError(unsupported);
    const iva = readiness.liquidation!.iva;
    const global = data.settings.creditProrationMode === "GLOBAL" || data.settings.creditProrationMode === "DIRECT_AND_GLOBAL";
    // Mismas fórmulas que el LEEME y la pantalla de liquidación.
    const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
    const notes = D(iva.globalProrationVatCreditNotes);
    const proration = global ? {
        direct: D(iva.creditDirect).toFixed(2),
        prorated: D(iva.creditProrated).minus(notes).toFixed(2),
        global: D(iva.creditDirect).plus(iva.creditProrated).minus(notes).toFixed(2),
        nonComputable: D(iva.globalProrationVat).minus(iva.creditProrated).toFixed(2),
        restitute: notes.negated().toFixed(2),
    } : null;
    return { data, determination: liquidation.iva, files, info: pkg.files, contentHash: readiness.contentHash, creditArt91Applied: iva.creditSocialSecurityArt91, proration };
}

/** Verificación de sólo lectura para OWNER/ADMIN antes de confirmar el Libro. */
export async function reviewLoadedBook(scope: Scope) {
    const { data, contentHash, files, info, creditArt91Applied, proration, determination } = await readyPackage(scope);
    const client = await prisma.client.findFirst({ where: { id: data.period.clientId, organizationId: scope.organizationId },
        select: { arcaSubmissionEnabled: true } });
    if (!client?.arcaSubmissionEnabled) throw new ConflictError("La presentación automática requiere habilitación del cliente.");
    const plan = filingPlan({ files, info, creditArt91Applied, proration,
        creditProrationMode: data.settings.creditProrationMode, adjustments: data.adjustments });
    const run = await prisma.arcaFilingRun.findFirst({ where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, status: true, contentHash: true, lines: true } });
    if (!run || !loadedBookMatches(run, contentHash, plan))
        throw new ConflictError("Volvé a cargar el Libro IVA y cotejá todos los renglones antes de presentar.");
    const taxes = (name: string, total: Prisma.Decimal) => ({
        count: info.find(file => file.name === name)?.records ?? 0,
        total: total.toFixed(2),
    });
    return { runId: run.id, contentHash, expected: plan.expected, f2051: {
        retentions: taxes(F2051_FILE_NAMES.RETENTIONS, determination.withholdings),
        perceptions: taxes(F2051_FILE_NAMES.PERCEPTIONS, determination.perceptions),
        customs: taxes(F2051_FILE_NAMES.CUSTOMS, determination.customsPerceptions),
        previousFreeBalance: determination.previousFreeBalance.toFixed(2),
        previousTechnicalBalance: determination.previousTechnicalBalance.toFixed(2),
        technicalBalanceArca: determination.technicalBalanceArca.toFixed(2),
        technicalBalanceInFavor: determination.technicalBalanceInFavor.toFixed(2),
        balanceToPay: determination.balanceToPay.toFixed(2),
        freeBalanceInFavor: determination.freeBalanceInFavor.toFixed(2),
    } };
}

export async function filingStatus(scope: Scope) {
    const run = await prisma.arcaFilingRun.findFirst({
        where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, contentHash: true, status: true, progress: true, errorCode: true, lines: true, leaseUntil: true, createdAt: true, updatedAt: true },
    });
    if (!run) return { run: null };
    const { leaseUntil, lines, ...rest } = run;
    const interrupted = run.status === "RUNNING" && (!leaseUntil || leaseUntil <= new Date());
    return { run: { ...rest, lines: lines as unknown as FilingLine[], ...(interrupted ? { status: "FAILED", errorCode: "INTERRUPTED" } : {}) } };
}

export async function startFiling(scope: Scope, clientId: string, actorProfileId: string) {
    const config = connectorConfig();
    const client = await prisma.client.findUniqueOrThrow({
        where: { id: clientId }, select: { id: true, cuit: true, condition: true, arcaCredentials: { select: { targetCuit: true } } },
    });
    if (!usesPortalIva(client.condition)) throw new ConflictError("Un monotributista no presenta el Libro IVA.");
    if (!config || !hasClientCredential(client)) throw new ConflictError("Falta configurar el acceso a ARCA de este cliente.");
    const previousSubmission = await prisma.arcaFilingRun.findFirst({
        where: { ...scope, action: { in: ["BOOK", "F2051"] }, status: { in: ["RUNNING", "VERIFY_IN_ARCA", "SUBMITTED"] } },
        select: { id: true },
    });
    if (previousSubmission) throw new ConflictError("Ya se inició la presentación de este período. Verificá su estado en ARCA.");
    const { data, contentHash } = await readyPackage(scope);
    const now = new Date();
    if (await prisma.arcaSyncTask.count({ where: { clientId, organizationId: scope.organizationId, status: "RUNNING", leaseUntil: { gt: now } } }))
        throw new ConflictError("Hay una importación de ARCA en curso para este cliente. Esperá a que termine.");
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    const audit = { periodId: scope.periodId, clientId, month: data.period.month, year: data.period.year, contentHash };
    let run: { id: string };
    try {
        run = await prisma.$transaction(async (tx) => {
            await tx.arcaFilingRun.updateMany({
                where: { clientId, organizationId: scope.organizationId, action: "LOAD", status: "RUNNING", leaseUntil: { lte: now } },
                data: { status: "FAILED", errorCode: "INTERRUPTED", leaseUntil: null },
            });
            const created = await tx.arcaFilingRun.create({
                data: { ...scope, clientId, actorProfileId, contentHash, leaseUntil }, select: { id: true },
            });
            await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: "vat.filing.load", targetType: "Period", targetId: scope.periodId, metadata: { ...audit, status: "RUNNING" } });
            return created;
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("Ya hay una carga en curso para este cliente.");
        throw error;
    }
    try {
        const response = await fetch(config.url, {
            method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
            body: JSON.stringify({ taskId: run.id, lease: leaseUntil.toISOString(), filing: true }),
        });
        if (response.status !== 202) throw new Error("DISPATCH_FAILED");
    } catch {
        await finishFiling(run.id, leaseUntil, { errorCode: "DISPATCH_FAILED" });
    }
}

const activeRun = (id: string, lease: Date) => ({ id, action: "LOAD", status: "RUNNING", leaseUntil: { equals: lease, gt: new Date() } });

/** Todo lo que el robot necesita, recalculado desde el período; null si la corrida ya no vale. */
export async function filingTask(id: string, lease: Date): Promise<ArcaFilingTask | null> {
    const run = await prisma.arcaFilingRun.findFirst({
        where: activeRun(id, lease),
        include: { period: { select: { year: true, month: true, arcaSetting: { select: { initialData: true } }, client: { select: { cuit: true, condition: true, arcaInitialData: true } } } } },
    });
    if (!run) return null;
    const { organizationId, clientId } = run;
    const { data, files, info, contentHash, creditArt91Applied, proration } = await readyPackage({ organizationId, periodId: run.periodId });
    if (contentHash !== run.contentHash) return null;
    const { period } = run;
    return {
        ...filingPlan({
            files, info, creditProrationMode: data.settings.creditProrationMode, adjustments: data.adjustments, creditArt91Applied, proration,
        }),
        storedCredential: await prisma.arcaClientCredential.findUnique({
            where: { clientId_organizationId: { clientId, organizationId } }, select: { envelope: true, targetCuit: true },
        }),
        clientId, organizationId, cuit: period.client.cuit.replace(/\D/g, ""), year: period.year, month: period.month, condition: period.client.condition,
        initialData: storedInitialData(period.arcaSetting?.initialData) ?? storedInitialData(period.client.arcaInitialData),
    };
}

export async function filingProgress(id: string, lease: Date, item: { stage: string; retry: number }) {
    return (await prisma.arcaFilingRun.updateMany({ where: activeRun(id, lease), data: { progress: [item] } })).count === 1;
}

/** Cierra la corrida: con cotejo completo y sin diferencias queda LOADED. */
export async function finishFiling(id: string, lease: Date, outcome: { lines: FilingLine[]; screenshot: Uint8Array } | { errorCode: string }) {
    const failed = "errorCode" in outcome;
    const status = failed
        ? (outcome.errorCode === "ARCA_SESSION" || outcome.errorCode === "VERIFICATION_REQUIRED" ? "AUTH_REQUIRED" : "FAILED")
        // Ventas, compras, débito y crédito, más TurIVA y computable global si el período los tiene.
        : outcome.lines.length >= 4 && outcome.lines.every((line) => line.ok) ? "LOADED" : "DIFFERENCES";
    return prisma.$transaction(async (tx) => {
        const updated = await tx.arcaFilingRun.updateMany({
            where: { id, action: "LOAD", status: "RUNNING", leaseUntil: lease },
            data: {
                status, leaseUntil: null, progress: [],
                ...(failed ? { errorCode: outcome.errorCode } : { lines: outcome.lines as unknown as Prisma.InputJsonValue, screenshot: Buffer.from(outcome.screenshot) }),
            },
        });
        if (!updated.count) return false;
        const run = await tx.arcaFilingRun.findUniqueOrThrow({ where: { id }, include: { period: { select: { month: true, year: true } } } });
        await recordAudit(tx, {
            organizationId: run.organizationId, actorProfileId: run.actorProfileId, action: "vat.filing.load", targetType: "Period", targetId: run.periodId,
            metadata: { periodId: run.periodId, clientId: run.clientId, month: run.period.month, year: run.period.year, contentHash: run.contentHash, status, errorCode: run.errorCode },
        });
        return true;
    });
}
