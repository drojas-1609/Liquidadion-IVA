import {calendar,type Month} from "./months";
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import defaultPrisma from "../prisma";
import { DEFAULT_PERIOD_VAT_SETTINGS, legacyColumnsFor, type InvoiceModelData, type PeriodVatSettingsLike } from "../invoice-model";
import { deletedImportHashes, importKeyHash } from "../invoice-import-deletion";
import { lockClientForUpdate } from "../client-lock";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { parseLidFile, type LidCategory } from "./format";
import { buildImportPreview, voucherKey, type ImportPreview, type ImportSource, type SectionTotals, type ImportCorrections } from "./build";
import { parsePortalDownload } from "./portal-csv";
import { parseMisComprobantes } from "./mis-comprobantes-csv";
import { recordAudit } from "../auth/audit";
import { isAuthError } from "../auth/errors";
import type { ImportOperationView, OperationResult } from "./operation";
import { pendingRowsOf, type PendingRowData } from "./pending";

/**
 * Importación del Libro IVA Digital: vista previa y confirmación.
 *
 * Sin estado entre ambas: la confirmación vuelve a recibir los MISMOS archivos
 * y el `token` de la vista previa; se recalcula todo y, si el resultado no es
 * idéntico (otro usuario cargó comprobantes, cambió la configuración del
 * período, etc.), se rechaza (409) para que el operador vuelva a revisar.
 * La escritura ocurre en la ruta de confirmación, bajo el bloqueo del Period
 * (lockPeriodForWrite): un período cerrado entre la vista previa y la
 * confirmación se rechaza (409 PERIOD_CLOSED) y no se escribe nada. Este módulo
 * sólo lee.
 *
 * `organizationId`, `periodId` y `clientId` llegan YA autorizados por la ruta
 * (requirePeriodAccess con expectClientId). Toda lectura filtra por organización.
 */

type Db = Pick<PrismaClient, "period" | "periodVatSettings" | "invoice" | "invoiceImportDeletion" | "auditLog" | "$transaction">;
type AuditReadDb = Pick<PrismaClient, "auditLog"> | Prisma.TransactionClient;

export interface ImportScope {
    organizationId: string;
    periodId: string;
    clientId: string;
}

export interface ImportFiles {
    category: LidCategory;
    /** LID_TXT (por defecto): par comprobantes + alícuotas. PORTAL_CSV: la descarga de Portal IVA (CSV o ZIP) en `vouchers`. */
    format?: ImportSource;
    vouchers: Uint8Array;
    /** Sólo LID_TXT. */
    aliquots: Uint8Array;
    /** Volver a importar los importados eliminados de la app (confirmación expresa). */
    reimportDeleted?: boolean;
    /** Aplicar la leyenda «CONSUMIDOR FINAL» a las ventas con documento 99 sin denominación (confirmación expresa). */
    consumerFinalLegend?: boolean;
    /** Correcciones elegidas por la persona para las filas pendientes. */
    corrections?: ImportCorrections;
}

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

async function existingKeys(db: Pick<PrismaClient, "invoice"> | Prisma.TransactionClient, scope: ImportScope, category: LidCategory): Promise<Set<string>> {
    const rows = await db.invoice.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, category, voucherCode: { not: null } },
        select: { voucherCode: true, pointOfSale: true, number: true, counterpartyDocType: true, counterpartyDocNumber: true },
    });
    return new Set(rows.map((r) => voucherKey({
        category, voucherCode: r.voucherCode as number, pointOfSale: r.pointOfSale, number: r.number,
        counterpartyDocType: r.counterpartyDocType, counterpartyDocNumber: r.counterpartyDocNumber,
    })));
}

/**
 * Claves de importados CORREGIDOS en la app (AuditLog invoice.update con
 * procedencia IMPORT), sólo para el mensaje «ya cargado … modificado». Los
 * cambios de clasificación no cuentan: no alteran lo que trae el archivo.
 */
async function editedImportKeys(db: Pick<PrismaClient, "invoice" | "auditLog"> | Prisma.TransactionClient, scope: ImportScope, category: LidCategory): Promise<Set<string>> {
    const edits = await db.auditLog.findMany({
        where: { organizationId: scope.organizationId, action: "invoice.update", targetType: "Invoice", metadata: { path: ["source"], equals: "IMPORT" } },
        select: { targetId: true },
        distinct: ["targetId"],
    });
    const ids = edits.map((e) => e.targetId).filter((v): v is string => typeof v === "string");
    if (ids.length === 0) return new Set();
    const rows = await db.invoice.findMany({
        where: { id: { in: ids }, organizationId: scope.organizationId, clientId: scope.clientId, category, source: "IMPORT", voucherCode: { not: null } },
        select: { voucherCode: true, pointOfSale: true, number: true, counterpartyDocType: true, counterpartyDocNumber: true },
    });
    return new Set(rows.map((r) => voucherKey({
        category, voucherCode: r.voucherCode as number, pointOfSale: r.pointOfSale, number: r.number,
        counterpartyDocType: r.counterpartyDocType, counterpartyDocNumber: r.counterpartyDocNumber,
    })));
}

/** Rangos de venta global diaria del cliente (número hasta mayor que el número). */
async function salesRanges(db: Pick<PrismaClient, "invoice"> | Prisma.TransactionClient, scope: ImportScope) {
    const rows = await db.invoice.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, category: "SALES", numberTo: { not: null }, voucherCode: { not: null } },
        select: { voucherCode: true, pointOfSale: true, number: true, numberTo: true },
    });
    return rows.filter((r) => (r.numberTo as number) > r.number).map((r) => ({ voucherCode: r.voucherCode as number, pointOfSale: r.pointOfSale, from: r.number, to: r.numberTo as number }));
}

/**
 * Bajo el bloqueo del período: en ventas, bloqueo de la fila Client (serializa
 * con las altas manuales de rangos de otros períodos) y relectura de los
 * rangos: si una fila del plan cayó dentro de un rango cargado después de la
 * vista previa, 409 (vista previa vencida).
 */
export async function assertNoSalesRangeConflictsUnderLock(tx: Prisma.TransactionClient, scope: ImportScope, plan: Pick<ConfirmPlan, "category" | "rows">): Promise<void> {
    if (plan.category !== "SALES") return;
    if (!(await lockClientForUpdate(tx, scope.clientId, scope.organizationId))) throw new NotFoundError();
    const ranges = await salesRanges(tx, scope);
    const hit = plan.rows.some((r) => ranges.some((g) => g.voucherCode === r.model.voucherCode && g.pointOfSale === r.model.pointOfSale && g.from <= r.model.number && r.model.number <= g.to));
    if (hit) throw new ConflictError(STALE_PREVIEW_MESSAGE);
}

export interface PreviewResult {
    preview: ImportPreview;
    reimportDeleted: boolean;
    token: string;
    periodOpen: boolean;
    vouchersSha256: string;
    aliquotsSha256: string;
    format: ImportSource;
}

/**
 * Contexto del motor de la vista previa para el período y el libro: período,
 * configuración, claves ya cargadas, eliminados y rangos de venta. Lo usan la
 * vista previa y la re-validación de una fila pendiente (lib/libro-iva-import/pending).
 */
export async function previewContext(
    scope: ImportScope,
    category: LidCategory,
    opts: { reimportDeleted?: boolean; consumerFinalLegend?: boolean; corrections?: ImportCorrections },
    db: Pick<PrismaClient, "period" | "periodVatSettings" | "invoice" | "invoiceImportDeletion" | "auditLog"> | Prisma.TransactionClient = defaultPrisma,
) {
    const period = await db.period.findFirst({
        where: { id: scope.periodId, organizationId: scope.organizationId, clientId: scope.clientId },
        select: { month: true, year: true, status: true, client: { select: { cuit: true } } },
    });
    if (!period) throw new NotFoundError();
    const settingsRow = await db.periodVatSettings.findUnique({
        where: { periodId_organizationId: { periodId: scope.periodId, organizationId: scope.organizationId } },
        select: { creditProrationMode: true, globalCoefficient: true, globalCoefficientStatus: true, turivaIncluded: true },
    });
    const settings: PeriodVatSettingsLike = settingsRow ?? DEFAULT_PERIOD_VAT_SETTINGS;
    const deleted = await deletedImportHashes(db, scope, category);
    const ranges = category === "SALES" ? await salesRanges(db, scope) : [];
    const ctx = {
        category, period, settings,
        existingKeys: await existingKeys(db, scope, category),
        editedKeys: await editedImportKeys(db, scope, category),
        deletedLookup: (key: string) => deleted.get(importKeyHash(key)),
        reimportDeleted: opts.reimportDeleted === true,
        consumerFinalLegend: opts.consumerFinalLegend === true,
        corrections: opts.corrections,
        rangeOf: (code: number, pos: number, n: number) => ranges.find((r) => r.voucherCode === code && r.pointOfSale === pos && r.from <= n && n <= r.to),
        informantCuit: period.client.cuit.replace(/\D/g, ""),
    };
    return { ctx, period, settings };
}

export async function previewImport(scope: ImportScope, files: ImportFiles, db: Db = defaultPrisma): Promise<PreviewResult> {
    const { ctx, period, settings } = await previewContext(scope, files.category, files, db);
    const months = await db.period.findMany({where:{organizationId:scope.organizationId,clientId:scope.clientId},
        select:{id:true,month:true,year:true,status:true,vatSettings:{select:{creditProrationMode:true,globalCoefficient:true,globalCoefficientStatus:true,turivaIncluded:true}}}});
    const preview0 = previewFromContext({...ctx,monthFor:calendar(months)}, period, files);
    return finishPreview(scope, files, preview0, period, settings);
}

function previewFromContext(ctx: {monthFor?:ReturnType<typeof calendar>} & Awaited<ReturnType<typeof previewContext>>["ctx"], period: { client: { cuit: string } }, files: ImportFiles): ImportPreview {
    const format: ImportSource = files.format ?? "LID_TXT";
    if (format === "PORTAL_CSV") {
        const portal = parsePortalDownload(files.vouchers, files.category);
        return buildImportPreview({ ...ctx, source: "PORTAL_CSV" }, portal.vouchers, portal.aliquots, { fileErrors: portal.fileErrors, rowNotes: portal.totalColumnNotes });
    }
    if (format === "MIS_COMPROBANTES") {
        const mc = parseMisComprobantes(files.vouchers, files.category, period.client.cuit.replace(/\D/g, ""));
        return buildImportPreview({ ...ctx, source: "MIS_COMPROBANTES" }, mc.vouchers, mc.aliquots, { fileErrors: mc.fileErrors, rowNotes: mc.rowNotes });
    }
    return buildImportPreview(ctx, parseLidFile(files.vouchers, files.category, "VOUCHERS"), parseLidFile(files.aliquots, files.category, "ALIQUOTS"));
}

function finishPreview(scope: ImportScope, files: ImportFiles, preview: ImportPreview, period: { status: string }, settings: PeriodVatSettingsLike): PreviewResult {
    const format: ImportSource = files.format ?? "LID_TXT";
    const vouchersSha256 = sha256(files.vouchers), aliquotsSha256 = sha256(files.aliquots);
    const token = sha256(JSON.stringify({
        v: 2, ...scope, category: files.category, format, vouchersSha256, aliquotsSha256, reimportDeleted: files.reimportDeleted === true,
        // Sólo cuando se pide: los tokens de las vistas previas sin la sugerencia no cambian.
        ...(files.consumerFinalLegend === true ? { consumerFinalLegend: true } : {}),
        ...(files.corrections ? { corrections: files.corrections } : {}),
        settings: [settings.creditProrationMode, settings.turivaIncluded],
        rows: preview.rows.map((r) => [r.line, r.status, r.key,r.destination]),
        fileErrors: preview.fileErrors,
    }));
    return { preview, token, periodOpen: period.status === "OPEN", vouchersSha256, aliquotsSha256, format, reimportDeleted: files.reimportDeleted === true };
}

export const STALE_PREVIEW_MESSAGE = "La vista previa ya no coincide con el estado del período o con los archivos: generala de nuevo antes de confirmar.";
export const PARTIAL_IMPORT_MESSAGE = "Hay filas con errores o para revisar que no se importarán: confirmá la importación parcial o corregí los archivos.";

export interface ConfirmResult {
    imported: number;
    turiva: number;
    duplicates: number;
    notImported: number;
}

/** Columnas de Invoice para un comprobante importado (mismo mapeo que la carga manual). */
export function importedInvoiceColumns(m: InvoiceModelData, scope: ImportScope) {
    const legacy = legacyColumnsFor(m);
    return {
        date: legacy.date, type: legacy.type, pointOfSale: m.pointOfSale, number: m.number, entityName: legacy.entityName,
        entityCuit: legacy.entityCuit, netAmount: legacy.netAmount, vatRate: legacy.vatRate, vatAmount: legacy.vatAmount,
        totalAmount: legacy.totalAmount, category: m.category, periodId: scope.periodId, organizationId: scope.organizationId,
        clientId: scope.clientId, source: "IMPORT" as const, voucherCode: m.voucherCode, numberTo: m.number, voucherDate: m.voucherDate,
        counterpartyDocType: m.counterpartyDocType, counterpartyDocNumber: m.counterpartyDocNumber, counterpartyName: m.counterpartyName,
        currencyCode: m.currencyCode, exchangeRate: m.exchangeRate, taxedNetAmount: m.taxedNetAmount, totalVatAmount: m.totalVatAmount,
        directComputableVatCreditAmount: m.directComputableVatCreditAmount, reportedComputableVatCreditAmount: m.reportedComputableVatCreditAmount,
        netWithoutVatBreakdownAmount: m.netWithoutVatBreakdownAmount, nonTaxedAmount: m.nonTaxedAmount, exemptAmount: m.exemptAmount,
        vatPerceptionAmount: m.vatPerceptionAmount, nationalPerceptionAmount: m.nationalPerceptionAmount, iibbPerceptionAmount: m.iibbPerceptionAmount,
        municipalPerceptionAmount: m.municipalPerceptionAmount, internalTaxesAmount: m.internalTaxesAmount, otherTaxesAmount: m.otherTaxesAmount,
        grossIncomeTaxBaseAmount: m.grossIncomeTaxBaseAmount, voucherTotalAmount: m.voucherTotalAmount, turivaRefundAmount: m.turivaRefundAmount,
        lidSection: m.lidSection, operationCode: m.operationCode,
        // El Libro IVA Digital no informa condición fiscal de la contraparte, relación TurIVA ni variante.
        counterpartyVatConditionCode: null, turivaRelationCode: null, voucherVariant: null,
        vatLines: {
            create: m.vatLines.map((l) => ({
                vatRateCode: l.vatRateCode, netAmount: l.netAmount, vatAmount: l.vatAmount, creditAllocation: l.creditAllocation,
                computableVatAmount: l.computableVatAmount, computableOverridden: l.computableOverridden,
            })),
        },
    };
}

export interface ConfirmPlan {
    /** reimportsDeleted: el comprobante se había eliminado de la app y se vuelve a importar por confirmación expresa. */
    rows: { destination?:Month; key: string; model: InvoiceModelData; reimportsDeleted: boolean; observation?: string | null }[];
    /** Filas ERROR/REVIEW que quedan guardadas como pendientes de importación (pending.ts). */
    pending: PendingRowData[];
    result: ConfirmResult;
    category: LidCategory;
    statusCounts: ImportPreview["reconciliation"]["statusCounts"];
    format: ImportSource;
    vouchersSha256: string;
    aliquotsSha256: string;
}

/**
 * Prepara la confirmación SIN escribir: recalcula la vista previa con los
 * mismos archivos y exige el mismo token, sin errores de archivo, al menos una
 * fila OK y, si hay filas para revisar o con error, la aceptación expresa de
 * la importación parcial. La escritura (bajo lockPeriodForWrite) la hace la
 * ruta de confirmación, que es el handler inventariado.
 */
export async function planConfirm(
    scope: ImportScope,
    files: ImportFiles,
    opts: { token: string; acceptPartial: boolean },
    db: Db = defaultPrisma,
): Promise<ConfirmPlan> {
    const fresh = await previewImport(scope, files, db);
    if (fresh.token !== opts.token) throw new ConflictError(STALE_PREVIEW_MESSAGE);
    const { preview } = fresh;
    if (preview.fileErrors.length > 0) throw new ValidationError("los archivos tienen problemas que impiden confirmar: " + preview.fileErrors[0], "files");
    const rows = preview.rows.flatMap((r) => (r.status === "OK" && r.model !== null && r.key !== null ? [{ destination:r.destination,key: r.key, model: r.model, reimportsDeleted: r.deletedOn !== null, observation: r.observation }] : []));
    const pending = pendingRowsOf(preview.rows, files.category, fresh.format, preview.turivaFile);
    // Sin filas OK se puede confirmar igual para dejar guardadas las pendientes.
    if (rows.length === 0 && pending.length === 0) throw new ValidationError("no hay comprobantes para importar", "files");
    const counts = preview.reconciliation.statusCounts;
    if (counts.ERROR + counts.REVIEW > 0 && opts.acceptPartial !== true) throw new ValidationError(PARTIAL_IMPORT_MESSAGE, "acceptPartial");
    const turiva = rows.filter((r) => r.model.lidSection === "TURIVA").length;
    return {
        rows,
        pending,
        category: files.category,
        format: fresh.format,
        statusCounts: counts,
        vouchersSha256: fresh.vouchersSha256,
        aliquotsSha256: fresh.aliquotsSha256,
        result: { imported: rows.length, turiva, duplicates: counts.DUPLICATE, notImported: counts.ERROR + counts.REVIEW },
    };
}

/** Claves ya cargadas (para releer bajo el bloqueo del período). */
export { existingKeys as importedVoucherKeys };

/**
 * Bajo el bloqueo del período: ninguna fila del plan puede corresponder a un
 * importado eliminado DESPUÉS de la vista previa (quedaría importada sin la
 * revisión); las que se vuelven a importar por confirmación expresa liberan su
 * registro de eliminación.
 */
export async function settleDeletedImports(tx: Prisma.TransactionClient, scope: ImportScope, plan: ConfirmPlan): Promise<void> {
    const deleted = await deletedImportHashes(tx, scope, plan.category);
    const hashes = plan.rows.map((r) => ({ hash: importKeyHash(r.key), reimports: r.reimportsDeleted }));
    if (hashes.some((h) => !h.reimports && deleted.has(h.hash))) throw new ConflictError(STALE_PREVIEW_MESSAGE);
    const release = hashes.filter((h) => h.reimports).map((h) => h.hash);
    if (release.length > 0) {
        await tx.invoiceImportDeletion.deleteMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, keyHash: { in: release } } });
    }
}

/**
 * Datos de escritura de los comprobantes del plan: filas de Invoice (sin
 * anidar) y de InvoiceVatLine, con ids generados acá para escribir en dos
 * createMany dentro de la misma transacción. Mismo mapeo que la carga manual.
 */
export function importWriteData(plan: ConfirmPlan, scope: ImportScope, profileId: string) {
    const invoices: Prisma.InvoiceCreateManyInput[] = [];
    const vatLines: Prisma.InvoiceVatLineCreateManyInput[] = [];
    for (const r of plan.rows) {
        const id = "c" + randomBytes(12).toString("hex");
        const { vatLines: lines, ...columns } = importedInvoiceColumns(r.model, scope);
        invoices.push({ ...columns, id, ...(r.observation ? { workNote: r.observation.slice(0, 500) } : {}), createdById: profileId, updatedById: profileId });
        for (const l of lines.create) vatLines.push({ ...l, invoiceId: id, organizationId: scope.organizationId });
    }
    return { invoices, vatLines };
}

/** Metadatos del AuditLog invoice.import: conteos, huellas y operationId; sin CUIT, nombres ni importes. */
export function importAuditMetadata(plan: ConfirmPlan, scope: ImportScope, operationId: string) {
    return {
        periodId: scope.periodId, category: plan.category, format: plan.format, importedCount: plan.result.imported, turivaCount: plan.result.turiva,
        duplicateCount: plan.statusCounts.DUPLICATE, reviewCount: plan.statusCounts.REVIEW, errorCount: plan.statusCounts.ERROR,
        vouchersFileSha256: plan.vouchersSha256, aliquotsFileSha256: plan.aliquotsSha256, operationId,
        reimportedDeletedCount: plan.rows.filter((r) => r.reimportsDeleted).length,
    };
}

// ── Resultado de cada confirmación (operationId), desde el AuditLog ──

const IMPORT_ACTIONS = ["invoice.import", "invoice.import.failed"];

type AuditRow = { action: string; metadata: Prisma.JsonValue; createdAt: Date };

const metaOf = (r: AuditRow): Record<string, unknown> => (r.metadata && typeof r.metadata === "object" && !Array.isArray(r.metadata) ? (r.metadata as Record<string, unknown>) : {});
const num = (v: unknown) => (typeof v === "number" ? v : 0);
const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Resultado guardado en una fila invoice.import (mismo cálculo que planConfirm). */
export function appliedResult(meta: Record<string, unknown>): OperationResult {
    return { imported: num(meta.importedCount), turiva: num(meta.turivaCount), duplicates: num(meta.duplicateCount), notImported: num(meta.reviewCount) + num(meta.errorCount) };
}

function viewOf(operationId: string, rows: AuditRow[]): ImportOperationView {
    const applied = rows.find((r) => r.action === "invoice.import");
    const failed = rows.find((r) => r.action === "invoice.import.failed");
    const pick = applied ?? failed;
    if (!pick) return { operationId, status: "NOT_FOUND", at: null, category: null, format: null, result: null, failure: null };
    const m = metaOf(pick);
    return {
        operationId,
        status: applied ? "APPLIED" : "FAILED",
        at: pick.createdAt.toISOString(),
        category: str(m.category),
        format: str(m.format),
        result: applied ? appliedResult(m) : null,
        failure: applied ? null : { code: str(m.code) ?? "INTERNAL", httpStatus: typeof m.httpStatus === "number" ? m.httpStatus : null },
    };
}

const opWhere = (scope: ImportScope) => ({ organizationId: scope.organizationId, targetType: "Period", targetId: scope.periodId, action: { in: IMPORT_ACTIONS } });

/**
 * Estado de una operación del período, filtrado por organización y período
 * (ya autorizados por la ruta). APPLIED tiene prioridad sobre FAILED: un
 * reintento exitoso de la misma operación la deja aplicada.
 */
export async function findImportOperation(db: AuditReadDb, scope: ImportScope, operationId: string): Promise<ImportOperationView & { meta: Record<string, unknown> | null }> {
    const rows = await db.auditLog.findMany({
        where: { ...opWhere(scope), metadata: { path: ["operationId"], equals: operationId } },
        select: { action: true, metadata: true, createdAt: true },
        orderBy: { createdAt: "desc" },
    });
    const applied = rows.find((r) => r.action === "invoice.import");
    const failedAttemptIds = rows.filter((r) => r.action === "invoice.import.failed").map((r) => str(metaOf(r).attemptId)).filter((v): v is string => v !== null);
    return { ...viewOf(operationId, rows), failedAttemptIds, meta: applied ? metaOf(applied) : null };
}

/** Vista para la API, sin los metadatos crudos (huellas de archivos). */
export function publicOperationView(v: ImportOperationView & { meta?: unknown }): ImportOperationView {
    return { operationId: v.operationId, status: v.status, at: v.at, category: v.category, format: v.format, result: v.result, failure: v.failure, failedAttemptIds: v.failedAttemptIds ?? [] };
}

/** Últimas confirmaciones registradas del período (aplicadas y fallidas). */
export async function listImportOperations(db: AuditReadDb, scope: ImportScope, take = 10): Promise<ImportOperationView[]> {
    const rows = await db.auditLog.findMany({ where: opWhere(scope), select: { action: true, metadata: true, createdAt: true }, orderBy: { createdAt: "desc" }, take });
    return rows.map((r) => viewOf(str(metaOf(r).operationId) ?? "", [r]));
}

/** Huellas de los archivos recibidos, para comparar un reintento con la operación ya aplicada. */
export function requestFileHashes(files: ImportFiles) {
    return { vouchersSha256: sha256(files.vouchers), aliquotsSha256: sha256(files.aliquots) };
}

/** ¿El reintento trae lo mismo que la operación aplicada? */
export function sameOperation(meta: Record<string, unknown>, files: ImportFiles): boolean {
    const h = requestFileHashes(files);
    return meta.category === files.category && meta.format === (files.format ?? "LID_TXT") && meta.vouchersFileSha256 === h.vouchersSha256 && meta.aliquotsFileSha256 === h.aliquotsSha256;
}

export const OPERATION_REUSED_MESSAGE = "Ese identificador de operación ya se usó con otros archivos: generá la vista previa de nuevo.";

/**
 * Registra que la confirmación terminó con error (la transacción ya se
 * revirtió o no llegó a empezar): sólo operationId, attemptId (si vino),
 * libro, formato y código.
 * Best-effort: si no se puede escribir, no oculta el error original.
 */
export async function recordImportFailure(db: Pick<PrismaClient, "auditLog">, scope: ImportScope, actorProfileId: string, files: ImportFiles, operationId: string, err: unknown, attemptId: string | null = null): Promise<void> {
    const code = isAuthError(err) ? err.code : err instanceof Prisma.PrismaClientKnownRequestError ? err.code : "INTERNAL";
    const httpStatus = isAuthError(err) ? err.status : 500;
    try {
        await recordAudit(db, {
            organizationId: scope.organizationId,
            actorProfileId,
            action: "invoice.import.failed",
            targetType: "Period",
            targetId: scope.periodId,
            metadata: { operationId, ...(attemptId ? { attemptId } : {}), periodId: scope.periodId, category: files.category, format: files.format ?? "LID_TXT", code, httpStatus },
        });
    } catch (e) {
        console.info("[libro-iva-import] no se pudo registrar la falla: " + (e instanceof Error ? e.name : typeof e));
    }
}

// ── Serialización para la API (importes como string exacto; sin clave ni modelo) ──

const totalsJson = (t: SectionTotals) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, typeof v === "number" ? v : (v as Prisma.Decimal).toFixed(2)]));

export function serializePreview(r: PreviewResult) {
    const p = r.preview;
    return {
        token: r.token,
        periodOpen: r.periodOpen,
        format: r.format,
        category: p.category,
        turivaFile: p.turivaFile,
        fileErrors: p.fileErrors,
        rows: p.rows.map((row) => ({
            line: row.line, aliquotLines: row.aliquotLines, status: row.status, messages: row.messages,
            warnings: [...row.warnings.map((w) => w.message), ...row.notes], voucherCode: row.voucherCode, pointOfSale: row.pointOfSale,
            number: row.number, date: row.date, docType: row.docType, docNumber: row.docNumber, name: row.name, section: row.section,
            informedTotal: row.informedTotal?.toFixed(2) ?? null,
            taxedNet: row.model?.taxedNetAmount.toFixed(2) ?? null, vat: row.model?.totalVatAmount.toFixed(2) ?? null,
            total: row.model?.voucherTotalAmount.toFixed(2) ?? null, aliquots: row.model?.vatLines.length ?? null,
            deletedOn: row.deletedOn,
        })),
        /** Filas de importados eliminados de la app (para ofrecer volver a importarlos). */
        deletedCount: p.rows.filter((row) => row.deletedOn !== null).length,
        reimportDeleted: r.reimportDeleted,
        reconciliation: {
            files: p.reconciliation.files,
            informed: Object.fromEntries(Object.entries(p.reconciliation.informed).map(([k, v]) => [k, v.toFixed(2)])),
            statusCounts: p.reconciliation.statusCounts,
            importable: {
                GENERAL: totalsJson(p.reconciliation.importable.GENERAL),
                TURIVA: totalsJson(p.reconciliation.importable.TURIVA),
                CONSOLIDATED: totalsJson(p.reconciliation.importable.CONSOLIDATED),
            },
            byRate: Object.fromEntries(Object.entries(p.reconciliation.byRate).map(([k, v]) => [k, { net: v.net.toFixed(2), vat: v.vat.toFixed(2) }])),
            byVoucherType: p.reconciliation.byVoucherType.map((t) => ({ ...t, informedTotal: t.informedTotal.toFixed(2), signedTotal: t.signedTotal.toFixed(2) })),
            notImported: {
                REVIEW: totalsJson(p.reconciliation.notImported.REVIEW),
                DUPLICATE: totalsJson(p.reconciliation.notImported.DUPLICATE),
                ERROR: { count: p.reconciliation.notImported.ERROR.count, informedTotal: p.reconciliation.notImported.ERROR.informedTotal.toFixed(2) },
                reviewWithoutModel: p.reconciliation.notImported.reviewWithoutModel,
            },
            signBridge: {
                unsignedTotal: p.reconciliation.signBridge.unsignedTotal.toFixed(2),
                creditNotesTotal: p.reconciliation.signBridge.creditNotesTotal.toFixed(2),
                creditNotesCount: p.reconciliation.signBridge.creditNotesCount,
                signedTotal: p.reconciliation.signBridge.signedTotal.toFixed(2),
            },
        },
    };
}
