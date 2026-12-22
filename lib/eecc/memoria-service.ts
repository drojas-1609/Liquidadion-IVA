import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { CAPITAL_KIND_LABEL, LOAN_DIRECTION_LABEL, MINUTE_KIND_LABEL } from "./entity";
import {
    MEMORIA_MODEL, MemoriaInputError, approvalDateInput, computeMemoria, emptyMemoriaTexts, memoriaTextsInput,
    type MemoriaFact, type MemoriaTexts, type MemoriaView,
} from "./memoria";
import { documentRefs, type StatementsPdfInput } from "./statements-pdf";

/**
 * EECC E5b: lectura y guardado de la Memoria. Los hechos relevantes salen de lo
 * registrado en los datos de la entidad (actas, aportes, préstamos de socios y
 * movimientos de capital) con su fecha real; los posteriores al cierre, de los
 * registrados después del cierre.
 */

type Tx = Prisma.TransactionClient;
interface Read { organizationId: string; clientId: string }
interface Write extends Read { profileId: string }

const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Fecha de hoy en la Argentina (AAAA-MM-DD). */
export const todayAr = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export interface MemoriaBase extends StatementsPdfInput {
    fiscalYear: { id: string; number: number | null; startDate: string; endDate: string };
    priorFiscalYearId: string | null;
}

export async function loadMemoria(tx: Tx, s: Read, base: MemoriaBase): Promise<MemoriaView> {
    const fy = base.fiscalYear;
    const [client, corp, row, partners, minutes, contributions, loans, capital, prior] = await Promise.all([
        tx.client.findFirst({ where: { id: s.clientId, organizationId: s.organizationId }, select: { name: true } }),
        tx.clientCorporate.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId }, select: { legalName: true, legalForm: true, mainActivity: true, nonProfit: true } }),
        tx.eeccMemoria.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId, clientId: s.clientId } }),
        tx.clientPartner.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId }, select: { id: true, fullName: true } }),
        tx.clientMinute.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId, heldOn: { gte: new Date(`${fy.startDate}T00:00:00Z`) } }, orderBy: { heldOn: "asc" } }),
        tx.clientContribution.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId }, orderBy: { integratedOn: "asc" } }),
        tx.clientPartnerLoan.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId, date: { gte: new Date(`${fy.startDate}T00:00:00Z`) } }, orderBy: { date: "asc" } }),
        tx.clientCapitalEvent.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId, date: { gte: new Date(`${fy.startDate}T00:00:00Z`) } }, orderBy: { date: "asc" } }),
        base.priorFiscalYearId ? tx.fiscalYear.findFirst({ where: { id: base.priorFiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { startDate: true } }) : Promise.resolve(null),
    ]);
    if (!client) throw new NotFoundError();
    const partner = new Map(partners.map((p) => [p.id, p.fullName]));
    const end = fy.endDate;
    const facts: MemoriaFact[] = [];
    for (const m of minutes) facts.push({ date: iso(m.heldOn), text: `${MINUTE_KIND_LABEL[m.kind as keyof typeof MINUTE_KIND_LABEL] ?? "Acta"}: ${m.topics}`, amount: null, nominal: false });
    for (const c of contributions.filter((x) => iso(x.integratedOn) >= fy.startDate))
        facts.push({ date: iso(c.integratedOn), text: `Aporte irrevocable de ${partner.get(c.partnerId) ?? "un socio"}${c.agreementOn ? `, con acuerdo escrito del ${iso(c.agreementOn).split("-").reverse().join("/")}` : ""}`, amount: c.amount.toFixed(2), nominal: true });
    for (const l of loans)
        facts.push({ date: iso(l.date), text: `Préstamo ${LOAN_DIRECTION_LABEL[l.direction as keyof typeof LOAN_DIRECTION_LABEL]?.toLowerCase() ?? ""}: ${partner.get(l.partnerId) ?? "socio"}${l.interestRate ? `, tasa ${l.interestRate}` : ", sin intereses pactados"}${l.term ? `, plazo ${l.term}` : ""}`, amount: l.amount.toFixed(2), nominal: true });
    for (const e of capital)
        facts.push({ date: iso(e.date), text: `${CAPITAL_KIND_LABEL[e.kind as keyof typeof CAPITAL_KIND_LABEL] ?? "Capital"} de capital: ${e.quantity.toFixed(0)} ${e.shareClass}`, amount: (e.kind === "PAYMENT" ? e.paidInAmount : e.subscribedAmount).toFixed(2), nominal: true });
    facts.sort((a, b) => a.date.localeCompare(b.date));
    const today = todayAr();

    const p = base.paper;
    const eqRow = (key: string) => base.equity.rows.find((r) => r.key === key);
    const closing = eqRow("CLOSING"), opening = eqRow("OPENING_MODIFIED") ?? eqRow("OPENING");
    const cell = (r: typeof closing, k: string) => (r ? (r.cells as Record<string, string>)[k] ?? "0" : "0");
    const contributionsOutstanding = closing ? Number(cell(closing, "CONTRIBUTIONS")) > 0 : false;
    const noteNo = (key: string) => base.notes.notes.find((n) => n.key === key)?.number ?? null;
    const refs = documentRefs(base);
    const texts: MemoriaTexts = row
        ? {
            activityContext: row.activityContext, situationComments: row.situationComments, debtRegularization: row.debtRegularization,
            outlook: row.outlook, lgsPosition: row.lgsPosition, resultProposal: row.resultProposal, feesProposal: row.feesProposal,
            closingText: row.closingText, lgsNoteInEecc: row.lgsNoteInEecc, place: row.place,
        }
        : emptyMemoriaTexts();
    const figures = (prior: boolean) => ({
        currentAssets: (prior ? p.assets.current.priorTotal : p.assets.current.total) ?? "0",
        nonCurrentAssets: (prior ? p.assets.nonCurrent.priorTotal : p.assets.nonCurrent.total) ?? "0",
        assets: (prior ? p.assets.priorTotal : p.assets.total) ?? "0",
        currentLiabilities: (prior ? p.liabilities.current.priorTotal : p.liabilities.current.total) ?? "0",
        nonCurrentLiabilities: (prior ? p.liabilities.nonCurrent.priorTotal : p.liabilities.nonCurrent.total) ?? "0",
        liabilities: (prior ? p.liabilities.priorTotal : p.liabilities.total) ?? "0",
        equity: (prior ? p.equity.prior : p.equity.current) ?? "0",
    });
    return computeMemoria({
        entity: { name: corp?.legalName?.trim() || client.name, legalForm: corp?.legalForm ?? null, mainActivity: corp?.mainActivity ?? null, nonProfit: corp?.nonProfit ?? false },
        fiscalYear: { number: fy.number, startDate: fy.startDate, endDate: end },
        comparative: p.comparative ? { startDate: prior ? iso(prior.startDate) : null, endDate: p.comparative.endDate } : null,
        figures: { ...figures(false), prior: p.comparative ? figures(true) : null },
        er: p.er.map((r) => ({ key: r.key, label: r.label, current: r.current, prior: r.prior, subtotal: r.subtotal })),
        expenses: base.annexes.annex4.rows.map((r) => ({ label: r.label, total: r.total })),
        equityClose: {
            capital: cell(closing, "CAPITAL"), capitalAdj: cell(closing, "CAPITAL_ADJ"), legalReserve: cell(closing, "LEGAL_RESERVE"),
            otherReserves: cell(closing, "OTHER_RESERVES"), retained: cell(closing, "RETAINED"),
        },
        retainedOpening: cell(opening, "RETAINED"),
        documents: { lastNote: refs.lastNote, annexRange: refs.annexRange, synthetic: base.cashFlow.synthetic },
        goingConcernNote: noteNo("GOING_CONCERN"),
        contributionsNote: noteNo("CONTRIBUTIONS"),
        facts: facts.filter((f) => f.date <= end),
        subsequent: facts.filter((f) => f.date > end && f.date <= today),
        pendingCapitalization: contributionsOutstanding
            ? contributions.filter((c) => iso(c.integratedOn) <= end && c.conversionTerms?.trim()).map((c) => ({ date: iso(c.integratedOn), amount: c.amount.toFixed(2), terms: c.conversionTerms! }))
            : [],
        texts,
        approval: { approvedOn: row?.approvedOn ? iso(row.approvedOn) : null, approvedHash: row?.approvedHash ?? null },
    });
}

async function editableYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, status: true, endDate: true } });
    if (!fy) throw new NotFoundError();
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: la Memoria no se puede modificar");
    return fy;
}
const asValidation = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) { if (e instanceof MemoriaInputError) throw new ValidationError(e.message, e.field); throw e; }
};

/** Guarda los textos de la administración (y el lugar y la decisión del contador). */
export async function saveMemoria(tx: Tx, s: Write, fiscalYearId: string, raw: unknown) {
    await editableYear(tx, s, fiscalYearId);
    const texts = asValidation(() => memoriaTextsInput(raw));
    const fields = Object.keys(texts);
    if (!fields.length) throw new ValidationError("No hay cambios para guardar.", "texts");
    await tx.eeccMemoria.upsert({
        where: { fiscalYearId_organizationId: { fiscalYearId, organizationId: s.organizationId } },
        create: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, templateVersion: MEMORIA_MODEL.version, updatedById: s.profileId, ...texts },
        update: { templateVersion: MEMORIA_MODEL.version, updatedById: s.profileId, ...texts },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.memoria_save", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { fields } });
    return { ok: true };
}

/**
 * Registra la aprobación de la administración con su fecha real. Exige que no
 * falte nada obligatorio y guarda la huella del texto aprobado.
 */
export async function approveMemoria(tx: Tx, s: Write, fiscalYearId: string, raw: unknown, view: MemoriaView) {
    const fy = await editableYear(tx, s, fiscalYearId);
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const approvedOn = asValidation(() => approvalDateInput(b.approvedOn, iso(fy.endDate), todayAr()));
    if (view.missing.length) throw new ConflictError(`Falta completar: ${view.missing.join("; ")}.`);
    const row = await tx.eeccMemoria.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { fiscalYearId: true } });
    if (!row) throw new ConflictError("Guardá primero los textos de la Memoria.");
    await tx.eeccMemoria.update({
        where: { fiscalYearId_organizationId: { fiscalYearId, organizationId: s.organizationId } },
        data: { approvedOn: new Date(`${approvedOn}T00:00:00Z`), approvedAt: new Date(), approvedById: s.profileId, approvedHash: view.hash },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.memoria_approve", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { approvedOn, revoked: false } });
    return { ok: true };
}

/** Deja sin efecto la aprobación registrada (por ejemplo, para corregir el texto). */
export async function unapproveMemoria(tx: Tx, s: Write, fiscalYearId: string) {
    await editableYear(tx, s, fiscalYearId);
    const r = await tx.eeccMemoria.updateMany({
        where: { fiscalYearId, organizationId: s.organizationId, clientId: s.clientId, approvedOn: { not: null } },
        data: { approvedOn: null, approvedAt: null, approvedById: null, approvedHash: null },
    });
    if (r.count === 0) throw new ConflictError("La Memoria no tiene una aprobación registrada.");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.memoria_approve", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { approvedOn: null, revoked: true } });
    return { ok: true };
}
