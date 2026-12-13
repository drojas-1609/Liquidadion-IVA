import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D, ZERO } from "../decimal";
import { saveJournalEntry } from "../accounting/journal-service";
import type { DraftEntry } from "../accounting/journal";
import { computeInventory, inventoryCanonical, itemValue, parseInventorySheet, serializeInventory, suggestCmvAccount, type InvAccount, type InvInput, type InvItem, type InvPaper, type SheetIssue } from "./inventory";
import type { ErGroup, EspGroup } from "./catalog";

/**
 * Bienes de cambio al cierre (etapa EECC E3b): recuento importado desde la
 * planilla del cliente, papel de trabajo y asiento de existencia final contra el
 * costo (CMV por diferencia) en el libro histórico. El AXI deja esas cuentas a
 * valor corriente y traslada la reexpresión al costo (inventoryCurrentValueAccounts).
 */

type Tx = Prisma.TransactionClient;
export interface InvScope { organizationId: string; clientId: string; profileId: string }
type Read = Omit<InvScope, "profileId">;

export const inventorySourceKey = (fiscalYearId: string) => `INV:${fiscalYearId}`;
const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function findYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, name: true, startDate: true, endDate: true, status: true } });
    if (!fy) throw new NotFoundError();
    return fy;
}
function assertEditable(status: string) {
    if (!EDITABLE.includes(status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: el inventario no se puede modificar");
}

async function planAccounts(tx: Tx, s: Read) {
    const plan = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, code: true, name: true, imputable: true, legacyCode: true, eeccEspGroup: true, eeccMonetary: true, eeccErGroup: true },
    });
    const accounts: InvAccount[] = plan.map((a) => ({ id: a.id, code: a.code, name: a.name, imputable: a.imputable, espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, monetary: a.eeccMonetary, erGroup: (a.eeccErGroup as ErGroup | null) ?? null }));
    return { plan, accounts };
}

const ITEM_SELECT = { accountId: true, position: true, code: true, description: true, unit: true, quantity: true, unitCost: true, lastPurchaseDate: true } as const;
type ItemRow = Prisma.EeccInventoryItemGetPayload<{ select: typeof ITEM_SELECT }>;
const toItem = (i: ItemRow): InvItem => ({ accountId: i.accountId, position: i.position, code: i.code, description: i.description, unit: i.unit, quantity: D(i.quantity), unitCost: D(i.unitCost), lastPurchaseDate: i.lastPurchaseDate ? iso(i.lastPurchaseDate) : null });

/** Datos del cálculo. `cmvAccountId` undefined: la elegida antes o la sugerida. */
export async function loadInvInput(tx: Tx, s: Read, fiscalYearId: string, cmvAccountId?: string | null) {
    const fy = await findYear(tx, s, fiscalYearId);
    const [{ plan, accounts }, items, run, balances] = await Promise.all([
        planAccounts(tx, s),
        tx.eeccInventoryItem.findMany({ where: { fiscalYearId, organizationId: s.organizationId }, select: ITEM_SELECT, orderBy: { position: "asc" } }),
        tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, cmvAccountId: true } }),
        tx.journalLine.groupBy({
            by: ["accountId"],
            where: {
                organizationId: s.organizationId,
                entry: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", date: { gte: fy.startDate, lte: fy.endDate }, OR: [{ sourceKey: null }, { sourceKey: { not: inventorySourceKey(fiscalYearId) } }] },
            },
            _sum: { debit: true, credit: true },
        }),
    ]);
    const chosen = cmvAccountId !== undefined ? cmvAccountId : run?.cmvAccountId ?? suggestCmvAccount(accounts);
    const input: InvInput = {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        items: items.map(toItem),
        accounts,
        ledgerBalances: new Map(balances.map((b) => [b.accountId, D(b._sum.debit ?? ZERO).sub(D(b._sum.credit ?? ZERO))])),
        cmvAccountId: chosen ?? null,
    };
    return { fy, input, accounts, plan, hasRun: !!run };
}

const fingerprintOf = (input: InvInput, result: ReturnType<typeof computeInventory>) =>
    createHash("sha256").update(inventoryCanonical(input, result)).digest("hex");

const sortLabel = <T extends { label: string }>(xs: T[]) => xs.sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true }));

/** Vista del ejercicio: recuento, cálculo al día y papel guardado (con aviso si quedó viejo). */
export async function loadInventory(tx: Tx, s: Read, fiscalYearId: string) {
    const { fy, input, accounts } = await loadInvInput(tx, s, fiscalYearId);
    const result = computeInventory(input);
    const fingerprint = fingerprintOf(input, result);
    const run = await tx.eeccInventoryRun.findFirst({
        where: { fiscalYearId, organizationId: s.organizationId },
        select: { sourceName: true, importedAt: true, status: true, fingerprint: true, paper: true, computedAt: true, postedAt: true, entry: { select: { number: true } } },
    });
    const imputable = accounts.filter((a) => a.imputable);
    return {
        fiscalYear: { id: fy.id, name: fy.name, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status },
        editable: EDITABLE.includes(fy.status),
        cmvAccountId: input.cmvAccountId,
        inventoryAccounts: sortLabel(imputable.filter((a) => a.espGroup === "INVENTORIES").map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))),
        resultAccounts: sortLabel(imputable.filter((a) => a.espGroup === "RESULT").map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))),
        accountLabels: Object.fromEntries(accounts.map((a) => [a.id, `${a.code} ${a.name}`])),
        items: input.items.map((i) => ({ ...i, quantity: i.quantity.toString(), unitCost: i.unitCost.toString(), value: itemValue(i).toFixed(2) })),
        source: run ? { name: run.sourceName, importedAt: run.importedAt.toISOString() } : null,
        current: serializeInventory(result),
        saved: run?.fingerprint && run.paper && run.computedAt ? {
            status: run.status, paper: run.paper as unknown as InvPaper, stale: run.fingerprint !== fingerprint,
            computedAt: run.computedAt.toISOString(), postedAt: run.postedAt?.toISOString() ?? null, entryNumber: run.entry?.number ?? null,
        } : null,
    };
}
export type InventoryView = Awaited<ReturnType<typeof loadInventory>>;

/**
 * Reemplaza el recuento del ejercicio con las filas de la planilla. Con errores
 * no graba nada y devuelve las observaciones. Un asiento ya registrado queda
 * hasta recalcular y volver a registrarlo.
 */
export async function importInventory(tx: Tx, s: InvScope, fiscalYearId: string, file: { rows: readonly (readonly unknown[])[]; name: string; sha256: string; defaultAccountId: string | null }): Promise<{ ok: boolean; items: number; issues: SheetIssue[] }> {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const { plan, accounts } = await planAccounts(tx, s);
    if (file.defaultAccountId !== null && !accounts.some((a) => a.id === file.defaultAccountId && a.imputable)) throw new ValidationError("Elegí una cuenta imputable del plan del cliente.", "defaultAccountId");
    const parsed = parseInventorySheet(file.rows, plan, file.defaultAccountId);
    const issues = parsed.issues.slice(0, 50);
    if (parsed.issues.some((i) => i.level === "ERROR")) return { ok: false, items: 0, issues };
    await tx.eeccInventoryItem.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId } });
    await tx.eeccInventoryItem.createMany({
        data: parsed.items.map((i) => ({
            organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, accountId: i.accountId, position: i.position, code: i.code, description: i.description, unit: i.unit,
            quantity: i.quantity, unitCost: i.unitCost, lastPurchaseDate: i.lastPurchaseDate ? new Date(`${i.lastPurchaseDate}T00:00:00.000Z`) : null,
        })),
    });
    const source = { sourceName: file.name.slice(0, 200) || "planilla", sourceSha256: file.sha256, importedAt: new Date(), importedById: s.profileId };
    const prev = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true } });
    if (prev) await tx.eeccInventoryRun.update({ where: { id: prev.id }, data: source });
    else await tx.eeccInventoryRun.create({ data: { ...source, organizationId: s.organizationId, clientId: s.clientId, fiscalYearId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.inventory_import", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { items: parsed.items.length } });
    return { ok: true, items: parsed.items.length, issues };
}

/** Borra el recuento y el papel (sólo sin asiento registrado). */
export async function clearInventory(tx: Tx, s: InvScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (run?.entryId) throw new ConflictError("el inventario tiene el asiento registrado: quitalo antes de borrar el recuento");
    await tx.eeccInventoryItem.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId } });
    if (run) await tx.eeccInventoryRun.deleteMany({ where: { id: run.id, organizationId: s.organizationId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.inventory_clear", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

export async function computeAndSaveInventory(tx: Tx, s: InvScope, fiscalYearId: string, raw: unknown) {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    let cmv: string | null | undefined;
    if ("cmvAccountId" in b) {
        if (b.cmvAccountId !== null && (typeof b.cmvAccountId !== "string" || b.cmvAccountId.length > 40)) throw new ValidationError("cuenta del costo inválida", "cmvAccountId");
        cmv = b.cmvAccountId as string | null;
    }
    const { fy, input } = await loadInvInput(tx, s, fiscalYearId, cmv);
    assertEditable(fy.status);
    const run = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true, status: true } });
    if (!run) throw new ConflictError("primero importá la planilla de inventario");
    // La cuenta del costo tiene que ser del plan del cliente (la FK sola no lo garantiza).
    if (input.cmvAccountId && !input.accounts.some((a) => a.id === input.cmvAccountId)) throw new ValidationError("Elegí una cuenta del plan del cliente.", "cmvAccountId");
    const result = computeInventory(input);
    const fingerprint = fingerprintOf(input, result);
    await tx.eeccInventoryRun.update({
        where: { id: run.id },
        data: { cmvAccountId: input.cmvAccountId, fingerprint, blocked: result.blocked, paper: serializeInventory(result) as unknown as Prisma.InputJsonValue, computedAt: new Date(), computedById: s.profileId },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.inventory_compute", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { blocked: result.blocked } });
    return { blocked: result.blocked, postedOutdated: run.status === "POSTED" && run.fingerprint !== fingerprint };
}

/** Registra (o reemplaza, con su número) el asiento del papel guardado, si está al día y sin bloqueos. */
export async function postInventory(tx: Tx, s: InvScope, fiscalYearId: string) {
    const { fy, input } = await loadInvInput(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true } });
    if (!run?.fingerprint) throw new ConflictError("primero calculá el inventario");
    const result = computeInventory(input);
    if (fingerprintOf(input, result) !== run.fingerprint) throw new ConflictError("el recuento o el mayor cambiaron desde el cálculo: recalculá antes de registrar el asiento");
    if (result.blocked) throw new ConflictError("el cálculo tiene observaciones que bloquean el asiento");
    if (result.entryLines.length === 0) throw new ConflictError("la existencia final coincide con el mayor: no hay asiento para registrar");
    const draft: DraftEntry = {
        kind: "INVENTORY", date: input.fiscalYear.endDate,
        description: `Existencia final de bienes de cambio y costo de ventas · ${fy.name}`.slice(0, 200),
        lines: result.entryLines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, memo: l.memo })),
    };
    const entry = await saveJournalEntry(tx, s, draft, { periodId: null, sourceKey: inventorySourceKey(fiscalYearId), ledger: "HISTORIC", fiscalYearId });
    await tx.eeccInventoryRun.update({ where: { id: run.id }, data: { status: "POSTED", entryId: entry.id, postedAt: new Date(), postedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.inventory_post", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: entry.number, replaced: entry.replaced } });
    return { entryNumber: entry.number, replaced: entry.replaced };
}

export async function unpostInventory(tx: Tx, s: InvScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (!run?.entryId) throw new ConflictError("el inventario no tiene asiento registrado");
    await tx.eeccInventoryRun.update({ where: { id: run.id }, data: { status: "PROPOSED", entryId: null, postedAt: null, postedById: null } });
    await tx.journalEntry.deleteMany({ where: { id: run.entryId, organizationId: s.organizationId, clientId: s.clientId, sourceKey: inventorySourceKey(fiscalYearId) } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.inventory_unpost", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

/**
 * Cuentas de bienes de cambio a valor corriente para el AXI (RT 54 ¶187), con el
 * costo como contrapartida. Sólo si el asiento del libro coincide, cuenta por
 * cuenta, con el papel registrado (si no, [] y el AXI reexpresa como siempre).
 */
export async function inventoryCurrentValueAccounts(tx: Tx, s: Read, fiscalYearId: string, lines: readonly { entryId: string; accountId: string; amount: Prisma.Decimal }[]) {
    const run = await tx.eeccInventoryRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId, status: "POSTED" }, select: { entryId: true, paper: true } });
    if (!run?.entryId || !run.paper) return [];
    const paper = run.paper as unknown as InvPaper;
    if (!paper.cmv.accountId) return [];
    const fromEntry = new Map<string, Prisma.Decimal>();
    for (const l of lines) if (l.entryId === run.entryId) fromEntry.set(l.accountId, (fromEntry.get(l.accountId) ?? ZERO).add(l.amount));
    const fromPaper = new Map<string, Prisma.Decimal>();
    for (const l of paper.entryLines) fromPaper.set(l.accountId, (fromPaper.get(l.accountId) ?? ZERO).add(D(l.debit).sub(D(l.credit))));
    const keys = new Set([...fromEntry.keys(), ...fromPaper.keys()]);
    if (fromEntry.size === 0) return [];
    for (const k of keys) if (!(fromEntry.get(k) ?? ZERO).equals(fromPaper.get(k) ?? ZERO)) return [];
    const cmv = paper.cmv.accountId;
    return paper.rows.map((r) => ({ accountId: r.accountId, counterpartAccountId: cmv }));
}
