import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { recordAudit } from "@/lib/auth/audit";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { FACPCE_INDEX_PAGE, FacpceIndexError, findIndexFileUrl, parseIndexWorkbook, planIndexImport, type IndexImportPlan } from "./facpce-index";

type Tx = Prisma.TransactionClient;
const MAX_PAGE = 2 * 1024 * 1024;
const MAX_FILE = 2 * 1024 * 1024;
const TIMEOUT_MS = 20000;

export type IndexImportResult = {
    status: "OK" | "FAILED";
    added: number;
    lastMonth: string | null;
    discrepancies: IndexImportPlan["discrepancies"];
    pendingMonth: string | null;
    nextPublication: string | null;
    errorCode: string | null;
    message: string | null;
};

/** Descarga con límite de tamaño y de tiempo; sólo del sitio de FACPCE y sin redirecciones. */
async function download(fetcher: typeof fetch, url: string, max: number): Promise<Buffer> {
    if (!url.startsWith("https://www.facpce.org.ar/")) throw new FacpceIndexError("DOWNLOAD", "dirección fuera del sitio de FACPCE");
    let res: Response;
    try {
        res = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": "Mozilla/5.0 (compatible; indices-facpce)" } });
    } catch {
        throw new FacpceIndexError("DOWNLOAD", "no se pudo conectar con el sitio de FACPCE");
    }
    if (!res.ok || !res.body) throw new FacpceIndexError("DOWNLOAD", `el sitio de FACPCE respondió ${res.status}`);
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > max) throw new FacpceIndexError("DOWNLOAD", "archivo demasiado grande");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { await reader.cancel(); throw new FacpceIndexError("DOWNLOAD", "archivo demasiado grande"); }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

const failure = (e: unknown): { errorCode: string; message: string } =>
    e instanceof FacpceIndexError ? { errorCode: e.code, message: e.message } : { errorCode: "UNEXPECTED", message: "error inesperado al leer los índices" };

/**
 * Lee la página de FACPCE, baja la planilla vigente y agrega los meses nuevos.
 * Un cambio en un mes ya cargado no se aplica: queda como discrepancia para el
 * estudio. Cada lectura (también las fallidas) queda registrada.
 */
export async function runIndexImport(
    db: PrismaClient,
    opts: { trigger: "SCHEDULED" | "MANUAL"; actor?: { profileId: string; organizationId: string }; fetcher?: typeof fetch },
): Promise<IndexImportResult> {
    const fetcher = opts.fetcher ?? fetch;
    if ((opts.trigger === "MANUAL") !== Boolean(opts.actor)) throw new Error("FACPCE_INDEX_ACTOR");
    let sourceUrl: string | null = null;
    let sha256: string | null = null;
    try {
        const html = (await download(fetcher, FACPCE_INDEX_PAGE, MAX_PAGE)).toString("utf8");
        sourceUrl = findIndexFileUrl(html);
        const file = await download(fetcher, sourceUrl, MAX_FILE);
        sha256 = createHash("sha256").update(file).digest("hex");
        const parsed = parseIndexWorkbook(file);
        return await db.$transaction(async (tx) => {
            const stored = (await tx.facpceIndex.findMany({ select: { month: true, value: true } })).map((r) => ({ month: r.month, value: r.value.toString() }));
            const plan = planIndexImport(stored, parsed);
            const lastMonth = parsed.values[parsed.values.length - 1].month;
            const row = await tx.facpceIndexImport.create({
                data: {
                    trigger: opts.trigger, actorProfileId: opts.actor?.profileId ?? null, status: "OK", sourceUrl, sha256, lastMonth,
                    added: plan.added.length, discrepancies: plan.discrepancies.length ? plan.discrepancies : undefined,
                    pendingMonth: parsed.pendingMonth, nextPublication: parsed.nextPublication ? new Date(`${parsed.nextPublication}T00:00:00Z`) : null,
                },
                select: { id: true },
            });
            // La tarea diaria y el botón pueden coincidir: un mes que ya cargó la otra lectura se saltea (el mes es la clave).
            const added = plan.added.length ? (await tx.facpceIndex.createMany({ data: plan.added.map((a) => ({ month: a.month, value: a.value, importId: row.id })), skipDuplicates: true })).count : 0;
            if (added !== plan.added.length) await tx.facpceIndexImport.update({ where: { id: row.id }, data: { added } });
            if (opts.actor) {
                await recordAudit(tx, { organizationId: opts.actor.organizationId, actorProfileId: opts.actor.profileId, action: "eecc.index_import", targetType: "FacpceIndexImport", targetId: row.id, metadata: { added, discrepancies: plan.discrepancies.length } });
            }
            return { status: "OK", added, lastMonth, discrepancies: plan.discrepancies, pendingMonth: parsed.pendingMonth, nextPublication: parsed.nextPublication, errorCode: null, message: null };
        }, { timeout: 30000 });
    } catch (e) {
        const f = failure(e);
        if (f.errorCode === "UNEXPECTED") console.error("[indices-facpce] error inesperado", e instanceof Error ? e.name : typeof e);
        await db.facpceIndexImport.create({ data: { trigger: opts.trigger, actorProfileId: opts.actor?.profileId ?? null, status: "FAILED", sourceUrl, sha256, errorCode: f.errorCode } });
        return { status: "FAILED", added: 0, lastMonth: null, discrepancies: [], pendingMonth: null, nextPublication: null, ...f };
    }
}

const ERROR_TEXT: Record<string, string> = {
    LINK_NOT_FOUND: "no se encontró la planilla del índice en la página de FACPCE",
    UNREADABLE: "no se pudo leer la planilla de FACPCE",
    LAYOUT: "la planilla de FACPCE cambió de formato",
    VALUES: "la planilla de FACPCE trae valores que no se pueden usar",
    DOWNLOAD: "no se pudo descargar desde el sitio de FACPCE",
    UNEXPECTED: "error inesperado al leer los índices",
};
export const indexErrorText = (code: string | null) => (code ? ERROR_TEXT[code] ?? code : null);

/** Serie cargada (más reciente primero) y estado de la última lectura. */
export async function loadIndexOverview(db: PrismaClient | Tx) {
    const [indices, lastImport, lastOk] = await Promise.all([
        db.facpceIndex.findMany({ orderBy: { month: "desc" }, select: { month: true, value: true, previousValue: true, revisedAt: true } }),
        db.facpceIndexImport.findFirst({ orderBy: { createdAt: "desc" } }),
        db.facpceIndexImport.findFirst({ where: { status: "OK" }, orderBy: { createdAt: "desc" } }),
    ]);
    const discrepancies = ((lastOk?.discrepancies as IndexImportPlan["discrepancies"] | null) ?? [])
        // Ya resuelta si el valor cargado coincide con el publicado.
        .filter((d) => { const cur = indices.find((i) => i.month === d.month); return cur && Number(cur.value.toString()) !== Number(d.published); });
    return {
        indices: indices.map((i) => ({ month: i.month, value: i.value.toString(), previousValue: i.previousValue?.toString() ?? null, revisedAt: i.revisedAt?.toISOString() ?? null })),
        lastImport: lastImport && {
            at: lastImport.createdAt.toISOString(), trigger: lastImport.trigger, status: lastImport.status, added: lastImport.added,
            lastMonth: lastImport.lastMonth, error: indexErrorText(lastImport.errorCode), sourceUrl: lastImport.sourceUrl,
        },
        pendingMonth: lastOk?.pendingMonth ?? null,
        nextPublication: lastOk?.nextPublication?.toISOString().slice(0, 10) ?? null,
        discrepancies,
    };
}

/**
 * Acepta el valor que FACPCE publica hoy para un mes ya cargado (revisión de la
 * serie). Sólo si la última lectura correcta lo informó como discrepancia; el
 * valor anterior queda guardado.
 */
export async function acceptIndexRevision(tx: Tx, actor: { profileId: string; organizationId: string }, raw: unknown) {
    const month = typeof raw === "object" && raw !== null ? (raw as { month?: unknown }).month : undefined;
    if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ValidationError("mes inválido", "month");
    const lastOk = await tx.facpceIndexImport.findFirst({ where: { status: "OK" }, orderBy: { createdAt: "desc" }, select: { discrepancies: true } });
    const d = ((lastOk?.discrepancies as IndexImportPlan["discrepancies"] | null) ?? []).find((x) => x.month === month);
    if (!d) throw new ConflictError("FACPCE no publicó otro valor para ese mes en la última lectura");
    const cur = await tx.facpceIndex.findUnique({ where: { month } });
    if (!cur) throw new NotFoundError();
    if (Number(cur.value.toString()) === Number(d.published)) return { month, value: cur.value.toString() };
    // TODO(E5): rechazar si el mes se usó en unos EECC ya emitidos.
    // Sólo si el valor sigue siendo el que se leyó (otra aceptación simultánea no se pisa).
    const done = await tx.facpceIndex.updateMany({ where: { month, value: cur.value }, data: { value: d.published, previousValue: cur.previousValue ?? cur.value, revisedAt: new Date() } });
    if (done.count !== 1) throw new ConflictError("el índice cambió mientras tanto: recargá la página");
    await recordAudit(tx, { organizationId: actor.organizationId, actorProfileId: actor.profileId, action: "eecc.index_revision_accept", targetType: "FacpceIndex", targetId: month, metadata: { month } });
    return { month, value: d.published };
}
