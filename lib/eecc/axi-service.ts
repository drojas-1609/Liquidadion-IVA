import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D } from "../decimal";
import { saveJournalEntry } from "../accounting/journal-service";
import { openingSourceKey } from "../accounting/opening";
import type { DraftEntry } from "../accounting/journal";
import { axiCanonical, computeAxi, parseTolerance, serializeAxi, suggestRecpamAccount, type AxiAccount, type AxiInput, type AxiLine, type AxiPaper } from "./axi";
import type { EspGroup, ErGroup, ExpenseNature } from "./catalog";
import { depreciationOriginLines } from "./fixed-assets-service";
import { inventoryCurrentValueAccounts } from "./inventory-service";
import { investmentCurrentValueAccounts } from "./investments-service";

/**
 * Ajuste por inflación del ejercicio (etapa EECC E2b): arma el papel de trabajo
 * con lib/eecc/axi.ts, lo guarda por ejercicio y registra el asiento propuesto
 * en el libro ajustado (borrador: se reemplaza al recalcular mientras el
 * ejercicio esté abierto o en cierre; E5 lo congela al emitir).
 *
 * Libro ajustado = apertura ajustada + movimientos del libro histórico del
 * ejercicio (salvo la apertura histórica) + este asiento.
 */

type Tx = Prisma.TransactionClient;
export interface AxiScope { organizationId: string; clientId: string; profileId: string }

export const axiSourceKey = (fiscalYearId: string) => `AXI:${fiscalYearId}`;
const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function findYear(tx: Tx, s: Omit<AxiScope, "profileId">, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({
        where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, name: true, startDate: true, endDate: true, status: true, recpamTolerance: true },
    });
    if (!fy) throw new NotFoundError();
    return fy;
}

async function openingAmounts(tx: Tx, s: Omit<AxiScope, "profileId">, fiscalYearId: string, ledger: "HISTORIC" | "ADJUSTED") {
    const e = await tx.journalEntry.findFirst({
        where: { organizationId: s.organizationId, clientId: s.clientId, sourceKey: openingSourceKey(fiscalYearId, ledger) },
        select: { lines: { select: { accountId: true, debit: true, credit: true } } },
    });
    return e ? e.lines.map((l) => ({ accountId: l.accountId, amount: D(l.debit).sub(D(l.credit)) })) : null;
}

/** Junta los datos del ejercicio que necesita el cálculo. `recpamAccountId` undefined: el elegido antes o el sugerido. */
export async function loadAxiInput(tx: Tx, s: Omit<AxiScope, "profileId">, fiscalYearId: string, recpamAccountId?: string | null) {
    const fy = await findYear(tx, s, fiscalYearId);
    const [plan, adjusted, historic, entries, indices, previous] = await Promise.all([
        tx.chartAccount.findMany({
            where: { organizationId: s.organizationId, clientId: s.clientId },
            select: { id: true, code: true, name: true, imputable: true, eeccEspGroup: true, eeccMonetary: true, eeccErGroup: true, eeccExpenseNature: true },
        }),
        openingAmounts(tx, s, fiscalYearId, "ADJUSTED"),
        openingAmounts(tx, s, fiscalYearId, "HISTORIC"),
        tx.journalEntry.findMany({
            where: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: fy.startDate, lte: fy.endDate } },
            select: { id: true, date: true, lines: { select: { accountId: true, debit: true, credit: true } } },
        }),
        tx.facpceIndex.findMany({ select: { month: true, value: true } }),
        tx.eeccAxiRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { recpamAccountId: true } }),
    ]);
    const accounts: AxiAccount[] = plan.map((a) => ({
        id: a.id, code: a.code, name: a.name, imputable: a.imputable,
        espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, monetary: a.eeccMonetary,
        erGroup: (a.eeccErGroup as ErGroup | null) ?? null, expenseNature: (a.eeccExpenseNature as ExpenseNature | null) ?? null,
    }));
    let lines: AxiLine[] = entries.flatMap((e) => e.lines.map((l) => ({ entryId: e.id, date: iso(e.date), accountId: l.accountId, amount: D(l.debit).sub(D(l.credit)) })));
    // Amortizaciones y bajas registradas desde el registro de bienes: por el mes de alta de cada bien (E3a).
    const depr = await depreciationOriginLines(tx, s, fiscalYearId, lines);
    if (depr) {
        const date = iso(fy.endDate);
        lines = [...lines.filter((l) => l.entryId !== depr.entryId), ...depr.lines.map((l) => ({ entryId: depr.entryId, date, accountId: l.accountId, amount: l.amount, originMonth: l.originMonth }))];
    }
    // Bienes de cambio a valor corriente del recuento registrado (E3b): no se reexpresan y la diferencia va al costo.
    // Inversiones a la cotización de cierre registrada (E3c): ídem, contra el resultado por tenencia.
    const currentValueAccounts = [
        ...(await inventoryCurrentValueAccounts(tx, s, fiscalYearId, lines)),
        ...(await investmentCurrentValueAccounts(tx, s, fiscalYearId, lines)),
    ];
    const chosen = recpamAccountId !== undefined ? recpamAccountId : previous?.recpamAccountId ?? suggestRecpamAccount(accounts);
    const input: AxiInput = {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts, lines,
        adjustedOpening: adjusted ?? [],
        historicOpening: historic ?? [],
        openingStatus: adjusted ? "PRESENT" : historic ? "MISSING" : "NONE",
        indices: new Map(indices.map((i) => [i.month, D(i.value)])),
        recpamAccountId: chosen ?? null,
        tolerance: D(fy.recpamTolerance),
        currentValueAccounts,
    };
    return { fy, input, accounts };
}

const fingerprintOf = (input: AxiInput, result: ReturnType<typeof computeAxi>) =>
    createHash("sha256").update(axiCanonical(input, result)).digest("hex");

function assertEditable(status: string) {
    if (!EDITABLE.includes(status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: el ajuste no se puede modificar");
}

/** Vista del ajuste: un cálculo al día y el papel guardado (con aviso si quedó viejo). */
export async function loadAxi(tx: Tx, s: Omit<AxiScope, "profileId">, fiscalYearId: string) {
    const { fy, input, accounts } = await loadAxiInput(tx, s, fiscalYearId);
    const result = computeAxi(input);
    const fingerprint = fingerprintOf(input, result);
    const run = await tx.eeccAxiRun.findFirst({
        where: { fiscalYearId, organizationId: s.organizationId },
        select: { status: true, fingerprint: true, paper: true, justification: true, justifiedAt: true, computedAt: true, postedAt: true, entry: { select: { number: true } } },
    });
    return {
        fiscalYear: { id: fy.id, name: fy.name, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status, recpamTolerance: D(fy.recpamTolerance).toFixed(2) },
        editable: EDITABLE.includes(fy.status),
        recpamAccountId: input.recpamAccountId,
        resultAccounts: accounts.filter((a) => a.imputable && a.espGroup === "RESULT").map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })).sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true })),
        accountLabels: Object.fromEntries(accounts.map((a) => [a.id, `${a.code} ${a.name}`])),
        current: serializeAxi(result),
        saved: run ? {
            status: run.status, paper: run.paper as unknown as AxiPaper, stale: run.fingerprint !== fingerprint,
            justification: run.justification, justifiedAt: run.justifiedAt?.toISOString() ?? null,
            computedAt: run.computedAt.toISOString(), postedAt: run.postedAt?.toISOString() ?? null, entryNumber: run.entry?.number ?? null,
        } : null,
    };
}
export type AxiView = Awaited<ReturnType<typeof loadAxi>>;

/** Calcula y guarda el papel de trabajo. Un asiento ya registrado queda hasta que se registre el nuevo. */
export async function computeAndSaveAxi(tx: Tx, s: AxiScope, fiscalYearId: string, raw: unknown) {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    let recpam: string | null | undefined;
    if ("recpamAccountId" in b) {
        if (b.recpamAccountId !== null && (typeof b.recpamAccountId !== "string" || b.recpamAccountId.length > 40)) throw new ValidationError("cuenta del RECPAM inválida", "recpamAccountId");
        recpam = b.recpamAccountId as string | null;
    }
    const { fy, input } = await loadAxiInput(tx, s, fiscalYearId, recpam);
    assertEditable(fy.status);
    const result = computeAxi(input);
    const fingerprint = fingerprintOf(input, result);
    const prev = await tx.eeccAxiRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true, status: true } });
    // La justificación vale para el cálculo que se justificó: si los datos cambian, se pide de nuevo.
    const same = prev?.fingerprint === fingerprint;
    const data = {
        fingerprint, closeMonth: result.closeMonth, blocked: result.blocked, paper: serializeAxi(result) as unknown as Prisma.InputJsonValue,
        recpamAccountId: input.recpamAccountId, recpamResidual: result.recpam.residual, recpamByMonetary: result.recpam.byMonetaryItems,
        recpamDifference: result.recpam.difference, tolerance: result.recpam.tolerance,
        computedAt: new Date(), computedById: s.profileId,
        ...(same ? {} : { justification: null, justifiedAt: null, justifiedById: null }),
    };
    if (prev) await tx.eeccAxiRun.update({ where: { id: prev.id }, data });
    else await tx.eeccAxiRun.create({ data: { ...data, organizationId: s.organizationId, fiscalYearId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.axi_compute", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { blocked: result.blocked, withinTolerance: result.recpam.withinTolerance } });
    return { blocked: result.blocked, postedOutdated: prev?.status === "POSTED" && !same };
}

/** Tolerancia del RECPAM del ejercicio. */
export async function saveRecpamTolerance(tx: Tx, s: AxiScope, fiscalYearId: string, raw: unknown) {
    const t = parseTolerance(raw);
    if (t === null) throw new ValidationError("Escribí un importe mayor o igual a cero, con hasta dos decimales.", "tolerance");
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const w = await tx.fiscalYear.updateMany({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId, status: { in: EDITABLE } }, data: { recpamTolerance: t } });
    if (w.count === 0) throw new ConflictError("el ejercicio ya está cerrado o emitido");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.axi_tolerance", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { tolerance: t.toFixed(2) };
}

/** Justificación de la diferencia del RECPAM (sólo si supera la tolerancia del cálculo guardado). */
export async function justifyAxi(tx: Tx, s: AxiScope, fiscalYearId: string, raw: unknown) {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (text.length < 10 || text.length > 2000) throw new ValidationError("Explicá la diferencia (entre 10 y 2000 caracteres).", "justification");
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccAxiRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, recpamDifference: true, tolerance: true } });
    if (!run) throw new ConflictError("primero calculá el ajuste");
    if (D(run.recpamDifference).lte(D(run.tolerance))) throw new ValidationError("La diferencia está dentro de la tolerancia: no hace falta justificarla.", "justification");
    await tx.eeccAxiRun.update({ where: { id: run.id }, data: { justification: text, justifiedAt: new Date(), justifiedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.axi_justify", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

/**
 * Registra el asiento propuesto en el libro ajustado (o lo reemplaza, con su
 * número). Exige el papel guardado al día, sin bloqueos y con la diferencia del
 * RECPAM dentro de la tolerancia o justificada.
 */
export async function postAxi(tx: Tx, s: AxiScope, fiscalYearId: string) {
    const { fy, input } = await loadAxiInput(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccAxiRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true, justification: true } });
    if (!run) throw new ConflictError("primero calculá el ajuste");
    const result = computeAxi(input);
    if (fingerprintOf(input, result) !== run.fingerprint) throw new ConflictError("los datos del ejercicio cambiaron desde el cálculo: recalculá el ajuste antes de registrarlo");
    if (result.blocked) throw new ConflictError("el ajuste tiene observaciones que bloquean el asiento");
    if (!result.recpam.withinTolerance && !run.justification) throw new ConflictError("la diferencia del RECPAM supera la tolerancia: justificala antes de registrar el asiento");
    if (result.entryLines.length === 0) throw new ConflictError("no hay importes para ajustar");
    const draft: DraftEntry = {
        kind: "AXI", date: input.fiscalYear.endDate,
        description: `Ajuste por inflación (RT 54) · ${fy.name}`.slice(0, 200),
        lines: result.entryLines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, memo: l.memo })),
    };
    const entry = await saveJournalEntry(tx, s, draft, { periodId: null, sourceKey: axiSourceKey(fiscalYearId), ledger: "ADJUSTED", fiscalYearId });
    await tx.eeccAxiRun.update({ where: { id: run.id }, data: { status: "POSTED", entryId: entry.id, postedAt: new Date(), postedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.axi_post", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: entry.number, replaced: entry.replaced } });
    return { entryNumber: entry.number, replaced: entry.replaced };
}

/** Quita el asiento registrado; el papel queda como propuesto. */
export async function unpostAxi(tx: Tx, s: AxiScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccAxiRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (!run?.entryId) throw new ConflictError("el ajuste no tiene asiento registrado");
    await tx.eeccAxiRun.update({ where: { id: run.id }, data: { status: "PROPOSED", entryId: null, postedAt: null, postedById: null } });
    await tx.journalEntry.deleteMany({ where: { id: run.entryId, organizationId: s.organizationId, clientId: s.clientId, sourceKey: axiSourceKey(fiscalYearId) } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.axi_unpost", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}
