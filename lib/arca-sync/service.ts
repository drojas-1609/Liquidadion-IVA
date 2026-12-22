import {newPeriod,destination} from "../dero-period";
import { scheduledPeriod } from "./calendar";
import { storedInitialData, usesPortalIva } from "./initial-data";
import prisma from "../prisma";
import { credentialKey } from "./credential-crypto";
import { ARCA_WORKER_PATH, syncCredentials, syncOrigin } from "./auth";
import { Prisma, type Role } from "@prisma/client";
import { effectivePermissions, modulesAllow } from "../auth/permissions";
import { ROLES_CONFIG, ROLES_CREATE } from "../auth/roles";
import { ARCA_SYNC_AWAITING, ARCA_SYNC_SOURCES, ARCA_SYNC_TERMINAL, isScheduledDay, scheduleDate } from "./calendar";

/** Estados desde los que «Importar {fuente}» vuelve a descargar una sola fuente. */
const REQUEUEABLE = ["FAILED", "AUTH_REQUIRED", "DONE", "EMPTY", "REVIEW", "DISCARDED", "IDLE"];
const terminal = new Set<string>(ARCA_SYNC_TERMINAL);
const sourceOrder = new Map<string, number>(ARCA_SYNC_SOURCES.map((source, index) => [source, index]));

export function connectorConfig() {
    const origin = syncOrigin();
    const token = process.env.ARCA_SYNC_CONNECTOR_TOKEN;
    return origin && token && token.length >= 32 && (process.env.ARCA_SYNC_CREDENTIALS || credentialKey())
        ? { url: new URL(ARCA_WORKER_PATH, origin), token } : null;
}

async function canImport(profileId: string, organizationId: string, clientId: string, roles: readonly Role[]) {
    const member = await prisma.membership.findUnique({
        where: { profileId_organizationId: { profileId, organizationId } },
        select: { id: true, status: true, role: true, clientScope: true, modules: true },
    });
    if (!member || member.status !== "ACTIVE" || !roles.includes(member.role)) return false;
    const permissions = effectivePermissions(member);
    if (!modulesAllow(permissions.modules, "IVA")) return false;
    if (permissions.clientScope === "ALL") return true;
    return Boolean(await prisma.membershipClient.findUnique({
        where: { membershipId_clientId: { membershipId: member.id, clientId } },
        select: { clientId: true },
    }));
}

export function hasClientCredential(client: { id: string; cuit: string; arcaCredentials: { targetCuit: string }[] }) {
    const cuit = client.cuit.replace(/\D/g, "");
    return client.arcaCredentials.length
        ? Boolean(credentialKey() && client.arcaCredentials.some((row) => row.targetCuit === cuit))
        : Boolean(syncCredentials(cuit, client.id));
}

export async function getSyncStatus(periodId: string, clientId: string) {
    const [schedule, latest, client, period, vat] = await Promise.all([
        prisma.arcaSyncSchedule.findUnique({ where: { clientId }, select: { enabled: true, extraDays: true } }),
        prisma.arcaSyncTask.findFirst({
            where: { periodId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { runKey: true },
        }),
        prisma.client.findUnique({ where: { id: clientId }, select: { id: true, cuit: true, condition: true, arcaInitialData: true, arcaCredentials: { select: { targetCuit: true } } } }),
        prisma.arcaPeriodSetting.findUnique({ where: { periodId }, select: { initialData: true } }),
        prisma.periodVatSettings.findUnique({ where: { periodId }, select: { turivaIncluded: true, creditProrationMode: true } }),
    ]);
    const tasks = latest ? await prisma.arcaSyncTask.findMany({
        where: { periodId, runKey: latest.runKey },
        select: { id: true, createdAt: true, source: true, status: true, downloaded: true, imported: true, duplicates: true, pending: true, errorCode: true, issues: true, preview: true, updatedAt: true, _count: { select: { files: true } } },
    }) : [];
    // Solo metadatos de corridas anteriores, sin archivos ni datos fiscales de las filas.
    const history = latest ? await prisma.arcaSyncTask.findMany({
        where: { periodId, clientId, runKey: { not: latest.runKey } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 12,
        select: { id: true, createdAt: true, source: true, status: true, downloaded: true, imported: true,
            duplicates: true, pending: true, errorCode: true },
    }) : [];
    tasks.sort((a, b) => sourceOrder.get(a.source)! - sourceOrder.get(b.source)!);
    return {
        history, schedule, configured: Boolean(connectorConfig() && client && hasClientCredential(client)),
        // Datos iniciales de IVA Simple: sólo para clientes que consultan el Portal IVA.
        // La configuración de IVA del período se muestra para comparar, nunca se cambia sola.
        initialData: {
            required: usesPortalIva(client?.condition),
            period: storedInitialData(period?.initialData),
            client: storedInitialData(client?.arcaInitialData),
            vatSettings: { turivaIncluded: vat?.turivaIncluded ?? false, creditProrationMode: vat?.creditProrationMode ?? "NONE" },
        },
        // correctable: el archivo sigue guardado y las filas pendientes se pueden revisar y corregir.
        tasks: tasks.map(({ _count, ...task }) => ({ ...task, correctable: _count.files > 0 && (task.status === "REVIEW" || task.status === "PREVIEW") })),
    };
}

export async function enqueueSync(periodId: string, organizationId: string, actorProfileId: string, runKey: string,
    only?: (typeof ARCA_SYNC_SOURCES)[number]) {
    const period = await prisma.period.findFirst({ where: { id: periodId, organizationId }, select: { clientId: true } });
    if (!period) return;
    const created = await prisma.arcaSyncTask.createMany({
        // Con `only`, las demás fuentes quedan sin pedir (IDLE) y cada una se importa con su botón.
        data: ARCA_SYNC_SOURCES.map((source) => ({ periodId, organizationId, clientId: period.clientId, actorProfileId, runKey, source,
            ...(only && source !== only ? { status: "IDLE" } : {}) })),
        skipDuplicates: true,
    });
    if (!created.count) return;
    // Una corrida nueva reemplaza a las anteriores: se borran sus archivos (vistas
    // previas sin confirmar y pendientes por corregir) y nada de ellas se incorpora.
    await prisma.arcaSyncFile.deleteMany({ where: { task: { periodId, runKey: { not: runKey } } } });
    await prisma.arcaSyncTask.updateMany({ where: { periodId, runKey: { not: runKey }, status: "PREVIEW" }, data: { status: "DISCARDED" } });
}

/**
 * «Importar {fuente}»: vuelve a descargar sólo esa fuente dentro de la corrida
 * actual (las demás no cambian). Un clic desactualizado nunca reemplaza una
 * vista previa ni una descarga en curso. El archivo guardado de la fuente se
 * borra: la descarga nueva lo reemplaza.
 */
export async function importSource(periodId: string, organizationId: string, actorProfileId: string,
    task: { id: string; source: string; status: string; updatedAt: Date }) {
    if (!sourceOrder.has(task.source) || !REQUEUEABLE.includes(task.status)) return false;
    const result = await prisma.arcaSyncTask.updateMany({
        where: { id: task.id, source: task.source, periodId, organizationId, status: task.status,
            updatedAt: task.updatedAt, period: { status: "OPEN" } },
        data: { status: "PENDING", actorProfileId, leaseUntil: null, errorCode: null,
            downloaded: null, imported: null, duplicates: null, pending: 0, preview: Prisma.DbNull },
    });
    if (result.count !== 1) return false;
    await prisma.arcaSyncFile.deleteMany({ where: { taskId: task.id } });
    return true;
}

/** Primera importación del período pedida para una sola fuente. */
export async function startSourceSync(periodId: string, organizationId: string, actorProfileId: string, source: string) {
    const only = ARCA_SYNC_SOURCES.find((s) => s === source);
    if (!only) return false;
    if (await prisma.arcaSyncTask.count({ where: { periodId } })) return false;
    await enqueueSync(periodId, organizationId, actorProfileId, `manual-${Math.floor(Date.now() / 1000)}`, only);
    return true;
}

/**
 * «Importar ahora» descarga siempre las cuatro fuentes en una corrida nueva,
 * aunque la anterior haya dejado alguna fallida (para reintentar sólo una está
 * «Reintentar solo …»). Sólo espera si hay una descarga en curso o una vista
 * previa sin resolver.
 */
export async function startManualSync(periodId: string, organizationId: string, actorProfileId: string) {
    const open = await prisma.arcaSyncTask.findMany({
        where: { periodId, status: { notIn: [...terminal] } }, select: { status: true },
    });
    if (open.some((task) => task.status === "PENDING" || task.status === "RUNNING")) return "RUNNING" as const;
    if (open.some((task) => (ARCA_SYNC_AWAITING as readonly string[]).includes(task.status))) return "AWAITING_DECISION" as const;
    // El bucket absorbe el doble clic simultáneo sin impedir una nueva corrida posterior.
    const runKey = `manual-${Math.floor(Date.now() / 1000)}`;
    await enqueueSync(periodId, organizationId, actorProfileId, runKey);
    return "STARTED" as const;
}

export async function enqueueScheduledSyncs(now: Date) {
    if (!connectorConfig()) return;
    const date = scheduleDate(now);
    const schedules = await prisma.arcaSyncSchedule.findMany({
        where: { enabled: true }, include: { client: { select: { id: true, cuit: true, arcaCredentials: { select: { targetCuit: true } }, periods: {
            where: { ...scheduledPeriod(date), status: "OPEN" }, select: { id: true }, take: 1,
        } } } },
    });
    for (const schedule of schedules) {
        let period = schedule.client.periods[0];
        if (!isScheduledDay(date, schedule.extraDays) || !hasClientCredential(schedule.client)) continue;
        if (await canImport(schedule.actorProfileId, schedule.organizationId, schedule.clientId, ROLES_CONFIG)) {
            if(!period){
                const {organizationId,clientId,actorProfileId}=schedule;
                const ym=scheduledPeriod(date);
                const last=await prisma.period.findFirst({where:{organizationId,clientId},orderBy:[{year:"desc"},{month:"desc"}]});
                if(destination(ym,null,last)!=="create")continue;
                try {
                    const id=await prisma.$transaction(tx=>newPeriod(tx,{clientId,organizationId,actorProfileId},ym),{maxWait:5000,timeout:10000});
                    period={id};
                } catch(error) {
                    if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==="P2002")continue;
                    if(error instanceof Error&&error.message.startsWith("Cambió el último período"))continue;
                    throw error;
                }
            }
            await enqueueSync(period.id, schedule.organizationId, schedule.actorProfileId, date.key);
        }
    }
}

export async function runNextSyncTask(periodId?: string) {
    const config = connectorConfig();
    if (!config) return false;
    const now = new Date();
    const available = [{ status: "PENDING" }, { status: "RUNNING", leaseUntil: { lt: now } }];
    // La carga del Libro IVA usa la misma sesión de ARCA: las descargas de ese cliente esperan.
    const filing = await prisma.arcaFilingRun.findMany({ where: { status: "RUNNING", leaseUntil: { gt: now } }, select: { clientId: true } });
    const candidates = await prisma.arcaSyncTask.findMany({
        where: { ...(periodId ? { periodId } : {}), clientId: { notIn: filing.map((run) => run.clientId) }, OR: available, period: { status: "OPEN" } },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: 4,
        include: { period: { select: { year: true, month: true, clientId: true, client: { select: { cuit: true } } } } },
    });
    if (!candidates.length) return false;
    const first = candidates[0];
    const task = candidates.find((item) => item.status === "RUNNING") ?? candidates.filter((item) => item.periodId === first.periodId && item.runKey === first.runKey)
        .sort((a, b) => sourceOrder.get(a.source)! - sourceOrder.get(b.source)!)[0];
    const leaseUntil = new Date(now.getTime() + 12 * 60_000);
    try {
        const claimed = await prisma.arcaSyncTask.updateMany({
            where: { id: task.id, OR: available }, data: { status: "RUNNING", leaseUntil },
        });
        if (!claimed.count) return false;
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return false;
        throw error;
    }
    try {
        if (!(await canImport(task.actorProfileId, task.organizationId, task.period.clientId, ROLES_CREATE))) {
            await prisma.arcaSyncTask.updateMany({
                where: { id: task.id, leaseUntil },
                data: { status: "FAILED", errorCode: "ACCESS_REVOKED", leaseUntil: null },
            });
            return true;
        }
        const response = await fetch(config.url, {
            method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
            body: JSON.stringify({ taskId: task.id, lease: leaseUntil.toISOString() }),
        });
        if (response.status !== 202) {
            console.warn("[arca-sync] dispatch status", response.status);
            throw new Error("DISPATCH_FAILED");
        }
    } catch {
        await prisma.arcaSyncTask.updateMany({
            where: { id: task.id, status: "RUNNING", leaseUntil },
            data: { status: "FAILED", errorCode: "DISPATCH_FAILED", leaseUntil: null },
        });
    }
    return true;
}
