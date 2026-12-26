import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D, ZERO } from "../decimal";
import { saveJournalEntry } from "../accounting/journal-service";
import type { DraftEntry } from "../accounting/journal";
import { computeFixedAssets, fixedAssetsCanonical, parseAssetFields, serializeFixedAssets, type FaAccount, type FaAnnex, type FaInvoiceKind, type FaAsset, type FaAssetFields, type FaInput, type FaPaper } from "./fixed-assets";
import type { EspGroup, ExpenseNature } from "./catalog";
import { checkLinks, findAssetInvoices, linkedInvoices } from "./asset-invoices";
import { assetSchedule, saleResult } from "./asset-schedule";
import { isHumanCuit } from "../income-tax/types";

/**
 * Bienes de uso e intangibles (etapa EECC E3a): registro de bienes del cliente,
 * amortizaciones del ejercicio (papel de trabajo de los Anexos I y II) y asiento
 * propuesto en el libro histórico, al cierre. El AXI reexpresa ese asiento por el
 * mes de alta de cada bien (partidas por origen del papel registrado).
 */

type Tx = Prisma.TransactionClient;
export interface FaScope { organizationId: string; clientId: string; profileId: string }
type Read = Omit<FaScope, "profileId">;

export const depreciationSourceKey = (fiscalYearId: string) => `DEPR:${fiscalYearId}`;
const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);

const ASSET_SELECT = {
    id: true, annex: true, category: true, description: true, acquisitionDate: true, cost: true, usefulLifeYears: true,
    assetAccountId: true, accumulatedAccountId: true, expenseAccountId: true, disposalDate: true, disposalAccountId: true,
} as const;
const LIST_SELECT = { ...ASSET_SELECT, disposalPrice: true, carCap: true, invoices: { select: { invoiceId: true, kind: true, amount: true }, orderBy: { id: "asc" } } } as const satisfies Prisma.FixedAssetSelect;
type AssetRow = Prisma.FixedAssetGetPayload<{ select: typeof ASSET_SELECT }>;
const toAsset = (a: AssetRow): FaAsset => ({
    id: a.id, annex: a.annex as FaAnnex, category: a.category, description: a.description, acquisitionDate: iso(a.acquisitionDate), cost: D(a.cost),
    usefulLifeYears: a.usefulLifeYears, assetAccountId: a.assetAccountId, accumulatedAccountId: a.accumulatedAccountId, expenseAccountId: a.expenseAccountId,
    disposalDate: a.disposalDate ? iso(a.disposalDate) : null, disposalAccountId: a.disposalAccountId,
});

async function planAccounts(tx: Tx, s: Read): Promise<FaAccount[]> {
    const plan = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, code: true, name: true, imputable: true, eeccEspGroup: true, eeccExpenseNature: true },
    });
    return plan.map((a) => ({ id: a.id, code: a.code, name: a.name, imputable: a.imputable, espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, expenseNature: (a.eeccExpenseNature as ExpenseNature | null) ?? null }));
}

/** Último cierre de un ejercicio cerrado o emitido: los bienes anteriores quedan fijos (salvo la baja posterior). */
async function lockedUntil(tx: Tx, s: Read): Promise<string | null> {
    const fy = await tx.fiscalYear.findFirst({ where: { organizationId: s.organizationId, clientId: s.clientId, status: { notIn: EDITABLE } }, orderBy: { endDate: "desc" }, select: { endDate: true } });
    return fy ? iso(fy.endDate) : null;
}

// ── Registro de bienes ────────────────────────────────────────────────────────

export async function listFixedAssets(tx: Tx, s: Read, today = iso(new Date())) {
    const [assets, accounts, locked, client, indices] = await Promise.all([
        tx.fixedAsset.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId }, select: LIST_SELECT, orderBy: [{ annex: "asc" }, { acquisitionDate: "asc" }, { description: "asc" }] }),
        planAccounts(tx, s),
        lockedUntil(tx, s),
        tx.client.findFirstOrThrow({ where: { id: s.clientId, organizationId: s.organizationId }, select: { cuit: true, corporate: { select: { fiscalCloseMonth: true } } } }),
        tx.facpceIndex.findMany({ select: { month: true, value: true } }),
    ]);
    const person = isHumanCuit(client.cuit), closeMonth = (!person && client.corporate?.fiscalCloseMonth) || 12, byMonth = new Map(indices.map((i) => [i.month, D(i.value)]));
    return {
        lockedUntil: locked, person,
        assets: assets.map((row) => {
            const a = toAsset(row);
            return {
                ...a, cost: a.cost.toFixed(2), disposalPrice: row.disposalPrice?.toFixed(2) ?? null, carCap: row.carCap,
                invoices: row.invoices.map((i) => ({ invoiceId: i.invoiceId, kind: i.kind as FaInvoiceKind, amount: i.amount.toFixed(2) })),
                schedule: assetSchedule({ ...a, carCap: row.carCap }, { closeMonth, today, person, indices: byMonth }),
                saleResult: a.disposalDate && row.disposalPrice ? saleResult(a, row.disposalPrice, closeMonth).toFixed(2) : null,
            };
        }),
        accounts: accounts.filter((a) => a.imputable).map((a) => ({ id: a.id, label: `${a.code} ${a.name}`, espGroup: a.espGroup, expenseNature: a.expenseNature }))
            .sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true })),
    };
}
export type FixedAssetList = Awaited<ReturnType<typeof listFixedAssets>>;

/** Registro de bienes del cliente con las facturas asociadas y las que faltan. */
export async function loadAssetRegister(tx: Tx, s: Read) {
    const [list, invoices, purchases, sales] = await Promise.all([listFixedAssets(tx, s), linkedInvoices(tx, s), findAssetInvoices(tx, s, "PURCHASE"), findAssetInvoices(tx, s, "SALE")]);
    return { ...list, invoices, pending: { purchases, sales } };
}
export type AssetRegister = Awaited<ReturnType<typeof loadAssetRegister>>;

async function validFields(tx: Tx, s: Read, raw: unknown): Promise<FaAssetFields> {
    const p = parseAssetFields(raw);
    if (!p.ok) throw new ValidationError(p.message, p.field);
    const v = p.value;
    const ids = [v.assetAccountId, v.accumulatedAccountId, v.expenseAccountId, v.disposalAccountId].filter((x): x is string => !!x);
    const found = await tx.chartAccount.findMany({ where: { id: { in: ids }, organizationId: s.organizationId, clientId: s.clientId, imputable: true }, select: { id: true } });
    const ok = new Set(found.map((a) => a.id));
    for (const [field, id] of [["assetAccountId", v.assetAccountId], ["accumulatedAccountId", v.accumulatedAccountId], ["expenseAccountId", v.expenseAccountId], ["disposalAccountId", v.disposalAccountId]] as const) {
        if (id && !ok.has(id)) throw new ValidationError("Elegí una cuenta imputable del plan del cliente.", field);
    }
    return v;
}
const fieldData = (v: FaAssetFields) => ({
    annex: v.annex, category: v.category, description: v.description, acquisitionDate: new Date(`${v.acquisitionDate}T00:00:00.000Z`), cost: v.cost,
    usefulLifeYears: v.usefulLifeYears, assetAccountId: v.assetAccountId, accumulatedAccountId: v.accumulatedAccountId, expenseAccountId: v.expenseAccountId,
    disposalDate: v.disposalDate ? new Date(`${v.disposalDate}T00:00:00.000Z`) : null, disposalAccountId: v.disposalAccountId,
    disposalPrice: v.disposalPrice, carCap: v.carCap,
});
const linkData = (s: Read, v: FaAssetFields) => v.invoices.map((i) => ({ organizationId: s.organizationId, invoiceId: i.invoiceId, kind: i.kind, amount: i.amount }));

export async function createFixedAsset(tx: Tx, s: FaScope, raw: unknown) {
    const v = await validFields(tx, s, raw);
    const locked = await lockedUntil(tx, s);
    if (locked && v.acquisitionDate <= locked) throw new ConflictError(`hay ejercicios cerrados hasta el ${locked}: no se pueden dar de alta bienes con fecha anterior`);
    await checkLinks(tx, s, null, v.invoices);
    const created = await tx.fixedAsset.create({ data: { ...fieldData(v), organizationId: s.organizationId, clientId: s.clientId, createdById: s.profileId }, select: { id: true } });
    await tx.fixedAssetInvoice.createMany({ data: linkData(s, v).map((l) => ({ ...l, assetId: created.id })) });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.fixed_asset_create", targetType: "FixedAsset", targetId: created.id, metadata: { annex: v.annex } });
    return { id: created.id };
}

async function findAsset(tx: Tx, s: Read, assetId: string) {
    const a = await tx.fixedAsset.findFirst({ where: { id: assetId, organizationId: s.organizationId, clientId: s.clientId }, select: ASSET_SELECT });
    if (!a) throw new NotFoundError();
    return toAsset(a);
}

/**
 * Un bien que ya figura en un ejercicio cerrado sólo admite cambios de rubro,
 * descripción y de una baja posterior a ese cierre (lo demás cambiaría anexos ya emitidos).
 */
export async function updateFixedAsset(tx: Tx, s: FaScope, assetId: string, raw: unknown) {
    const old = await findAsset(tx, s, assetId);
    const v = await validFields(tx, s, raw);
    const locked = await lockedUntil(tx, s);
    if (locked && (old.acquisitionDate <= locked || v.acquisitionDate <= locked)) {
        const fixed = old.annex !== v.annex || old.acquisitionDate !== v.acquisitionDate || !old.cost.equals(v.cost) || old.usefulLifeYears !== v.usefulLifeYears
            || old.assetAccountId !== v.assetAccountId || old.accumulatedAccountId !== v.accumulatedAccountId || old.expenseAccountId !== v.expenseAccountId;
        const disposalLocked = (old.disposalDate !== null && old.disposalDate <= locked) || (v.disposalDate !== null && v.disposalDate <= locked);
        const disposalChanged = old.disposalDate !== v.disposalDate || old.disposalAccountId !== v.disposalAccountId;
        if (fixed || (disposalChanged && disposalLocked)) throw new ConflictError(`el bien figura en ejercicios cerrados hasta el ${locked}: sólo se pueden cambiar el rubro, la descripción o una baja posterior a ese cierre`);
    }
    await checkLinks(tx, s, assetId, v.invoices);
    await tx.fixedAsset.update({ where: { id: assetId }, data: fieldData(v) });
    await tx.fixedAssetInvoice.deleteMany({ where: { assetId, organizationId: s.organizationId } });
    await tx.fixedAssetInvoice.createMany({ data: linkData(s, v).map((l) => ({ ...l, assetId })) });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.fixed_asset_update", targetType: "FixedAsset", targetId: assetId, metadata: { annex: v.annex } });
    return { ok: true };
}

export async function deleteFixedAsset(tx: Tx, s: FaScope, assetId: string) {
    const old = await findAsset(tx, s, assetId);
    const locked = await lockedUntil(tx, s);
    if (locked && old.acquisitionDate <= locked) throw new ConflictError(`el bien figura en ejercicios cerrados hasta el ${locked}: no se puede eliminar (registrá la baja)`);
    await tx.fixedAsset.deleteMany({ where: { id: assetId, organizationId: s.organizationId, clientId: s.clientId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.fixed_asset_delete", targetType: "FixedAsset", targetId: assetId, metadata: {} });
    return { ok: true };
}

// ── Amortizaciones del ejercicio ──────────────────────────────────────────────

async function findYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, name: true, startDate: true, endDate: true, status: true } });
    if (!fy) throw new NotFoundError();
    return fy;
}
function assertEditable(status: string) {
    if (!EDITABLE.includes(status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: las amortizaciones no se pueden modificar");
}

/** Datos del cálculo: bienes, plan, índices y saldos del libro histórico al cierre sin el asiento propio. */
export async function loadFaInput(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    const [assets, accounts, indices, balances] = await Promise.all([
        tx.fixedAsset.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId }, select: ASSET_SELECT }),
        planAccounts(tx, s),
        tx.facpceIndex.findMany({ select: { month: true, value: true } }),
        tx.journalLine.groupBy({
            by: ["accountId"],
            where: {
                organizationId: s.organizationId,
                entry: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", date: { gte: fy.startDate, lte: fy.endDate }, OR: [{ sourceKey: null }, { sourceKey: { not: depreciationSourceKey(fiscalYearId) } }] },
            },
            _sum: { debit: true, credit: true },
        }),
    ]);
    const input: FaInput = {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        assets: assets.map(toAsset),
        accounts,
        indices: new Map(indices.map((i) => [i.month, D(i.value)])),
        ledgerBalances: new Map(balances.map((b) => [b.accountId, D(b._sum.debit ?? ZERO).sub(D(b._sum.credit ?? ZERO))])),
    };
    return { fy, input, accounts };
}

const fingerprintOf = (input: FaInput, result: ReturnType<typeof computeFixedAssets>) =>
    createHash("sha256").update(fixedAssetsCanonical(input, result)).digest("hex");

/** Vista del ejercicio: cálculo al día y papel guardado (con aviso si quedó viejo). */
export async function loadDepreciation(tx: Tx, s: Read, fiscalYearId: string) {
    const { fy, input, accounts } = await loadFaInput(tx, s, fiscalYearId);
    const result = computeFixedAssets(input);
    const fingerprint = fingerprintOf(input, result);
    const run = await tx.eeccFixedAssetRun.findFirst({
        where: { fiscalYearId, organizationId: s.organizationId },
        select: { status: true, fingerprint: true, paper: true, computedAt: true, postedAt: true, entry: { select: { number: true } } },
    });
    return {
        fiscalYear: { id: fy.id, name: fy.name, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status },
        editable: EDITABLE.includes(fy.status),
        accountLabels: Object.fromEntries(accounts.map((a) => [a.id, `${a.code} ${a.name}`])),
        current: serializeFixedAssets(result),
        saved: run ? {
            status: run.status, paper: run.paper as unknown as FaPaper, stale: run.fingerprint !== fingerprint,
            computedAt: run.computedAt.toISOString(), postedAt: run.postedAt?.toISOString() ?? null, entryNumber: run.entry?.number ?? null,
        } : null,
    };
}
export type DepreciationView = Awaited<ReturnType<typeof loadDepreciation>>;

export async function computeAndSaveDepreciation(tx: Tx, s: FaScope, fiscalYearId: string) {
    const { fy, input } = await loadFaInput(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const result = computeFixedAssets(input);
    const fingerprint = fingerprintOf(input, result);
    const prev = await tx.eeccFixedAssetRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true, status: true } });
    const data = { fingerprint, blocked: result.blocked, paper: serializeFixedAssets(result) as unknown as Prisma.InputJsonValue, computedAt: new Date(), computedById: s.profileId };
    if (prev) await tx.eeccFixedAssetRun.update({ where: { id: prev.id }, data });
    else await tx.eeccFixedAssetRun.create({ data: { ...data, organizationId: s.organizationId, fiscalYearId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.depreciation_compute", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { blocked: result.blocked } });
    return { blocked: result.blocked, postedOutdated: prev?.status === "POSTED" && prev.fingerprint !== fingerprint };
}

/** Registra (o reemplaza, con su número) el asiento del papel guardado, si está al día y sin bloqueos. */
export async function postDepreciation(tx: Tx, s: FaScope, fiscalYearId: string) {
    const { fy, input } = await loadFaInput(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccFixedAssetRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, fingerprint: true } });
    if (!run) throw new ConflictError("primero calculá las amortizaciones");
    const result = computeFixedAssets(input);
    if (fingerprintOf(input, result) !== run.fingerprint) throw new ConflictError("los bienes o el mayor cambiaron desde el cálculo: recalculá antes de registrar el asiento");
    if (result.blocked) throw new ConflictError("el cálculo tiene observaciones que bloquean el asiento");
    if (result.entryLines.length === 0) throw new ConflictError("no hay amortizaciones ni bajas para registrar");
    const draft: DraftEntry = {
        kind: "DEPRECIATION", date: input.fiscalYear.endDate,
        description: `Amortizaciones de bienes de uso e intangibles · ${fy.name}`.slice(0, 200),
        lines: result.entryLines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, memo: l.memo })),
    };
    const entry = await saveJournalEntry(tx, s, draft, { periodId: null, sourceKey: depreciationSourceKey(fiscalYearId), ledger: "HISTORIC", fiscalYearId });
    await tx.eeccFixedAssetRun.update({ where: { id: run.id }, data: { status: "POSTED", entryId: entry.id, postedAt: new Date(), postedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.depreciation_post", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: entry.number, replaced: entry.replaced } });
    return { entryNumber: entry.number, replaced: entry.replaced };
}

export async function unpostDepreciation(tx: Tx, s: FaScope, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    assertEditable(fy.status);
    const run = await tx.eeccFixedAssetRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, entryId: true } });
    if (!run?.entryId) throw new ConflictError("las amortizaciones no tienen asiento registrado");
    await tx.eeccFixedAssetRun.update({ where: { id: run.id }, data: { status: "PROPOSED", entryId: null, postedAt: null, postedById: null } });
    await tx.journalEntry.deleteMany({ where: { id: run.entryId, organizationId: s.organizationId, clientId: s.clientId, sourceKey: depreciationSourceKey(fiscalYearId) } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.depreciation_unpost", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

/**
 * Partidas por mes de origen del asiento de amortizaciones registrado, para que
 * el AXI lo reexprese desde el alta de cada bien. Sólo si el asiento del libro
 * coincide, cuenta por cuenta, con el papel registrado (si no, null: el AXI usa
 * el mes del asiento y avisa).
 */
export async function depreciationOriginLines(tx: Tx, s: Read, fiscalYearId: string, entryLines: { entryId: string; accountId: string; amount: Prisma.Decimal }[]) {
    const run = await tx.eeccFixedAssetRun.findFirst({ where: { fiscalYearId, organizationId: s.organizationId, status: "POSTED" }, select: { entryId: true, paper: true } });
    if (!run?.entryId) return null;
    const paper = run.paper as unknown as FaPaper;
    const fromEntry = new Map<string, Prisma.Decimal>();
    for (const l of entryLines) if (l.entryId === run.entryId) fromEntry.set(l.accountId, (fromEntry.get(l.accountId) ?? ZERO).add(l.amount));
    const fromPaper = new Map<string, Prisma.Decimal>();
    for (const l of paper.originLines ?? []) fromPaper.set(l.accountId, (fromPaper.get(l.accountId) ?? ZERO).add(D(l.amount)));
    const keys = new Set([...fromEntry.keys(), ...fromPaper.keys()]);
    for (const k of keys) if (!(fromEntry.get(k) ?? ZERO).equals(fromPaper.get(k) ?? ZERO)) return null;
    return { entryId: run.entryId, lines: (paper.originLines ?? []).map((l) => ({ accountId: l.accountId, amount: D(l.amount), originMonth: l.originMonth })) };
}
