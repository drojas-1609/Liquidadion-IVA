import "server-only";
import { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, NotFoundError } from "../auth/errors";
import { computeLiquidation } from "../liquidation-calc";
import { loadReadiness, packageFor } from "../vat-export/service";
import { readZip } from "../vat-export/zip";
import type { ArcaFilingTask } from "./filing-browser";
import { declarationPlan, filingPlan, filingUnsupported, loadedBookMatches, type FilingLine } from "./filing-plan";
import { storedInitialData, usesPortalIva } from "./initial-data";
import { connectorConfig, hasClientCredential } from "./service";

/**
 * Corridas de carga del Libro IVA (PRE-01, etapa 1): de a una por cliente y sin
 * reintentos automáticos. Salen del período sin bloqueos, ABIERTO o cerrado: el
 * cierre exige el PDF de la DDJJ presentada, así que cargar es un paso anterior.
 */
const LEASE_MS = 12 * 60_000;
const AUDIT = { LOAD: "vat.filing.load", BOOK: "vat.filing.submit" } as const;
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
    return { runId: run.id, contentHash, expected: plan.expected, f2051: declarationPlan([], info, determination) };
}

export async function filingStatus(scope: Scope) {
    const run = await prisma.arcaFilingRun.findFirst({
        where: scope, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, action: true, contentHash: true, status: true, progress: true, errorCode: true, lines: true, leaseUntil: true, createdAt: true, updatedAt: true },
    });
    if (!run) return { run: null };
    const { leaseUntil, lines, ...rest } = run;
    const interrupted = run.status === "RUNNING" && (!leaseUntil || leaseUntil <= new Date());
    // Presentado el Libro, la corrida sigue activa mientras carga la declaración.
    const active = !!leaseUntil && leaseUntil > new Date();
    return { run: { ...rest, active, lines: lines as unknown as FilingLine[], ...(interrupted ? { status: "FAILED", errorCode: "INTERRUPTED" } : {}) } };
}

/**
 * Inicia una corrida. Sin `confirmed` sólo carga el borrador. Con `confirmed` (lo que un titular o
 * administrador revisó) vuelve a cargar, coteja y, sólo si todo coincide, presenta el Libro IVA.
 */
export async function startFiling(scope: Scope, clientId: string, actorProfileId: string, confirmed?: { runId: string; contentHash: string }) {
    const config = connectorConfig();
    const client = await prisma.client.findUniqueOrThrow({
        where: { id: clientId }, select: { id: true, cuit: true, condition: true, arcaCredentials: { select: { targetCuit: true } } },
    });
    if (!usesPortalIva(client.condition)) throw new ConflictError("Un monotributista no presenta el Libro IVA.");
    if (!config || !hasClientCredential(client)) throw new ConflictError("Falta configurar el acceso a ARCA de este cliente.");
    if (await prisma.arcaFilingRun.count({ where: { ...scope, clickReservedAt: { not: null } } }))
        throw new ConflictError("Ya se inició la presentación de este período. Verificá su estado en ARCA.");
    if (confirmed) {
        const review = await reviewLoadedBook(scope);
        if (review.runId !== confirmed.runId || review.contentHash !== confirmed.contentHash)
            throw new ConflictError("Los importes cambiaron después de tu revisión. Volvé a revisarlos antes de presentar.");
    }
    const action = confirmed ? "BOOK" : "LOAD";
    const { data, contentHash } = await readyPackage(scope);
    if (confirmed && confirmed.contentHash !== contentHash) throw new ConflictError("El período cambió. Volvé a cargarlo antes de presentar.");
    const now = new Date();
    if (await prisma.arcaSyncTask.count({ where: { clientId, organizationId: scope.organizationId, status: "RUNNING", leaseUntil: { gt: now } } }))
        throw new ConflictError("Hay una importación de ARCA en curso para este cliente. Esperá a que termine.");
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    const audit = { periodId: scope.periodId, clientId, month: data.period.month, year: data.period.year, contentHash };
    let run: { id: string };
    try {
        run = await prisma.$transaction(async (tx) => {
            await tx.arcaFilingRun.updateMany({
                where: { clientId, organizationId: scope.organizationId, status: "RUNNING", leaseUntil: { lte: now } },
                data: { status: "FAILED", errorCode: "INTERRUPTED", leaseUntil: null },
            });
            const created = await tx.arcaFilingRun.create({
                data: { ...scope, clientId, actorProfileId, contentHash, leaseUntil, action }, select: { id: true },
            });
            await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: AUDIT[action], targetType: "Period", targetId: scope.periodId, metadata: { ...audit, status: "RUNNING" } });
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

const activeRun = (id: string, lease: Date) => ({ id, status: "RUNNING", leaseUntil: { equals: lease, gt: new Date() } });
const RESERVED = ["VERIFY_IN_ARCA", "SUBMITTED"];

/** Todo lo que el robot necesita, recalculado desde el período; null si la corrida ya no vale. */
export async function filingTask(id: string, lease: Date): Promise<ArcaFilingTask | null> {
    const run = await prisma.arcaFilingRun.findFirst({
        where: activeRun(id, lease),
        include: { period: { select: { year: true, month: true, arcaSetting: { select: { initialData: true } }, client: { select: { cuit: true, condition: true, arcaInitialData: true } } } } },
    });
    if (!run) return null;
    const { organizationId, clientId } = run;
    const { data, files, info, contentHash, creditArt91Applied, proration, determination } = await readyPackage({ organizationId, periodId: run.periodId });
    if (contentHash !== run.contentHash) return null;
    const { period } = run;
    return {
        ...filingPlan({
            files, info, creditProrationMode: data.settings.creditProrationMode, adjustments: data.adjustments, creditArt91Applied, proration,
        }),
        declaration: run.action === "BOOK" ? declarationPlan(files, info, determination) : null,
        storedCredential: await prisma.arcaClientCredential.findUnique({
            where: { clientId_organizationId: { clientId, organizationId } }, select: { envelope: true, targetCuit: true },
        }),
        clientId, organizationId, cuit: period.client.cuit.replace(/\D/g, ""), year: period.year, month: period.month, condition: period.client.condition,
        initialData: storedInitialData(period.arcaSetting?.initialData) ?? storedInitialData(period.client.arcaInitialData),
    };
}

export async function filingProgress(id: string, lease: Date, item: { stage: string; retry: number }) {
    return (await prisma.arcaFilingRun.updateMany({ where: { ...activeRun(id, lease), status: { in: ["RUNNING", ...RESERVED] } }, data: { progress: [item] } })).count === 1;
}

type RunRow = { organizationId: string; actorProfileId: string; periodId: string; clientId: string; contentHash: string; errorCode: string | null; period: { month: number; year: number } };
const auditRun = (tx: Prisma.TransactionClient, run: RunRow, action: string, status: string) => recordAudit(tx, {
    organizationId: run.organizationId, actorProfileId: run.actorProfileId, action: action === "BOOK" ? AUDIT.BOOK : AUDIT.LOAD, targetType: "Period", targetId: run.periodId,
    metadata: { periodId: run.periodId, clientId: run.clientId, month: run.period.month, year: run.period.year, contentHash: run.contentHash, status, errorCode: run.errorCode },
});
const withPeriod = { period: { select: { month: true, year: true } } } as const;

/**
 * Reserva el ÚNICO clic que presenta el Libro IVA, justo antes de hacerlo. Desde acá la corrida
 * figura «verificar en ARCA» hasta que el robot confirme: un corte nunca se lee como «no presentado».
 */
export async function reserveSubmission(id: string, lease: Date) {
    const run = await prisma.arcaFilingRun.findFirst({ where: { ...activeRun(id, lease), action: "BOOK" }, include: withPeriod });
    if (!run) return false;
    // El período pudo cambiar mientras el robot cargaba: no se presenta algo distinto de lo confirmado.
    const scope = { organizationId: run.organizationId, periodId: run.periodId };
    const { contentHash } = await readyPackage(scope);
    const client = await prisma.client.findFirst({ where: { id: run.clientId, organizationId: run.organizationId }, select: { arcaSubmissionEnabled: true } });
    if (contentHash !== run.contentHash || !client?.arcaSubmissionEnabled) return false;
    try {
        return await prisma.$transaction(async (tx) => {
            const reserved = await tx.arcaFilingRun.updateMany({
                where: { ...activeRun(id, lease), action: "BOOK", clickReservedAt: null }, data: { status: "VERIFY_IN_ARCA", clickReservedAt: new Date() },
            });
            if (!reserved.count) return false;
            await auditRun(tx, run, "BOOK", "VERIFY_IN_ARCA");
            return true;
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
        throw error;
    }
}

/** ARCA confirmó en pantalla la presentación del Libro IVA. Repetirlo no cambia nada. */
export async function confirmSubmission(id: string, lease: Date) {
    return prisma.$transaction(async (tx) => {
        const updated = await tx.arcaFilingRun.updateMany({ where: { id, status: "VERIFY_IN_ARCA", leaseUntil: lease }, data: { status: "SUBMITTED" } });
        const run = await tx.arcaFilingRun.findFirst({ where: { id, status: "SUBMITTED", leaseUntil: lease }, include: withPeriod });
        if (run && updated.count) await auditRun(tx, run, "BOOK", "SUBMITTED");
        return !!run;
    });
}

/** Cierra la corrida. Con el clic reservado nunca cambia el estado: sólo guarda el cotejo o el error de la declaración. */
export async function finishFiling(id: string, lease: Date, outcome: { lines: FilingLine[]; screenshot: Uint8Array } | { errorCode: string }) {
    const failed = "errorCode" in outcome;
    return prisma.$transaction(async (tx) => {
        const current = await tx.arcaFilingRun.findFirst({ where: { id, leaseUntil: lease, status: { in: ["RUNNING", ...RESERVED] } }, select: { status: true, action: true } });
        if (!current) return false;
        const status = RESERVED.includes(current.status) ? current.status : failed
            ? (outcome.errorCode === "ARCA_SESSION" || outcome.errorCode === "VERIFICATION_REQUIRED" ? "AUTH_REQUIRED" : "FAILED")
            // Ventas, compras, débito y crédito, más TurIVA y computable global si el período los tiene.
            : current.action === "LOAD" && outcome.lines.length >= 4 && outcome.lines.every((line) => line.ok) ? "LOADED" : "DIFFERENCES";
        const updated = await tx.arcaFilingRun.updateMany({
            where: { id, status: current.status, leaseUntil: lease },
            data: {
                status, leaseUntil: null, progress: [],
                ...(failed ? { errorCode: outcome.errorCode } : { lines: outcome.lines as unknown as Prisma.InputJsonValue, screenshot: Buffer.from(outcome.screenshot) }),
            },
        });
        if (!updated.count) return false;
        const run = await tx.arcaFilingRun.findUniqueOrThrow({ where: { id }, include: withPeriod });
        await auditRun(tx, run, run.action, status);
        return true;
    });
}
