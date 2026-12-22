import "server-only";
import { createHash } from "node:crypto";
import { pendingAdjustmentsMessage } from "./adjustments";
import { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { queueBackup } from "@/lib/drive/backup-service";
import {
    IssuanceInputError, blockingIssues, computeDocStatus, computePreClose, preCloseInput, reviewHash, revokeReasonInput,
    type DocStatusView, type IssuePaper as Paper, type PreCloseProposal, type PreCloseResult, type PreCloseState, type ReviewedPapers,
} from "./issuance";
import { AUDIT_REPORT_MODEL, type AuditReportView } from "./audit-report";
import { MEMORIA_MODEL, type MemoriaView } from "./memoria";
import type { MissingItem } from "./readiness";

/**
 * EECC E5d: checklist de pre-cierre, revisión del Contador y emisión versionada.
 * La emisión guarda el PDF definitivo, los datos y parámetros usados y el usuario,
 * marca el ejercicio (FiscalYear.eeccIssuedAt: sus fechas no admiten asientos) y
 * deja una copia en la cola de respaldo a Drive. Nada se borra: una emisión se
 * anula con motivo y la siguiente es otra versión.
 */

type Tx = Prisma.TransactionClient;
interface Read { organizationId: string; clientId: string }
interface Write extends Read { profileId: string }

const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dmy = (s: string) => s.split("-").reverse().join("/");

const wrap = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) {
        if (e instanceof IssuanceInputError) throw new ValidationError(e.message, e.field);
        throw e;
    }
};

async function findYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({
        where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, name: true, number: true, startDate: true, endDate: true, status: true, eeccIssuedAt: true },
    });
    if (!fy) throw new NotFoundError();
    return fy;
}

/** Rechaza cambios en los papeles del ejercicio mientras haya una emisión vigente. */
export async function assertNotIssued(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    if (fy.eeccIssuedAt) throw new ConflictError(`los EECC de «${fy.name}» están emitidos: para cambiar algo, anulá la emisión con el motivo y emití una nueva versión`);
    return fy;
}

// ——— Checklist de pre-cierre ———

/** Propuestas automáticas: sólo donde el sistema tiene el dato; el resto lo marca el Contador. */
async function proposals(tx: Tx, s: Read, fy: Awaited<ReturnType<typeof findYear>>): Promise<Record<string, PreCloseProposal>> {
    const where = { fiscalYearId: fy.id, organizationId: s.organizationId };
    const closeMonth = iso(fy.endDate).slice(0, 7);
    const priorEnd = new Date(fy.startDate.getTime() - 86_400_000);
    const [inv, dep, invt, index, prior, comp] = await Promise.all([
        tx.eeccInventoryRun.findFirst({ where, select: { status: true } }),
        tx.eeccFixedAssetRun.findFirst({ where, select: { status: true } }),
        tx.eeccInvestmentRun.findFirst({ where, select: { status: true } }),
        tx.facpceIndex.findFirst({ where: { month: closeMonth }, select: { month: true } }),
        tx.fiscalYear.findFirst({ where: { organizationId: s.organizationId, clientId: s.clientId, endDate: priorEnd }, select: { name: true, status: true, eeccIssuedAt: true } }),
        tx.eeccComparative.findFirst({ where, select: { status: true } }),
    ]);
    const out: Record<string, PreCloseProposal> = {};
    if (inv?.status === "POSTED") out.C3 = { state: "DONE", reason: "Inventario valuado y registrado en el ejercicio." };
    if (dep?.status === "POSTED") out.C4 = { state: "DONE", reason: "Amortizaciones calculadas y registradas en el ejercicio." };
    if (invt?.status === "POSTED") out.C8 = { state: "DONE", reason: "Inversiones valuadas al cierre y registradas." };
    if (index) out.C12 = { state: "DONE", reason: `Índice FACPCE de ${closeMonth.slice(5)}/${closeMonth.slice(0, 4)} cargado.` };
    if (fy.number === 1) out.C13 = { state: "NA", reason: "Primer ejercicio económico: no hay comparativo." };
    // Con el ejercicio anterior en la app el comparativo sale de ahí: sólo cuenta si está emitido.
    else if (prior) { if (prior.eeccIssuedAt || prior.status === "ISSUED") out.C13 = { state: "DONE", reason: `EECC de «${prior.name}» emitidos en la aplicación.` }; }
    else if (comp?.status === "CONFIRMED") out.C13 = { state: "DONE", reason: "Comparativo tomado de los EECC emitidos del ejercicio anterior (PDF) y confirmado." };
    return out;
}

export async function loadPreClose(tx: Tx, s: Read, fiscalYearId: string): Promise<PreCloseResult> {
    const fy = await findYear(tx, s, fiscalYearId);
    const [saved, auto] = await Promise.all([
        tx.eeccPreCloseItem.findMany({ where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId } }),
        proposals(tx, s, fy),
    ]);
    return computePreClose(saved.map((r) => ({ code: r.code, state: r.state as PreCloseState, justification: r.justification, updatedAt: r.updatedAt.toISOString() })), auto);
}

/** Marca (o desmarca, con state null) un ítem del checklist. */
export async function savePreCloseItem(tx: Tx, s: Write, fiscalYearId: string, raw: unknown) {
    const v = wrap(() => preCloseInput(raw));
    const fy = await assertNotIssued(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError(`el ejercicio «${fy.name}» está cerrado`);
    const key = { fiscalYearId_code: { fiscalYearId, code: v.code } };
    if (v.state === null) {
        await tx.eeccPreCloseItem.deleteMany({ where: { fiscalYearId, code: v.code, organizationId: s.organizationId } });
    } else {
        const data = { state: v.state, justification: v.justification, updatedById: s.profileId };
        await tx.eeccPreCloseItem.upsert({ where: key, create: { ...data, fiscalYearId, code: v.code, organizationId: s.organizationId, clientId: s.clientId }, update: data });
    }
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.pre_close", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { code: v.code, state: v.state } });
    return { ok: true };
}

// ——— Estado del documento ———

export interface IssuanceBase extends ReviewedPapers {
    fiscalYear: { id: string };
    memoria: MemoriaView;
    auditReport: AuditReportView;
    missingData: MissingItem[];
}

export async function loadIssuance(tx: Tx, s: Read, base: IssuanceBase) {
    const fyId = base.fiscalYear.id;
    const [preClose, review, issues, pendingAdjustments] = await Promise.all([
        loadPreClose(tx, s, fyId),
        tx.eeccReview.findFirst({ where: { fiscalYearId: fyId, organizationId: s.organizationId, clientId: s.clientId } }),
        tx.eeccIssue.findMany({
            where: { fiscalYearId: fyId, organizationId: s.organizationId, clientId: s.clientId },
            select: { version: true, contentHash: true, pdfSha256: true, issuedAt: true, revokedAt: true, revokeReason: true },
            orderBy: { version: "desc" },
        }),
        tx.eeccAdjustment.count({ where: { fiscalYearId: fyId, organizationId: s.organizationId, clientId: s.clientId, status: "PROPOSED" } }),
    ]);
    const adjustmentsBlock = pendingAdjustmentsMessage(pendingAdjustments);
    const contentHash = reviewHash(base);
    const active = issues.find((i) => !i.revokedAt) ?? null;
    const doc: DocStatusView = computeDocStatus({
        blockingIssues: [
            ...blockingIssues({ paper: base.paper as Paper, equity: base.equity as Paper, annexes: base.annexes as Paper, cashFlow: base.cashFlow as Paper, relatedParties: base.relatedParties as Paper, notes: base.notes as Paper }),
            ...(adjustmentsBlock ? [`Correcciones del auditor: ${adjustmentsBlock}`] : []),
        ],
        missingData: base.missingData.map((m) => m.message),
        preClose,
        contentHash,
        review: review ? { reviewedHash: review.reviewedHash, reviewedAt: review.reviewedAt.toISOString() } : null,
        memoria: { status: base.memoria.status },
        auditReport: { status: base.auditReport.status },
        activeIssue: active ? { version: active.version, contentHash: active.contentHash, issuedAt: active.issuedAt.toISOString() } : null,
    });
    return {
        ...doc,
        contentHash,
        preClose,
        review: review ? { reviewedAt: review.reviewedAt.toISOString(), current: review.reviewedHash === contentHash } : null,
        issues: issues.map((i) => ({
            version: i.version, pdfSha256: i.pdfSha256, issuedAt: i.issuedAt.toISOString(),
            revokedAt: i.revokedAt?.toISOString() ?? null, revokeReason: i.revokeReason, active: !i.revokedAt,
        })),
    };
}
export type IssuanceView = Awaited<ReturnType<typeof loadIssuance>>;

// ——— Revisión del Contador ———

export async function markReviewed(tx: Tx, s: Write, fiscalYearId: string, view: IssuanceView) {
    const fy = await assertNotIssued(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError(`el ejercicio «${fy.name}» está cerrado`);
    if (!view.canReview) throw new ConflictError(`todavía no se puede marcar REVISADO: ${view.blockers.review.slice(0, 3).join(" · ")}`);
    const data = { reviewedHash: view.contentHash, reviewedAt: new Date(), reviewedById: s.profileId };
    await tx.eeccReview.upsert({ where: { fiscalYearId }, create: { ...data, fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, update: data });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.review", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { revoked: false } });
    return { ok: true };
}

export async function unmarkReviewed(tx: Tx, s: Write, fiscalYearId: string) {
    await assertNotIssued(tx, s, fiscalYearId);
    const r = await tx.eeccReview.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId } });
    if (r.count) await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.review", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { revoked: true } });
    return { ok: true };
}

// ——— Emisión ———

export interface IssueSnapshot {
    papers: ReviewedPapers;
    memoria: MemoriaView;
    auditReport: AuditReportView;
    meta: unknown;
}

/**
 * Emite los EECC: exige el estado APROBADO y el informe fechado, guarda el PDF
 * definitivo (sin marca de agua ni restricciones, apto para firma digital posterior),
 * los datos y parámetros usados, marca el ejercicio y encola la copia a Drive.
 */
export async function issueStatements(tx: Tx, s: Write, fiscalYearId: string, view: IssuanceView, snapshot: IssueSnapshot, pdf: Uint8Array) {
    const fy = await assertNotIssued(tx, s, fiscalYearId);
    if (!view.canIssue) throw new ConflictError(`todavía no se puede emitir: ${view.blockers.issue.slice(0, 3).join(" · ")}`);
    // La marca del ejercicio es la guarda contra dos emisiones simultáneas.
    const now = new Date();
    const mark = await tx.fiscalYear.updateMany({ where: { id: fy.id, organizationId: s.organizationId, clientId: s.clientId, eeccIssuedAt: null }, data: { eeccIssuedAt: now } });
    if (mark.count !== 1) throw new ConflictError("otra persona emitió estos EECC recién: recargá la pantalla");
    const last = await tx.eeccIssue.aggregate({ where: { fiscalYearId: fy.id, organizationId: s.organizationId }, _max: { version: true } });
    const version = (last._max.version ?? 0) + 1;
    const pdfSha256 = createHash("sha256").update(pdf).digest("hex");
    await tx.eeccIssue.create({
        data: {
            fiscalYearId: fy.id, organizationId: s.organizationId, clientId: s.clientId, version,
            contentHash: view.contentHash, pdfSha256, pdf: Buffer.from(pdf),
            data: JSON.parse(JSON.stringify({ papers: snapshot.papers, memoria: snapshot.memoria.blocks, auditReport: snapshot.auditReport.blocks })) as Prisma.InputJsonValue,
            params: JSON.parse(JSON.stringify({
                memoriaModel: MEMORIA_MODEL, auditReportModel: AUDIT_REPORT_MODEL, memoriaHash: snapshot.memoria.hash, auditReportHash: snapshot.auditReport.hash,
                reportDate: snapshot.auditReport.reportDate, fiscalYearStatus: fy.status, meta: snapshot.meta,
            })) as Prisma.InputJsonValue,
            issuedAt: now, issuedById: s.profileId,
        },
    });
    const end = iso(fy.endDate);
    await queueBackup(tx, {
        organizationId: s.organizationId, clientId: s.clientId, periodId: null, year: fy.endDate.getUTCFullYear(), category: "CONTABILIDAD",
        source: "eecc-emision", description: `EECC al ${dmy(end)} versión ${version}`, originalName: `eecc-${end}-v${version}.pdf`, bytes: pdf, profileId: s.profileId,
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.issue", targetType: "FiscalYear", targetId: fy.id, metadata: { version, pdfSha256, revoked: false } });
    return { ok: true, version, pdfSha256 };
}

/** Anula la emisión vigente con motivo: el PDF queda guardado y el ejercicio vuelve a admitir cambios. */
export async function revokeIssue(tx: Tx, s: Write, fiscalYearId: string, rawReason: unknown) {
    const reason = wrap(() => revokeReasonInput(rawReason));
    const fy = await findYear(tx, s, fiscalYearId);
    const active = await tx.eeccIssue.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId, clientId: s.clientId, revokedAt: null }, select: { id: true, version: true } });
    if (!active || !fy.eeccIssuedAt) throw new ConflictError("no hay una emisión vigente para anular");
    await tx.eeccIssue.update({ where: { id: active.id }, data: { revokedAt: new Date(), revokedById: s.profileId, revokeReason: reason } });
    await tx.fiscalYear.updateMany({ where: { id: fy.id, organizationId: s.organizationId, clientId: s.clientId }, data: { eeccIssuedAt: null } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.issue", targetType: "FiscalYear", targetId: fy.id, metadata: { version: active.version, revoked: true } });
    return { ok: true, version: active.version };
}

/** PDF guardado de una versión (o de la vigente si no se indica). */
export async function issuedPdf(tx: Tx, s: Read, fiscalYearId: string, version: number | null) {
    const row = await tx.eeccIssue.findFirst({
        where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId, ...(version === null ? { revokedAt: null } : { version }) },
        select: { version: true, pdf: true, revokedAt: true, fiscalYear: { select: { endDate: true } } },
    });
    if (!row) return null;
    return { version: row.version, revoked: !!row.revokedAt, endDate: iso(row.fiscalYear.endDate), bytes: new Uint8Array(row.pdf) };
}
