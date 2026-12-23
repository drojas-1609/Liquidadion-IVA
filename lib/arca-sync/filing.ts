import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, NotFoundError } from "../auth/errors";
import { computeLiquidation } from "../liquidation-calc";
import { isEmptyPurchase } from "../vat-export/classification";
import { loadReadiness, packageFor } from "../vat-export/service";
import { readZip } from "../vat-export/zip";
import type { ArcaFilingTask, FilingTarget, ReceiptKind } from "./filing-browser";
import { declarationPlan, filingPlan, filingUnsupported, comparisonMatches, type FilingLine } from "./filing-plan";
import { storedInitialData, usesPortalIva } from "./initial-data";
import { connectorConfig, hasClientCredential } from "./service";

/**
 * Corridas de carga del Libro IVA (PRE-01, etapa 1): de a una por cliente y sin
 * reintentos automáticos. Salen del período sin bloqueos, ABIERTO o cerrado: el
 * cierre exige el PDF de la DDJJ presentada, así que cargar es un paso anterior.
 */
/** El robot corta un minuto antes; Netlify corta sus funciones de fondo a los 15. */
const LEASE_MS = 14 * 60_000;
const AUDIT = { LOAD: "vat.filing.load", BOOK: "vat.filing.submit", F2051: "vat.filing.submit" } as const;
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
    return { data, determination: liquidation.iva, files, info: pkg.files, emptyPurchases: data.invoices.filter(isEmptyPurchase).length, contentHash: readiness.contentHash, creditArt91Applied: iva.creditSocialSecurityArt91, proration };
}

const RUN = { id: true, action: true, contentHash: true, status: true, progress: true, errorCode: true, lines: true, leaseUntil: true, createdAt: true } as const;
const current = <T extends { status: string; errorCode: string | null; leaseUntil: Date | null }>({ leaseUntil, ...run }: T) => {
    const active = !!leaseUntil && leaseUntil > new Date();
    return { ...run, active, ...(run.status === "RUNNING" && !active ? { status: "FAILED", errorCode: "INTERRUPTED" } : {}) };
};

/** Última carga o presentación. La declaración jurada tiene su propia fila: su clic se reserva aparte y se puede retomar. */
export async function filingStatus(scope: Scope) {
    const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
    const last = await prisma.arcaFilingRun.findFirst({ where: { ...scope, action: { not: "F2051" } }, orderBy, select: RUN });
    if (!last) return { run: null };
    const run = current(last);
    const found = run.action === "BOOK" ? await prisma.arcaFilingRun.findFirst({ where: { ...scope, action: "F2051" }, orderBy, select: RUN }) : null;
    const receipts = await prisma.arcaFilingReceipt.findMany({ where: scope, orderBy: { kind: "asc" }, select: { kind: true, transaction: true } });
    if (!found) return { run: { ...run, lines: run.lines as unknown as FilingLine[], declaration: null, screenshotId: run.id, receipts } };
    const f = current(found);
    // Presentada de corrido, la captura final queda en la fila del Libro.
    const own = await prisma.arcaFilingRun.count({ where: { id: f.id, screenshot: { not: null } } });
    return { run: {
        ...run, active: run.active || f.active, declaration: f.status, contentHash: f.contentHash, createdAt: f.createdAt, errorCode: f.errorCode,
        progress: f.active ? f.progress : run.progress, lines: ((f.lines as unknown[]).length ? f.lines : run.lines) as unknown as FilingLine[], screenshotId: own ? f.id : run.id, receipts,
    } };
}

const NO_ACCESS = "Falta configurar el acceso a ARCA de este cliente.", BUSY = "Ya hay una carga en curso para este cliente.";

async function requireIdle(organizationId: string, clientId: string, now: Date) {
    if (await prisma.arcaSyncTask.count({ where: { clientId, organizationId, status: "RUNNING", leaseUntil: { gt: now } } }))
        throw new ConflictError("Hay una importación de ARCA en curso para este cliente. Esperá a que termine.");
    if (await prisma.arcaFilingRun.count({ where: { clientId, organizationId, leaseUntil: { gt: now } } })) throw new ConflictError(BUSY);
}

const dispatch = (config: NonNullable<ReturnType<typeof connectorConfig>>, taskId: string, lease: Date) => fetch(config.url, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
    body: JSON.stringify({ taskId, lease: lease.toISOString(), filing: true }),
}).then((response) => response.status === 202, () => false);

/**
 * Inicia una corrida. Sin `confirmed` sólo carga y compara. Con `confirmed` (la huella del período que confirmó un
 * titular o administrador) presenta: BOOK, el Libro IVA y la declaración de corrido; F2051, retoma la declaración que
 * quedó en borrador con el Libro ya presentado. Cada parte, sólo si todo coincide.
 */
export async function startFiling(scope: Scope, clientId: string, actorProfileId: string, confirmed?: { target: FilingTarget; contentHash: string }) {
    const config = connectorConfig();
    const client = await prisma.client.findUniqueOrThrow({
        where: { id: clientId }, select: { id: true, cuit: true, condition: true, arcaSubmissionEnabled: true, arcaCredentials: { select: { targetCuit: true } } },
    });
    if (!usesPortalIva(client.condition)) throw new ConflictError("Un monotributista no presenta el Libro IVA.");
    if (!config || !hasClientCredential(client)) throw new ConflictError(NO_ACCESS);
    const resume = confirmed?.target === "F2051";
    if (resume && !await prisma.arcaFilingRun.count({ where: { ...scope, action: "BOOK", status: "SUBMITTED" } }))
        throw new ConflictError("El Libro IVA de este período no figura presentado desde la app.");
    if (await prisma.arcaFilingRun.count({ where: { ...scope, clickReservedAt: { not: null }, ...(resume && { action: "F2051" }) } }))
        throw new ConflictError("Ya se inició la presentación de este período. Verificá su estado en ARCA.");
    if (confirmed && !client.arcaSubmissionEnabled) throw new ConflictError("La presentación automática requiere habilitación del cliente.");
    const action = confirmed?.target ?? "LOAD";
    const { data, contentHash } = await readyPackage(scope);
    if (confirmed && confirmed.contentHash !== contentHash) throw new ConflictError("El período cambió. Actualizá la página y revisá los importes antes de presentar.");
    const now = new Date();
    await requireIdle(scope.organizationId, clientId, now);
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
            await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: AUDIT[action], targetType: "Period", targetId: scope.periodId, metadata: { ...audit, status: "RUNNING", ...(confirmed && { target: confirmed.target }) } });
            return created;
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError(BUSY);
        throw error;
    }
    if (!await dispatch(config, run.id, leaseUntil)) await finishFiling(run.id, leaseUntil, { errorCode: "DISPATCH_FAILED" });
}

/**
 * Un titular o administrador verificó en Portal IVA que ARCA no recibió lo que quedó sin confirmar: libera el clic
 * para volver a intentar. Si se equivocara, el robot sólo trabaja sobre una original en borrador y no presenta de nuevo.
 */
export async function releaseSubmission(scope: Scope, actorProfileId: string) {
    await prisma.$transaction(async (tx) => {
        const run = await tx.arcaFilingRun.findFirst({ where: { ...scope, status: "VERIFY_IN_ARCA" }, orderBy: { createdAt: "desc" }, include: withPeriod });
        if (!run) throw new ConflictError("No hay una presentación sin confirmar en este período.");
        // Mientras el robot siga trabajando todavía puede confirmarla él.
        const now = new Date();
        if (await tx.arcaFilingRun.count({ where: { ...scope, leaseUntil: { gt: now } } })) throw new ConflictError(BUSY);
        const { count } = await tx.arcaFilingRun.updateMany({ where: { id: run.id, status: "VERIFY_IN_ARCA", OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] }, data: { status: "FAILED", errorCode: "NOT_SUBMITTED", clickReservedAt: null, leaseUntil: null } });
        if (!count) throw new ConflictError(BUSY);
        await auditRun(tx, { ...run, actorProfileId, errorCode: "NOT_SUBMITTED" }, run.action, "FAILED");
    });
}

/**
 * Baja los comprobantes de una declaración que la app ya presentó. Vuelve a abrir su propia corrida: al estar
 * SUBMITTED, el servidor nunca le reserva un clic que presente, y al terminar conserva su cotejo y su captura.
 */
export async function startReceipts(scope: Scope, clientId: string, actorProfileId: string) {
    const config = connectorConfig();
    const client = await prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { id: true, cuit: true, arcaCredentials: { select: { targetCuit: true } } } });
    if (!config || !hasClientCredential(client)) throw new ConflictError(NO_ACCESS);
    const run = await prisma.arcaFilingRun.findFirst({ where: { ...scope, action: "F2051", status: "SUBMITTED" }, select: { id: true } });
    if (!run) throw new ConflictError("La declaración de este período no figura presentada desde la app.");
    const now = new Date(), leaseUntil = new Date(now.getTime() + LEASE_MS);
    await requireIdle(scope.organizationId, clientId, now);
    await prisma.$transaction(async (tx) => {
        const opened = await tx.arcaFilingRun.updateMany({ where: { id: run.id, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] }, data: { leaseUntil, progress: [] } });
        if (!opened.count) throw new ConflictError(BUSY);
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId, action: "vat.filing.receipts", targetType: "Period", targetId: scope.periodId, metadata: { periodId: scope.periodId, clientId } });
    });
    if (await dispatch(config, run.id, leaseUntil)) return;
    await releaseReceipts(run.id, leaseUntil);
    throw new ConflictError("No se pudo iniciar la descarga. Volvé a intentar.");
}

/** Termina la descarga de comprobantes sin tocar lo presentado. */
export async function releaseReceipts(id: string, lease: Date) {
    return (await prisma.arcaFilingRun.updateMany({ where: { id, action: "F2051", status: "SUBMITTED", leaseUntil: lease }, data: { leaseUntil: null, progress: [] } })).count === 1;
}

const activeRun = (id: string, lease: Date) => ({ id, status: "RUNNING", leaseUntil: { equals: lease, gt: new Date() } });
const RESERVED = ["VERIFY_IN_ARCA", "SUBMITTED"];

type TaskRow = { organizationId: string; clientId: string; period: { year: number; month: number; client: { cuit: string; condition: string } } };
const access = async ({ organizationId, clientId, period }: TaskRow) => ({
    storedCredential: await prisma.arcaClientCredential.findUnique({
        where: { clientId_organizationId: { clientId, organizationId } }, select: { envelope: true, targetCuit: true },
    }),
    clientId, organizationId, cuit: period.client.cuit.replace(/\D/g, ""), year: period.year, month: period.month, condition: period.client.condition,
});

/** Corrida ya presentada que se volvió a abrir: sólo comprobantes, sin nada para cargar. */
async function receiptsTask(id: string, lease: Date) {
    const run = await prisma.arcaFilingRun.findFirst({
        where: { ...activeRun(id, lease), action: "F2051", status: "SUBMITTED" },
        include: { period: { select: { year: true, month: true, client: { select: { cuit: true, condition: true } } } } },
    });
    if (!run) return null;
    const saved = await prisma.arcaFilingReceipt.findMany({ where: { organizationId: run.organizationId, periodId: run.periodId }, select: { kind: true } });
    return { ...await access(run), receipts: true as const, saved: saved.map((r) => r.kind as ReceiptKind) };
}
export type ReceiptsTask = NonNullable<Awaited<ReturnType<typeof receiptsTask>>>;

/** Todo lo que el robot necesita, recalculado desde el período; null si la corrida ya no vale. */
export async function filingTask(id: string, lease: Date): Promise<ArcaFilingTask | ReceiptsTask | null> {
    const run = await prisma.arcaFilingRun.findFirst({
        where: activeRun(id, lease),
        include: { period: { select: { year: true, month: true, arcaSetting: { select: { initialData: true } }, client: { select: { cuit: true, condition: true, arcaInitialData: true } } } } },
    });
    if (!run) return receiptsTask(id, lease);
    const { organizationId } = run;
    const { data, files, info, emptyPurchases, contentHash, creditArt91Applied, proration, determination } = await readyPackage({ organizationId, periodId: run.periodId });
    if (contentHash !== run.contentHash) return null;
    const { period } = run;
    return {
        ...filingPlan({
            files, info, emptyPurchases, creditProrationMode: data.settings.creditProrationMode, adjustments: data.adjustments, creditArt91Applied, proration,
        }),
        declaration: run.action === "LOAD" ? null : declarationPlan(files, info, determination),
        resume: run.action === "F2051",
        ...await access(run),
        initialData: storedInitialData(period.arcaSetting?.initialData) ?? storedInitialData(period.client.arcaInitialData),
    };
}

export async function filingProgress(id: string, lease: Date, item: { stage: string; retry: number }) {
    return (await prisma.arcaFilingRun.updateMany({ where: { ...activeRun(id, lease), status: { in: ["RUNNING", ...RESERVED] } }, data: { progress: [item] } })).count === 1;
}

type RunRow = { organizationId: string; actorProfileId: string; periodId: string; clientId: string; contentHash: string; errorCode: string | null; period: { month: number; year: number } };
const auditRun = (tx: Prisma.TransactionClient, run: RunRow, action: string, status: string, target = action) => recordAudit(tx, {
    organizationId: run.organizationId, actorProfileId: run.actorProfileId, action: action === "LOAD" ? AUDIT.LOAD : AUDIT.BOOK, targetType: "Period", targetId: run.periodId,
    metadata: { periodId: run.periodId, clientId: run.clientId, month: run.period.month, year: run.period.year, contentHash: run.contentHash, status, errorCode: run.errorCode, ...(action !== "LOAD" && { target }) },
});
const withPeriod = { period: { select: { month: true, year: true } } } as const;

const submittedBook = (id: string, lease: Date) => ({ id, action: "BOOK", status: "SUBMITTED", leaseUntil: { equals: lease, gt: new Date() } });

/**
 * Reserva el ÚNICO clic que presenta el Libro IVA o la declaración, justo antes de hacerlo. Desde acá esa parte
 * figura «verificar en ARCA» hasta que el robot confirme: un corte nunca se lee como «no presentado».
 */
export async function reserveSubmission(id: string, lease: Date, target: FilingTarget, lines: FilingLine[]) {
    // La declaración se reserva desde la corrida que recién presentó el Libro o desde la que la retoma.
    const own = { ...activeRun(id, lease), action: target, clickReservedAt: null };
    const run = await prisma.arcaFilingRun.findFirst({ where: target === "BOOK" ? own : { OR: [own, submittedBook(id, lease)] }, include: withPeriod });
    if (!run) return false;
    // El período pudo cambiar mientras el robot cargaba: no se presenta algo distinto de lo confirmado.
    const { organizationId, periodId, clientId, actorProfileId } = run;
    const { data, files, info, emptyPurchases, contentHash, creditArt91Applied, proration, determination } = await readyPackage({ organizationId, periodId });
    const client = await prisma.client.findFirst({ where: { id: clientId, organizationId }, select: { arcaSubmissionEnabled: true } });
    if (contentHash !== run.contentHash || !client?.arcaSubmissionEnabled) return false;
    const plan = filingPlan({ files, info, emptyPurchases, creditProrationMode: data.settings.creditProrationMode, adjustments: data.adjustments, creditArt91Applied, proration });
    if (!comparisonMatches(lines, plan, { book: run.action === "BOOK", declaration: target === "F2051" ? declarationPlan(files, info, determination) : null })) return false;
    const compared = { lines: lines as unknown as Prisma.InputJsonValue };
    const reservation = { status: "VERIFY_IN_ARCA", clickReservedAt: new Date() };
    try {
        return await prisma.$transaction(async (tx) => {
            const updated = run.action === target
                ? await tx.arcaFilingRun.updateMany({ where: own, data: { ...compared, ...reservation } })
                : await tx.arcaFilingRun.updateMany({ where: submittedBook(id, lease), data: compared });
            if (!updated.count) return false;
            if (run.action !== target) await tx.arcaFilingRun.create({ data: { organizationId, periodId, clientId, actorProfileId, contentHash, action: target, ...compared, ...reservation } });
            await auditRun(tx, run, run.action, "VERIFY_IN_ARCA", target);
            return true;
        });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
        throw error;
    }
}

/** ARCA confirmó en pantalla la presentación. Repetirlo no cambia nada. */
export async function confirmSubmission(id: string, lease: Date, target: FilingTarget) {
    return prisma.$transaction(async (tx) => {
        const run = await tx.arcaFilingRun.findFirst({ where: { id, status: { in: RESERVED }, leaseUntil: lease }, include: withPeriod });
        if (!run || (target === "BOOK" && run.action !== "BOOK")) return false;
        const row = target === run.action ? { id } : { organizationId: run.organizationId, periodId: run.periodId, action: "F2051" };
        const updated = await tx.arcaFilingRun.updateMany({ where: { ...row, status: "VERIFY_IN_ARCA" }, data: { status: "SUBMITTED" } });
        if (updated.count) await auditRun(tx, run, run.action, "SUBMITTED", target);
        return !!updated.count || !!await tx.arcaFilingRun.count({ where: { ...row, status: "SUBMITTED" } });
    });
}

export const RECEIPT_KINDS: readonly string[] = ["BOOK", "BOOKFORM", "BOOKVIEW", "F2051", "FORM"] satisfies ReceiptKind[];

/** Guarda un PDF de ARCA mientras la corrida sigue abierta y sólo si esa parte figura presentada. */
export async function saveReceipt(id: string, lease: Date, receipt: { kind: ReceiptKind; content: Uint8Array; transaction: string | null }) {
    const run = await prisma.arcaFilingRun.findFirst({ where: { id, status: { in: RESERVED }, leaseUntil: { equals: lease, gt: new Date() } }, select: { organizationId: true, periodId: true } });
    if (!run || !await prisma.arcaFilingRun.count({ where: { ...run, action: receipt.kind.startsWith("BOOK") ? "BOOK" : "F2051", status: "SUBMITTED" } })) return false;
    const { kind, transaction } = receipt, content = Buffer.from(receipt.content);
    const data = { content, transaction, sha256: createHash("sha256").update(content).digest("hex") };
    await prisma.arcaFilingReceipt.upsert({ where: { periodId_organizationId_kind: { ...run, kind } }, create: { ...run, kind, ...data }, update: data });
    return true;
}

/** Formulario presentado por el robot: huella del PDF y los saldos que mostró ARCA, para el control del cierre. */
export async function filedDeclaration(scope: Scope) {
    const form = await prisma.arcaFilingReceipt.findUnique({ where: { periodId_organizationId_kind: { ...scope, kind: "FORM" } }, select: { sha256: true } });
    const run = form && await prisma.arcaFilingRun.findFirst({ where: { ...scope, action: "F2051", status: "SUBMITTED" }, select: { lines: true } });
    if (!run) return null;
    const lines = run.lines as unknown as FilingLine[];
    const arca = (label: string) => lines.find((line) => line.label === label)?.arca;
    const values = {
        "IVA a pagar": arca("Saldo de impuesto a favor de ARCA"), "IVA libre": arca("Libre disponibilidad a favor"), "IVA técnico a favor": arca("Saldo técnico a favor del contribuyente"),
    };
    return Object.values(values).every(Boolean) ? { sha256: form.sha256, values: values as Record<string, string> } : null;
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
