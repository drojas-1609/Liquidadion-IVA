import "server-only";
import { Prisma, type PrismaClient } from "@prisma/client";
import { normalizeCuit } from "./cuit";
import { recordAudit } from "./auth/audit";
import { arcaActivitiesOf } from "./counterparty-profile";
import type { ArcaActivity, ArcaRecordData } from "./counterparty-input";

/**
 * Fichas automáticas de proveedores y clientes (decisión del estudio, 30/11/2026):
 *  - al importar compras o ventas, cada CUIT sin ficha recibe una ficha creada
 *    con los datos del comprobante (origen IMPORT, actividades PENDIENTES);
 *  - las actividades se completan desde el padrón de ARCA de a tandas (cupo de
 *    consultas del estudio); con ellas el libro de compras aplica las «Reglas de
 *    cuentas» por actividad;
 *  - una ficha existente no se toca, salvo que su última consulta a ARCA tenga
 *    más de ARCA_RECHECK_DAYS días: se vuelve a consultar y, si la actividad
 *    cambió, se actualiza y queda un aviso (y la auditoría) hasta marcarlo visto.
 * Sólo CUIT (tipo 80) válidos: consumidor final, DNI y otros documentos no
 * tienen actividades en el padrón y siguen yendo a la línea general.
 */
export const ARCA_RECHECK_DAYS = 30;
const DAY_MS = 86_400_000;

type Tx = Prisma.TransactionClient;
export interface SyncScope { organizationId: string; clientId: string }
export type BookCategory = "PURCHASES" | "SALES";

export interface ImportedCounterpartyRow {
    counterpartyDocType?: number | null;
    counterpartyDocNumber?: string | null;
    counterpartyName?: string | null;
    counterpartyVatConditionCode?: number | null;
}

export interface Candidate { docNumber: string; name: string; vatConditionCode: number | null }

/** CUIT válidos (tipo 80) de los comprobantes, uno por documento, con el primer nombre no vacío. */
export function importCandidates(rows: readonly ImportedCounterpartyRow[]): Candidate[] {
    const out = new Map<string, Candidate>();
    for (const r of rows) {
        if (r.counterpartyDocType !== 80 || !r.counterpartyDocNumber) continue;
        const cuit = normalizeCuit(r.counterpartyDocNumber);
        if (!cuit.ok) continue;
        const docNumber = cuit.value.replace(/-/g, "");
        if (docNumber !== r.counterpartyDocNumber) continue; // el comprobante guarda el CUIT sin guiones
        const name = (r.counterpartyName ?? "").trim().slice(0, 200);
        const prev = out.get(docNumber);
        if (!prev) out.set(docNumber, { docNumber, name, vatConditionCode: r.counterpartyVatConditionCode ?? null });
        else if (!prev.name && name) prev.name = name;
    }
    return [...out.values()];
}

/** Mismo conjunto de códigos de actividad (el orden y las descripciones no cuentan). */
export function sameActivities(a: readonly ArcaActivity[], b: readonly ArcaActivity[]): boolean {
    const ka = [...new Set(a.map((x) => x.code))].sort().join(",");
    const kb = [...new Set(b.map((x) => x.code))].sort().join(",");
    return ka === kb;
}

/**
 * Dentro de la transacción de la importación: crea las fichas que falten y
 * devuelve los ids de todas las fichas de esos CUIT (para volver a consultar
 * las que estén vencidas). No consulta ARCA.
 */
export async function ensureImportCounterparties(tx: Tx, scope: SyncScope, category: BookCategory, rows: readonly ImportedCounterpartyRow[], profileId: string, source: string): Promise<{ created: number; touchedIds: string[] }> {
    const cands = importCandidates(rows);
    if (cands.length === 0) return { created: 0, touchedIds: [] };
    const docs = cands.map((c) => c.docNumber);
    const existing = await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: { in: docs } }, select: { docNumber: true } });
    const have = new Set(existing.map((e) => e.docNumber));
    // Orden fijo de inserción: dos importaciones simultáneas del mismo cliente no se bloquean en ciclo sobre el índice único.
    const missing = cands.filter((c) => !have.has(c.docNumber)).sort((a, b) => a.docNumber.localeCompare(b.docNumber));
    let created = 0;
    if (missing.length > 0) {
        const r = await tx.clientCounterparty.createMany({
            data: missing.map((c) => ({
                organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: c.docNumber,
                name: c.name || `CUIT ${c.docNumber}`, vatConditionCode: c.vatConditionCode, category,
                origin: "IMPORT", arcaStatus: "PENDING", updatedById: profileId,
            })),
            skipDuplicates: true,
        });
        created = r.count;
        if (created > 0) await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "counterparty.import_create", targetType: "Client", targetId: scope.clientId, metadata: { category, created, source } });
    }
    const all = await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: { in: docs } }, select: { id: true } });
    return { created, touchedIds: all.map((a) => a.id) };
}

/** «Crear fichas desde los comprobantes»: lo mismo que la importación, con todo lo ya cargado del cliente. */
export async function createCounterpartiesFromInvoices(db: PrismaClient, scope: SyncScope, profileId: string): Promise<{ created: number }> {
    let created = 0;
    for (const category of ["PURCHASES", "SALES"] as const) {
        const groups = await db.invoice.groupBy({
            by: ["counterpartyDocType", "counterpartyDocNumber"],
            where: { organizationId: scope.organizationId, clientId: scope.clientId, category, counterpartyDocType: 80, counterpartyDocNumber: { not: null } },
            _max: { counterpartyName: true, counterpartyVatConditionCode: true },
        });
        const rows = groups.map((g) => ({ counterpartyDocType: g.counterpartyDocType, counterpartyDocNumber: g.counterpartyDocNumber, counterpartyName: g._max.counterpartyName, counterpartyVatConditionCode: g._max.counterpartyVatConditionCode }));
        for (let i = 0; i < rows.length; i += 2_000) {
            const r = await db.$transaction((tx) => ensureImportCounterparties(tx, scope, category, rows.slice(i, i + 2_000), profileId, "invoices"));
            created += r.created;
        }
    }
    return { created };
}

/** Varias actividades guardadas sin el orden de ARCA: no se sabe cuál es la principal y hay que volver a consultarlas. */
export function lacksArcaOrder(v: unknown): boolean {
    const acts = arcaActivitiesOf(v);
    return acts.length > 1 && acts.some((a) => a.order === undefined);
}

/** Fichas ya consultadas que conviene volver a consultar: sin la actividad principal, o sin ningún dato de ARCA (consultadas antes de que se guardaran). */
async function idsToComplete(db: Pick<PrismaClient, "clientCounterparty">, scope: SyncScope, now: number): Promise<string[]> {
    const rows = await db.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, arcaStatus: "OK" }, select: { id: true, arcaActivities: true, arcaCheckedAt: true, vatConditionCode: true, address: true, locality: true, province: true }, orderBy: { arcaCheckedAt: "asc" } });
    // Una hora de espera: si ARCA no informa ningún dato, la ficha no vuelve a pedirse en cada tanda.
    const noData = (r: (typeof rows)[number]) => r.vatConditionCode === null && !r.address && !r.locality && !r.province && (r.arcaCheckedAt?.getTime() ?? 0) < now - 3_600_000;
    return rows.filter((r) => lacksArcaOrder(r.arcaActivities) || noData(r)).map((r) => r.id);
}

export type ActivityLookupResult =
    | { kind: "FOUND"; activities: ArcaActivity[]; data?: ArcaRecordData }
    | { kind: "NOT_FOUND" }
    /** Falla de esa consulta (se reintenta en la próxima tanda). */
    | { kind: "ERROR" }
    /** No se puede seguir consultando ahora (sin configuración, cupo agotado, ARCA caído). */
    | { kind: "STOP"; reason: "NOT_CONFIGURED" | "RATE_LIMITED" | "UNAVAILABLE" };
export type ActivityLookup = (cuit: string) => Promise<ActivityLookupResult>;

export interface RefreshResult { checked: number; found: number; notFound: number; errors: number; changed: number; stopped: "NOT_CONFIGURED" | "RATE_LIMITED" | "UNAVAILABLE" | "BUDGET" | null; pending: number }

/**
 * Consulta en ARCA las actividades de las fichas pendientes y de las vencidas
 * (sólo las de `onlyIds` si se indica, p. ej. las tocadas por una importación),
 * hasta `max` consultas o `budgetMs`. Nunca lanza por un fallo de ARCA.
 */
export async function refreshArcaActivities(db: PrismaClient, scope: SyncScope, profileId: string, lookup: ActivityLookup, opts: { max: number; budgetMs: number; onlyIds?: readonly string[]; now?: () => number }): Promise<RefreshResult> {
    const now = opts.now ?? Date.now;
    const start = now();
    const staleBefore = new Date(start - ARCA_RECHECK_DAYS * DAY_MS);
    const base = { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80 };
    const select = { id: true, docNumber: true, arcaActivities: true, arcaStatus: true, arcaChange: true } as const;
    // Pendientes: primero las nunca intentadas, después las de intento más viejo (un CUIT que falla siempre no frena la cola).
    const pendingRows = await db.clientCounterparty.findMany({ where: { ...base, arcaStatus: "PENDING" }, select, orderBy: [{ arcaCheckedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }], take: opts.max });
    const reorderIds = pendingRows.length < opts.max ? (await idsToComplete(db, scope, start)).slice(0, opts.max - pendingRows.length) : [];
    const reorderRows = reorderIds.length > 0 ? await db.clientCounterparty.findMany({ where: { ...base, id: { in: reorderIds } }, select }) : [];
    const room = opts.max - pendingRows.length - reorderRows.length;
    const staleRows = room > 0
        ? await db.clientCounterparty.findMany({
            where: { ...base, NOT: { arcaStatus: "PENDING" }, OR: [{ arcaCheckedAt: null }, { arcaCheckedAt: { lt: staleBefore } }, { arcaStatus: "ERROR", arcaCheckedAt: { lt: new Date(start - DAY_MS) } }], id: { ...(opts.onlyIds ? { in: [...opts.onlyIds] } : {}), notIn: reorderIds } },
            select, orderBy: { arcaCheckedAt: { sort: "asc", nulls: "first" } }, take: room,
        })
        : [];
    const res: RefreshResult = { checked: 0, found: 0, notFound: 0, errors: 0, changed: 0, stopped: null, pending: 0 };
    let consecutiveErrors = 0;
    for (const f of [...pendingRows, ...reorderRows, ...staleRows]) {
        if (now() - start > opts.budgetMs) { res.stopped = "BUDGET"; break; }
        let r: ActivityLookupResult;
        try { r = await lookup(f.docNumber); } catch { r = { kind: "ERROR" }; }
        if (r.kind === "STOP") { res.stopped = r.reason; break; }
        res.checked++;
        const checkedAt = new Date(now());
        if (r.kind === "ERROR") {
            res.errors++;
            // Pendiente: sigue pendiente con la fecha del intento (rota al final de la cola). Ya consultada: ERROR, se reintenta al día siguiente.
            await db.clientCounterparty.update({ where: { id: f.id }, data: { arcaStatus: f.arcaStatus === "PENDING" ? "PENDING" : "ERROR", arcaCheckedAt: checkedAt } });
            if (++consecutiveErrors >= 2) { res.stopped = "UNAVAILABLE"; break; }
            continue;
        }
        consecutiveErrors = 0;
        if (r.kind === "NOT_FOUND") {
            res.notFound++;
            await db.clientCounterparty.update({ where: { id: f.id }, data: { arcaStatus: "NOT_FOUND", arcaCheckedAt: checkedAt } });
            continue;
        }
        res.found++;
        const previous = arcaActivitiesOf(f.arcaActivities);
        // ARCA sin actividades informadas: se conservan las que había (no es un cambio de actividad).
        const current = r.activities.length > 0 ? r.activities.slice(0, 20) : previous;
        const changed = previous.length > 0 && !sameActivities(previous, current);
        // Un aviso sin ver conserva su «antes» original.
        const pendingNotice = (f.arcaChange ?? null) as { previous?: unknown } | null;
        const noticePrevious = pendingNotice ? arcaActivitiesOf(pendingNotice.previous) : previous;
        await db.$transaction(async (tx) => {
            // Sólo se completa lo vacío, leído de nuevo: lo cargado a mano (aun recién) no se pisa.
            const cur = await tx.clientCounterparty.findUniqueOrThrow({ where: { id: f.id }, select: { name: true, vatConditionCode: true, address: true, locality: true, province: true } });
            const d = r.data;
            await tx.clientCounterparty.update({
                where: { id: f.id },
                data: {
                    ...(d ? {
                        ...(d.name && cur.name === `CUIT ${f.docNumber}` ? { name: d.name } : {}),
                        vatConditionCode: cur.vatConditionCode ?? d.vatConditionCode,
                        // El domicilio va junto: no se mezcla una calle cargada con la localidad de ARCA.
                        ...(!cur.address && !cur.locality && !cur.province ? { address: d.address, locality: d.locality, province: d.province } : {}),
                    } : {}),
                    arcaActivities: current.length > 0 ? (current as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                    arcaStatus: "OK", arcaCheckedAt: checkedAt,
                    ...(changed ? { arcaChange: { previous: noticePrevious, current, detectedAt: checkedAt.toISOString() } as unknown as Prisma.InputJsonValue } : {}),
                },
            });
            if (changed) {
                res.changed++;
                await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "counterparty.arca_change", targetType: "ClientCounterparty", targetId: f.id, metadata: { previous: previous.map((a) => a.code).join(","), current: current.map((a) => a.code).join(",") } });
            }
        });
    }
    res.pending = await db.clientCounterparty.count({ where: { ...base, arcaStatus: "PENDING" } }) + (await idsToComplete(db, scope, now())).length;
    if (res.checked > 0) await recordAudit(db, { organizationId: scope.organizationId, actorProfileId: profileId, action: "counterparty.arca_refresh", targetType: "Client", targetId: scope.clientId, metadata: { ...res, stopped: res.stopped ?? "" } });
    return res;
}

/** Marca como vistos los avisos de cambio de actividad (todos o los indicados). */
export async function acknowledgeArcaChanges(db: PrismaClient, scope: SyncScope, profileId: string, ids?: readonly string[]): Promise<number> {
    return db.$transaction(async (tx) => {
        const r = await tx.clientCounterparty.updateMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId, NOT: { arcaChange: { equals: Prisma.DbNull } }, ...(ids ? { id: { in: [...ids] } } : {}) },
            data: { arcaChange: Prisma.DbNull },
        });
        if (r.count > 0) await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: profileId, action: "counterparty.arca_change_ack", targetType: "Client", targetId: scope.clientId, metadata: { count: r.count } });
        return r.count;
    });
}

/** Resumen para la pantalla de Proveedores y clientes. */
export async function arcaSyncSummary(db: Pick<PrismaClient, "clientCounterparty">, scope: SyncScope) {
    const where = { organizationId: scope.organizationId, clientId: scope.clientId };
    // Una pendiente con fecha de intento ya se consultó y falló: hasta ahora sólo se informaba la cantidad.
    const failed: Prisma.ClientCounterpartyWhereInput = { ...where, OR: [{ arcaStatus: { in: ["ERROR", "NOT_FOUND"] } }, { arcaStatus: "PENDING", arcaCheckedAt: { not: null } }] };
    const [pending, unordered, changes, problemCount, problems] = await Promise.all([
        db.clientCounterparty.count({ where: { organizationId: scope.organizationId, clientId: scope.clientId, arcaStatus: "PENDING" } }),
        idsToComplete(db, scope, Date.now()),
        db.clientCounterparty.findMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId, NOT: { arcaChange: { equals: Prisma.DbNull } } },
            select: { id: true, name: true, docType: true, docNumber: true, category: true, arcaChange: true }, orderBy: { name: "asc" }, take: 50,
        }),
        db.clientCounterparty.count({ where: failed }),
        db.clientCounterparty.findMany({ where: failed, select: { id: true, name: true, docType: true, docNumber: true, category: true, arcaStatus: true, arcaCheckedAt: true }, orderBy: { name: "asc" }, take: 50 }),
    ]);
    return {
        pending: pending + unordered.length,
        problemCount,
        problems: problems.map((p) => ({
            id: p.id, name: p.name, docType: p.docType, docNumber: p.docNumber, category: p.category,
            reason: p.arcaStatus === "NOT_FOUND" ? "NOT_FOUND" as const : "ERROR" as const, checkedAt: p.arcaCheckedAt?.toISOString() ?? null,
        })),
        changes: changes.map((c) => {
            const ch = (c.arcaChange ?? {}) as { previous?: unknown; current?: unknown; detectedAt?: unknown };
            return { id: c.id, name: c.name, docType: c.docType, docNumber: c.docNumber, category: c.category, previous: arcaActivitiesOf(ch.previous), current: arcaActivitiesOf(ch.current), detectedAt: typeof ch.detectedAt === "string" ? ch.detectedAt : null };
        }),
    };
}
