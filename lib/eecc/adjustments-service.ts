import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { saveJournalEntry } from "../accounting/journal-service";
import { AdjustmentInputError, adjustmentDraft, adjustmentSourceKey, parseAdjustmentInput, type AdjustmentLine, type AdjustmentStatus } from "./adjustments";
import { assertNotIssued } from "./issuance-service";

/**
 * EECC E7a: hoja de correcciones del auditor. Propuesta → aceptada (registra el
 * asiento de ajuste al cierre) o rechazada (con motivo). Mientras haya emisión
 * vigente no se toca nada; las propuestas sin resolver bloquean la revisión.
 */

type Tx = Prisma.TransactionClient;
interface Read { organizationId: string; clientId: string }
interface Write extends Read { profileId: string }

const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const wrap = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) {
        if (e instanceof AdjustmentInputError) throw new ValidationError(e.message, e.field);
        throw e;
    }
};

async function editableYear(tx: Tx, s: Write, fiscalYearId: string) {
    const fy = await assertNotIssued(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError(`el ejercicio «${fy.name}» está cerrado: reabrilo para cargar correcciones`);
    return fy;
}

async function assertAccounts(tx: Tx, s: Read, lines: AdjustmentLine[]) {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const found = await tx.chartAccount.findMany({ where: { id: { in: ids }, organizationId: s.organizationId, clientId: s.clientId, imputable: true }, select: { id: true } });
    if (found.length !== ids.length) throw new ValidationError("hay cuentas que no son imputables o no son del plan del cliente", "lines");
}

async function findOne(tx: Tx, s: Read, fiscalYearId: string, id: string) {
    const a = await tx.eeccAdjustment.findFirst({ where: { id, fiscalYearId, organizationId: s.organizationId, clientId: s.clientId } });
    if (!a) throw new NotFoundError();
    return a;
}

export async function loadAdjustments(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, name: true, endDate: true, status: true, eeccIssuedAt: true } });
    if (!fy) throw new NotFoundError();
    const [rows, accounts] = await Promise.all([
        tx.eeccAdjustment.findMany({ where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, orderBy: { number: "asc" } }),
        tx.chartAccount.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId, imputable: true }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
    ]);
    const entryIds = rows.map((r) => r.journalEntryId).filter((x): x is string => !!x);
    const entries = entryIds.length ? await tx.journalEntry.findMany({ where: { id: { in: entryIds }, organizationId: s.organizationId }, select: { id: true, number: true } }) : [];
    const entryNumber = new Map(entries.map((e) => [e.id, e.number]));
    return {
        fiscalYear: { id: fy.id, name: fy.name, endDate: iso(fy.endDate), editable: EDITABLE.includes(fy.status) && !fy.eeccIssuedAt },
        accounts,
        items: rows.map((r) => ({
            id: r.id, number: r.number, description: r.description, lines: r.lines as unknown as AdjustmentLine[],
            status: r.status as AdjustmentStatus, decisionNote: r.decisionNote,
            entryNumber: r.journalEntryId ? entryNumber.get(r.journalEntryId) ?? null : null,
            decidedAt: r.decidedAt?.toISOString() ?? null,
        })),
        pending: rows.filter((r) => r.status === "PROPOSED").length,
    };
}
export type AdjustmentsView = Awaited<ReturnType<typeof loadAdjustments>>;

export async function proposeAdjustment(tx: Tx, s: Write, fiscalYearId: string, raw: unknown) {
    const v = wrap(() => parseAdjustmentInput(raw));
    await editableYear(tx, s, fiscalYearId);
    await assertAccounts(tx, s, v.lines);
    const last = await tx.eeccAdjustment.aggregate({ where: { fiscalYearId, organizationId: s.organizationId }, _max: { number: true } });
    const number = (last._max.number ?? 0) + 1;
    const created = await tx.eeccAdjustment.create({
        data: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId, number, description: v.description, lines: v.lines as unknown as Prisma.InputJsonValue, status: "PROPOSED", createdById: s.profileId },
        select: { id: true },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_propose", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number } });
    return { id: created.id, number };
}

export async function updateAdjustment(tx: Tx, s: Write, fiscalYearId: string, id: string, raw: unknown) {
    const v = wrap(() => parseAdjustmentInput(raw));
    await editableYear(tx, s, fiscalYearId);
    const a = await findOne(tx, s, fiscalYearId, id);
    if (a.status !== "PROPOSED") throw new ConflictError("sólo se editan las correcciones propuestas");
    await assertAccounts(tx, s, v.lines);
    await tx.eeccAdjustment.update({ where: { id }, data: { description: v.description, lines: v.lines as unknown as Prisma.InputJsonValue } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_propose", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: a.number } });
    return { ok: true };
}

/** Acepta: registra el asiento de ajuste al cierre en el libro histórico. */
export async function acceptAdjustment(tx: Tx, s: Write, fiscalYearId: string, id: string) {
    const fy = await editableYear(tx, s, fiscalYearId);
    const a = await findOne(tx, s, fiscalYearId, id);
    if (a.status !== "PROPOSED") throw new ConflictError("la corrección ya está resuelta");
    const lines = a.lines as unknown as AdjustmentLine[];
    await assertAccounts(tx, s, lines);
    const entry = await saveJournalEntry(tx, s, adjustmentDraft({ number: a.number, description: a.description, lines }, iso(fy.endDate)), { periodId: null, sourceKey: adjustmentSourceKey(id), ledger: "HISTORIC", fiscalYearId });
    await tx.eeccAdjustment.update({ where: { id }, data: { status: "ACCEPTED", journalEntryId: entry.id, decisionNote: null, decidedAt: new Date(), decidedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_accept", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: a.number, entry: entry.number } });
    return { entryNumber: entry.number };
}

export async function rejectAdjustment(tx: Tx, s: Write, fiscalYearId: string, id: string, note: unknown) {
    const reason = typeof note === "string" ? note.trim() : "";
    if (reason.length < 3 || reason.length > 1000) throw new ValidationError("escribí el motivo del rechazo", "note");
    await editableYear(tx, s, fiscalYearId);
    const a = await findOne(tx, s, fiscalYearId, id);
    if (a.status !== "PROPOSED") throw new ConflictError("la corrección ya está resuelta");
    await tx.eeccAdjustment.update({ where: { id }, data: { status: "REJECTED", decisionNote: reason, decidedAt: new Date(), decidedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_reject", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: a.number } });
    return { ok: true };
}

/** Vuelve a «propuesta»: si estaba aceptada, borra su asiento. */
export async function reopenAdjustment(tx: Tx, s: Write, fiscalYearId: string, id: string) {
    await editableYear(tx, s, fiscalYearId);
    const a = await findOne(tx, s, fiscalYearId, id);
    if (a.status === "PROPOSED") throw new ConflictError("la corrección ya está propuesta");
    await tx.eeccAdjustment.update({ where: { id }, data: { status: "PROPOSED", journalEntryId: null, decisionNote: null, decidedAt: null, decidedById: null } });
    if (a.journalEntryId) await tx.journalEntry.deleteMany({ where: { id: a.journalEntryId, organizationId: s.organizationId, clientId: s.clientId, sourceKey: adjustmentSourceKey(id) } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_reopen", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: a.number } });
    return { ok: true };
}

/** Borra una propuesta (las resueltas se reabren primero). */
export async function deleteAdjustment(tx: Tx, s: Write, fiscalYearId: string, id: string) {
    await editableYear(tx, s, fiscalYearId);
    const a = await findOne(tx, s, fiscalYearId, id);
    if (a.status !== "PROPOSED") throw new ConflictError("reabrí la corrección antes de borrarla");
    await tx.eeccAdjustment.delete({ where: { id } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.adjustment_delete", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: a.number } });
    return { ok: true };
}
