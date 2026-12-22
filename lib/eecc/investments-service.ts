import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D, ZERO } from "../decimal";
import { saveJournalEntry } from "../accounting/journal-service";
import type { DraftEntry } from "../accounting/journal";
import { INVESTMENT_KIND_LABEL, computeInvestments, investmentsCanonical, investmentValue, parseInvestmentsSheet, serializeInvestments, suggestResultAccount, type InvestmentKind, type InvtAccount, type InvtInput, type InvtItem, type InvtPaper, type InvtSheetIssue } from "./investments";
import type { ErGroup, EspGroup } from "./catalog";

/**
 * Inversiones al cierre (etapa EECC E3c): tenencia importada desde la planilla
 * del cliente con la cotización de cierre, papel de trabajo y asiento de
 * valuación contra resultados financieros y por tenencia en el libro histórico.
 * El AXI deja las no monetarias a valor corriente y traslada la reexpresión al
 * mismo resultado (investmentCurrentValueAccounts).
 */

type Tx = Prisma.TransactionClient;
export interface InvtScope { organizationId: string; clientId: string; profileId: string }
type Read = Omit<InvtScope, "profileId">;

export const investmentSourceKey = (fiscalYearId: string) => `INVT:${fiscalYearId}`;
const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function findYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, name: true, startDate: true, endDate: true, status: true } });
    if (!fy) throw new NotFoundError();
    return fy;
}
function assertEditable(status: string) {
    if (!EDITABLE.includes(status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: las inversiones no se pueden modificar");
}

async function planAccounts(tx: Tx, s: Read) {
    const plan = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, code: true, name: true, imputable: true, legacyCode: true, eeccEspGroup: true, eeccMonetary: true, eeccErGroup: true },
    });
    const accounts: InvtAccount[] = plan.map((a) => ({ id: a.id, code: a.code, name: a.name, imputable: a.imputable, espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, monetary: a.eeccMonetary, erGroup: (a.eeccErGroup as ErGroup | null) ?? null }));
    return { plan, accounts };
}

const ITEM_SELECT = { accountId: true, position: true, kind: true, description: true, currency: true, quantity: true, unitPrice: true, exchangeRate: true, maturityDate: true } as const;
type ItemRow = Prisma.EeccInvestmentItemGetPayload<{ select: typeof ITEM_SELECT }>;
const toItem = (i: ItemRow): InvtItem => ({
    accountId: i.accountId, position: i.position, kind: i.kind as InvestmentKind, description: i.description, currency: i.currency,
    quantity: D(i.quantity), unitPrice: D(i.unitPrice), exchangeRate: i.exchangeRate === null ? null : D(i.exchangeRate), maturityDate: i.maturityDate ? iso(i.maturityDate) : null,
});

/** Datos del cálculo. `resultAccountId` undefined: la elegida antes o la sugerida. */
export async function loadInvtInput(tx: Tx, s: Read, fiscalYearId: string, resultAccountId?: string | null) {
    const fy = await findYear(tx, s, fiscalYearId);
    const [{ plan, accounts }, items, run, balances] = await Promise.all([
        planAccounts(tx, s),
        tx.eeccInvestmentItem.findMany({ where: { fiscalYearId, organizationId: s.organizationId }, select: ITEM_SELECT, orderBy: { position: "asc" } }),
        tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, resultAccountId: true } }),
        tx.journalLine.groupBy({
            by: ["accountId"],
            where: {
                organizationId: s.organizationId,
                entry: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", date: { gte: fy.startDate, lte: fy.endDate }, OR: [{ sourceKey: null }, { sourceKey: { not: investmentSourceKey(fiscalYearId) } }] },
            },
            _sum: { debit: true, credit: true },
        }),
    ]);
    const chosen = resultAccountId !== undefined ? resultAccountId : run?.resultAccountId ?? suggestResultAccount(accounts);
    const input: InvtInput = {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        items: items.map(toItem),
        accounts,
        ledgerBalances: new Map(balances.map((b) => [b.accountId, D(b._sum.debit ?? ZERO).sub(D(b._sum.credit ?? ZERO))])),
        resultAccountId: chosen ?? null,
    };
    return { fy, input, accounts, plan, hasRun: !!run };
}

const fingerprintOf = (input: InvtInput, result: ReturnType<typeof computeInvestments>) =>
    createHash("sha256").update(investmentsCanonical(input, result)).digest("hex");

const sortLabel = <T extends { label: string }>(xs: T[]) => xs.sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true }));

/** Vista del ejercicio: tenencia, cálculo al día y papel guardado (con aviso si quedó viejo). */
export async function loadInvestments(tx: Tx, s: Read, fiscalYearId: string) {
    const { fy, input, accounts } = await loadInvtInput(tx, s, fiscalYearId);
    const result = computeInvestments(input);
    const fingerprint = fingerprintOf(input, result);
    const run = await tx.eeccInvestmentRun.findFirst({
        where: { fiscalYearId, organizationId: s.organizationId },
        select: { sourceName: true, importedAt: true, status: true, fingerprint: true, paper: true, computedAt: true, postedAt: true, entry: { select: { number: true } } },
    });
    const imputable = accounts.filter((a) => a.imputable);
    return {
        fiscalYear: { id: fy.id, name: fy.name, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status },
        editable: EDITABLE.includes(fy.status),
        resultAccountId: input.resultAccountId,
        investmentAccounts: sortLabel(imputable.filter((a) => a.espGroup === "INVESTMENTS").map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))),
        resultAccounts: sortLabel(imputable.filter((a) => a.espGroup === "RESULT").map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))),
        accountLabels: Object.fromEntries(accounts.map((a) => [a.id, `${a.code} ${a.name}`])),
        items: input.items.map((i) => ({ ...i, quantity: i.quantity.toString(), unitPrice: i.unitPrice.toString(), exchangeRate: i.exchangeRate?.toString() ?? null, value: investmentValue(i).toFixed(2), kindLabel: INVESTMENT_KIND_LABEL[i.kind] ?? i.kind })),
        source: run ? { name: run.sourceName, importedAt: run.importedAt.toISOString() } : null,
        current: serializeInvestments(result),
        saved: run?.fingerprint && run.paper && run.computedAt ? {
            status: run.status, paper: run.paper as unknown as InvtPaper, stale: run.fingerprint !== fingerprint,
            computedAt: run.computedAt.toISOString(), postedAt: run.postedAt?.toISOString() ?? null, entryNumber: run.entry?.number ?? null,
        } : null,
    };
}
export type InvestmentsView = Awaited<ReturnType<typeof loadInvestments>>;

/**
 * Reemplaza la tenencia del ejercicio con las filas de la planilla. Con errores
 * no graba nada y devuelve las observaciones. Un asiento ya registrado queda
 * hasta recalcular y volver a registrarlo.
 */
export async function importInvestments(tx: Tx, s: InvtScope, fiscalYearId: string, file: { rows: readonly (readonly unknown[])[]; name: string; sha256: string; defaultAccountId: string | null }): Promise<{ ok: boolean; items: number; issues: InvtSheetIssue[] }> {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const { plan, accounts } = await planAccounts(tx, s);
    if (file.defaultAccountId !== null && !accounts.some((a) => a.id === file.defaultAccountId && a.imputable)) throw new ValidationError("Elegí una cuenta imputable del plan del cliente.", "defaultAccountId");
    const parsed = parseInvestmentsSheet(file.rows, plan, file.defaultAccountId);
    const issues = parsed.issues.slice(0, 50);
    if (parsed.issues.some((i) => i.level === "ERROR")) return { ok: false, items: 0, issues };
    await tx.eeccInvestmentItem.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId } });
    await tx.eeccInvestmentItem.createMany({
        data: parsed.items.map((i) => ({
            organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, accountId: i.accountId, position: i.position, kind: i.kind, description: i.description, currency: i.currency,
            quantity: i.quantity, unitPrice: i.unitPrice, exchangeRate: i.exchangeRate, maturityDate: i.maturityDate ? new Date(`${i.maturityDate}T00:00:00.000Z`) : null,
        })),
    });
    const source = { sourceName: file.name.slice(0, 200) || "planilla", sourceSha256: file.sha256, importedAt: new Date(), importedById: s.profileId };
    const prev = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true } });
    if (prev) await tx.eeccInvestmentRun.update({ where: { id: prev.id }, data: source });
    else await tx.eeccInvestmentRun.create({ data: { ...source, organizationId: s.organizationId, clientId: s.clientId, fiscalYearId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.investment_import", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { items: parsed.items.length } });
    return { ok: true, items: parsed.items.length, issues };
}

/** Borra la tenencia y el papel (sólo sin asiento registrado). */
export async function clearInvestments(tx: Tx, s: InvtScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (run?.entryId) throw new ConflictError("las inversiones tienen el asiento registrado: quitalo antes de borrar la planilla");
    await tx.eeccInvestmentItem.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId } });
    if (run) await tx.eeccInvestmentRun.deleteMany({ where: { id: run.id, organizationId: s.organizationId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.investment_clear", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

export async function computeAndSaveInvestments(tx: Tx, s: InvtScope, fiscalYearId: string, raw: unknown) {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    let chosen: string | null | undefined;
    if ("resultAccountId" in b) {
        if (b.resultAccountId !== null && (typeof b.resultAccountId !== "string" || b.resultAccountId.length > 40)) throw new ValidationError("cuenta del resultado inválida", "resultAccountId");
        chosen = b.resultAccountId as string | null;
    }
    const { fy, input } = await loadInvtInput(tx, s, fiscalYearId, chosen);
    assertEditable(fy.status);
    const run = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true, status: true } });
    if (!run) throw new ConflictError("primero importá la planilla de inversiones");
    // La cuenta del resultado tiene que ser del plan del cliente (la FK sola no lo garantiza).
    if (input.resultAccountId && !input.accounts.some((a) => a.id === input.resultAccountId)) throw new ValidationError("Elegí una cuenta del plan del cliente.", "resultAccountId");
    const result = computeInvestments(input);
    const fingerprint = fingerprintOf(input, result);
    await tx.eeccInvestmentRun.update({
        where: { id: run.id },
        data: { resultAccountId: input.resultAccountId, fingerprint, blocked: result.blocked, paper: serializeInvestments(result) as unknown as Prisma.InputJsonValue, computedAt: new Date(), computedById: s.profileId },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.investment_compute", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { blocked: result.blocked } });
    return { blocked: result.blocked, postedOutdated: run.status === "POSTED" && run.fingerprint !== fingerprint };
}

/** Registra (o reemplaza, con su número) el asiento del papel guardado, si está al día y sin bloqueos. */
export async function postInvestments(tx: Tx, s: InvtScope, fiscalYearId: string) {
    const { fy, input } = await loadInvtInput(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true } });
    if (!run?.fingerprint) throw new ConflictError("primero calculá las inversiones");
    const result = computeInvestments(input);
    if (fingerprintOf(input, result) !== run.fingerprint) throw new ConflictError("la planilla o el mayor cambiaron desde el cálculo: recalculá antes de registrar el asiento");
    if (result.blocked) throw new ConflictError("el cálculo tiene observaciones que bloquean el asiento");
    if (result.entryLines.length === 0) throw new ConflictError("la valuación coincide con el mayor: no hay asiento para registrar");
    const draft: DraftEntry = {
        kind: "INVESTMENT", date: input.fiscalYear.endDate,
        description: `Valuación de inversiones a la cotización de cierre · ${fy.name}`.slice(0, 200),
        lines: result.entryLines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, memo: l.memo })),
    };
    const entry = await saveJournalEntry(tx, s, draft, { periodId: null, sourceKey: investmentSourceKey(fiscalYearId), ledger: "HISTORIC", fiscalYearId });
    await tx.eeccInvestmentRun.update({ where: { id: run.id }, data: { status: "POSTED", entryId: entry.id, postedAt: new Date(), postedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.investment_post", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: entry.number, replaced: entry.replaced } });
    return { entryNumber: entry.number, replaced: entry.replaced };
}

export async function unpostInvestments(tx: Tx, s: InvtScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (!run?.entryId) throw new ConflictError("las inversiones no tienen asiento registrado");
    await tx.eeccInvestmentRun.update({ where: { id: run.id }, data: { status: "PROPOSED", entryId: null, postedAt: null, postedById: null } });
    await tx.journalEntry.deleteMany({ where: { id: run.entryId, organizationId: s.organizationId, clientId: s.clientId, sourceKey: investmentSourceKey(fiscalYearId) } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.investment_unpost", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

/**
 * Inversiones no monetarias a valor corriente para el AXI (RT 54 ¶187), con el
 * resultado por tenencia como contrapartida. Sólo si el asiento del libro
 * coincide, cuenta por cuenta, con el papel registrado (si no, [] y el AXI
 * reexpresa como siempre). Las monetarias (plazos fijos) las descarta el AXI.
 */
export async function investmentCurrentValueAccounts(tx: Tx, s: Read, fiscalYearId: string, lines: readonly { entryId: string; accountId: string; amount: Prisma.Decimal }[]) {
    const run = await tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId, status: "POSTED" }, select: { entryId: true, paper: true } });
    if (!run?.entryId || !run.paper) return [];
    const paper = run.paper as unknown as InvtPaper;
    if (!paper.result.accountId) return [];
    const fromEntry = new Map<string, Prisma.Decimal>();
    for (const l of lines) if (l.entryId === run.entryId) fromEntry.set(l.accountId, (fromEntry.get(l.accountId) ?? ZERO).add(l.amount));
    const fromPaper = new Map<string, Prisma.Decimal>();
    for (const l of paper.entryLines) fromPaper.set(l.accountId, (fromPaper.get(l.accountId) ?? ZERO).add(D(l.debit).sub(D(l.credit))));
    const keys = new Set([...fromEntry.keys(), ...fromPaper.keys()]);
    if (fromEntry.size === 0) return [];
    for (const k of keys) if (!(fromEntry.get(k) ?? ZERO).equals(fromPaper.get(k) ?? ZERO)) return [];
    const result = paper.result.accountId;
    return paper.rows.map((r) => ({ accountId: r.accountId, counterpartAccountId: result, kind: "INVESTMENT" as const }));
}
