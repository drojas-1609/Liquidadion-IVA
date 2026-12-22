import "server-only";
import { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { openingSourceKey } from "@/lib/accounting/opening";
import {
    AUDIT_REPORT_MODEL, AuditReportInputError, OPINIONS, auditDecisionsInput, computeAuditReport, emptyAuditDecisions, reportDateInput,
    type AuditReportDecisions, type AuditReportView, type Opinion, type SipaAccount,
} from "./audit-report";
import { JURISDICTIONS, JURISDICTION_NORMS_V1, type Jurisdiction } from "./jurisdictions-v1";
import type { MemoriaView } from "./memoria";
import { todayAr } from "./memoria-service";
import { documentRefs, type StatementsPdfInput } from "./statements-pdf";

/**
 * EECC E5c: lectura y guardado del informe del auditor. El pasivo SIPA sale del
 * libro histórico (cuentas monetarias: el saldo al cierre es el mismo en el
 * ajustado). La última modificación de asientos del ejercicio limita la fecha.
 */

type Tx = Prisma.TransactionClient;
interface Read { organizationId: string; clientId: string }
interface Write extends Read { profileId: string }

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (s: string) => new Date(`${s}T00:00:00.000Z`);

export interface AuditReportBase extends StatementsPdfInput {
    fiscalYear: { id: string; startDate: string; endDate: string };
    memoria: MemoriaView;
}

/** Cuentas de «Deudas laborales y previsionales» con saldo al cierre y lo acreditado en el mes de cierre. */
async function sipaCandidates(tx: Tx, s: Read, fy: AuditReportBase["fiscalYear"]): Promise<SipaAccount[]> {
    const accounts = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId, eeccEspGroup: "PAYROLL_PAYABLES", imputable: true },
        select: { id: true, code: true, name: true }, orderBy: { code: "asc" },
    });
    if (!accounts.length) return [];
    const monthStart = `${fy.endDate.slice(0, 7)}-01`;
    const lines = await tx.journalLine.findMany({
        where: {
            accountId: { in: accounts.map((a) => a.id) },
            entry: {
                organizationId: s.organizationId, clientId: s.clientId,
                OR: [
                    { sourceKey: openingSourceKey(fy.id, "HISTORIC") },
                    { ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: at(fy.startDate), lte: at(fy.endDate) } },
                ],
            },
        },
        select: { accountId: true, debit: true, credit: true, entry: { select: { date: true, kind: true } } },
    });
    const bal = new Map<string, Prisma.Decimal>(), cred = new Map<string, Prisma.Decimal>();
    for (const l of lines) {
        bal.set(l.accountId, D(bal.get(l.accountId) ?? 0).add(D(l.debit).sub(D(l.credit))));
        if (l.entry.kind !== "OPENING" && iso(l.entry.date) >= monthStart) cred.set(l.accountId, D(cred.get(l.accountId) ?? 0).add(D(l.credit)));
    }
    return accounts.map((a) => ({ ...a, balance: D(bal.get(a.id) ?? 0).toFixed(2), closeMonthCredits: D(cred.get(a.id) ?? 0).toFixed(2) }));
}

/**
 * Fecha (Argentina) de la última modificación de un asiento del ejercicio o de la
 * última evidencia cargada en el checklist de pre-cierre (§11.4 y control X15).
 */
async function lastEntryChange(tx: Tx, s: Read, fy: AuditReportBase["fiscalYear"]): Promise<string | null> {
    const [r, ev] = await Promise.all([
        tx.journalEntry.aggregate({
            where: { organizationId: s.organizationId, clientId: s.clientId, OR: [{ fiscalYearId: fy.id }, { date: { gte: at(fy.startDate), lte: at(fy.endDate) } }] },
            _max: { updatedAt: true },
        }),
        tx.eeccPreCloseItem.aggregate({ where: { fiscalYearId: fy.id, organizationId: s.organizationId, clientId: s.clientId }, _max: { updatedAt: true } }),
    ]);
    const last = [r._max.updatedAt, ev._max.updatedAt].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime()).at(-1);
    return last ? todayAr(last) : null;
}

const asDecisions = (row: NonNullable<Awaited<ReturnType<Tx["eeccAuditReport"]["findFirst"]>>>): AuditReportDecisions => ({
    opinion: (OPINIONS as readonly string[]).includes(row.opinion ?? "") ? (row.opinion as Opinion) : null,
    opinionText: row.opinionText, basisText: row.basisText, goingConcern: row.goingConcern, emphasisText: row.emphasisText,
    otherMattersText: row.otherMattersText, otherInfoText: row.otherInfoText, booksTranscribed: row.booksTranscribed, booksText: row.booksText,
    sipaAccountIds: Array.isArray(row.sipaAccountIds) ? (row.sipaAccountIds as unknown[]).filter((x): x is string => typeof x === "string") : [],
    sipaExigible: row.sipaExigible ? row.sipaExigible.toFixed(2) : null,
    amlNormText: row.amlNormText, otherLegalText: row.otherLegalText, place: row.place,
});

export async function loadAuditReport(tx: Tx, s: Read, base: AuditReportBase): Promise<AuditReportView> {
    const fy = base.fiscalYear;
    const [client, corp, year, row, candidates, lastChange] = await Promise.all([
        tx.client.findFirst({ where: { id: s.clientId, organizationId: s.organizationId }, select: { name: true, cuit: true } }),
        tx.clientCorporate.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId }, select: { legalName: true, legalForm: true, legalAddress: true, legalLocality: true, legalProvince: true, jurisdiction: true } }),
        tx.fiscalYear.findFirst({ where: { id: fy.id, organizationId: s.organizationId, clientId: s.clientId }, select: { auditorId: true } }),
        tx.eeccAuditReport.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId, clientId: s.clientId } }),
        sipaCandidates(tx, s, fy),
        lastEntryChange(tx, s, fy),
    ]);
    if (!client || !year) throw new NotFoundError();
    const auditor = year.auditorId
        ? await tx.studioAuditor.findFirst({ where: { id: year.auditorId, organizationId: s.organizationId }, select: { fullName: true, title: true, registration: true, cuit: true } })
        : null;
    const norm = corp?.jurisdiction && (JURISDICTIONS as readonly string[]).includes(corp.jurisdiction) ? JURISDICTION_NORMS_V1[corp.jurisdiction as Jurisdiction] : null;
    const p = base.paper;
    const decisions = row ? asDecisions(row) : emptyAuditDecisions();
    // Una cuenta que dejó de ser candidata no cuenta (p. ej. se reclasificó).
    decisions.sipaAccountIds = decisions.sipaAccountIds.filter((id) => candidates.some((c) => c.id === id));
    return computeAuditReport({
        entity: {
            name: corp?.legalName?.trim() || client.name, legalForm: corp?.legalForm ?? null, cuit: client.cuit,
            address: corp?.legalAddress ?? null, locality: corp?.legalLocality ?? null, province: corp?.legalProvince ?? null,
            nonProfit: base.paper.model === "ESFL",
        },
        combinedStatement: base.equity.combined,
        fiscalYear: { startDate: fy.startDate, endDate: fy.endDate },
        norms: { standard: norm?.adoptionResolution ? norm.adoptedStandard : null, council: norm?.adoptionResolution ? norm.council : null },
        documents: documentRefs(base),
        figures: {
            result: p.result.current, equity: p.equity.current,
            currentAssets: p.assets.current.total, currentLiabilities: p.liabilities.current.total,
        },
        goingConcernNote: base.notes.notes.find((n) => n.key === "GOING_CONCERN")?.number ?? null,
        sipaCandidates: candidates,
        memoria: { status: base.memoria.status, approvedOn: base.memoria.approvedOn },
        lastEntryChange: lastChange,
        decisions,
        issue: { reportDate: row?.reportDate ? iso(row.reportDate) : null, issuedHash: row?.issuedHash ?? null },
        auditor,
    });
}

async function editableYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, status: true } });
    if (!fy) throw new NotFoundError();
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: el informe no se puede modificar");
    return fy;
}
const asValidation = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) { if (e instanceof AuditReportInputError) throw new ValidationError(e.message, e.field); throw e; }
};

/**
 * Guarda decisiones del auditor. Cambiar el texto deja la fecha sin efecto (la
 * huella deja de coincidir); se conserva la fecha registrada como antecedente.
 */
export async function saveAuditReport(tx: Tx, s: Write, fiscalYearId: string, raw: unknown, view: AuditReportView) {
    await editableYear(tx, s, fiscalYearId);
    const input = asValidation(() => auditDecisionsInput(raw, view.candidates.map((c) => c.id)));
    const fields = Object.keys(input);
    if (!fields.length) throw new ValidationError("No hay cambios para guardar.", "decisions");
    if (input.sipaExigible !== undefined && input.sipaExigible !== null) {
        const ids = input.sipaAccountIds ?? view.decisions.sipaAccountIds;
        const total = view.candidates.filter((c) => ids.includes(c.id)).reduce((acc, c) => acc.add(D(c.balance).neg()), D(0));
        if (D(input.sipaExigible).gt(total)) throw new ValidationError("El exigible SIPA no puede superar el pasivo total.", "sipaExigible");
    }
    const data = { ...input, ...(input.sipaAccountIds ? { sipaAccountIds: input.sipaAccountIds as Prisma.InputJsonValue } : {}) };
    await tx.eeccAuditReport.upsert({
        where: { fiscalYearId_organizationId: { fiscalYearId, organizationId: s.organizationId } },
        create: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, templateVersion: AUDIT_REPORT_MODEL.version, updatedById: s.profileId, ...data },
        update: { templateVersion: AUDIT_REPORT_MODEL.version, updatedById: s.profileId, ...data },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.audit_report_save", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { fields } });
    return { ok: true };
}

/** El auditor fija la fecha del informe: exige que no falte nada y valida la fecha mínima (11.4). */
export async function issueAuditReport(tx: Tx, s: Write, fiscalYearId: string, raw: unknown, view: AuditReportView) {
    await editableYear(tx, s, fiscalYearId);
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const reportDate = asValidation(() => reportDateInput(b.reportDate, view.minDate, todayAr()));
    if (view.missing.length) throw new ConflictError(`Falta completar: ${view.missing.join("; ")}.`);
    const r = await tx.eeccAuditReport.updateMany({
        where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId },
        data: { reportDate: at(reportDate), issuedAt: new Date(), issuedById: s.profileId, issuedHash: view.hash },
    });
    if (r.count === 0) throw new ConflictError("Guardá primero las decisiones del informe.");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.audit_report_date", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { reportDate, opinion: view.decisions.opinion, revoked: false } });
    return { ok: true };
}

/** Deja sin efecto la fecha registrada. */
export async function revokeAuditReportDate(tx: Tx, s: Write, fiscalYearId: string) {
    await editableYear(tx, s, fiscalYearId);
    const r = await tx.eeccAuditReport.updateMany({
        where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId, reportDate: { not: null } },
        data: { reportDate: null, issuedAt: null, issuedById: null, issuedHash: null },
    });
    if (r.count === 0) throw new ConflictError("El informe no tiene una fecha registrada.");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.audit_report_date", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { reportDate: null, opinion: null, revoked: true } });
    return { ok: true };
}
