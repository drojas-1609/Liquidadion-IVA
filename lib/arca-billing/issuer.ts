import "server-only";
import { PDFDocument } from "pdf-lib";
import type { Prisma, PrismaClient } from "@prisma/client";
import prisma from "../prisma";
import { recordAudit } from "../auth/audit";
import { ConflictError, ValidationError } from "../auth/errors";
import { arcaQuotaRules, postgresQuotaStore } from "../arca-padron/quota-store";
import { productionLookupEnabled } from "../arca-padron/production-switch";
import { defaultLookupDeps } from "../arca-padron/service";
import { certificateCuit, checkIssuer, type IssuerCheck, type IssuerStatus } from "./issuer-check";
import type { BillingService } from "./services";
import type { IssuerPrint } from "./voucher-pdf";
import { isDate } from "./voucher";

export interface IssuerScope { organizationId: string; clientId: string; targetCuit: string }
export interface IssuerView { service: BillingService; status: IssuerStatus; points: number[]; point: number | null; checkedAt: string; enabled: boolean; print: IssuerPrint | null }

/** Lo comprobado con otro CUIT del cliente o con otro certificado ya no vale. */
export async function issuerViews(scope: IssuerScope, representative: string | null = certificateCuit(), db: PrismaClient = prisma): Promise<IssuerView[]> {
    if (!representative) return [];
    const rows = await db.billingIssuer.findMany({ where: { clientId: scope.clientId, organizationId: scope.organizationId, targetCuit: scope.targetCuit, representativeCuit: representative } });
    return rows.map((r) => ({ service: r.service as BillingService, status: r.status as IssuerStatus, points: r.points, point: r.point, checkedAt: r.checkedAt.toISOString(), enabled: r.enabled, print: r.print as unknown as IssuerPrint | null }));
}

const waitText = (seconds: number) => seconds < 90 ? "en un minuto" : seconds < 3600 ? `en ${Math.ceil(seconds / 60)} minutos` : `en ${Math.ceil(seconds / 3600)} horas`;

export function checkMessage(result: Exclude<IssuerCheck, { kind: "RESULT" }>): string {
    switch (result.kind) {
        case "NOT_CONFIGURED": return "La conexión con ARCA no está habilitada acá. Sólo funciona en producción.";
        case "CERTIFICATE": return "ARCA no autorizó al certificado del estudio para este servicio. Falta asociarlo en el Administrador de Relaciones del estudio.";
        case "RETRY_LATER": return `ARCA todavía no permite otra consulta. Probá de nuevo ${waitText(result.seconds)}.`;
        case "ERROR": return `No se pudo comprobar en ARCA (${result.code}). Probá de nuevo en unos minutos.`;
    }
}

/** Freno del estudio e interruptor general: los mismos que ya usa la consulta al padrón. */
async function guardedCheck(scope: IssuerScope, profileId: string, service: BillingService): Promise<IssuerCheck> {
    const deps = defaultLookupDeps();
    if (!deps.production || !(await productionLookupEnabled(scope.organizationId))) return { kind: "NOT_CONFIGURED" };
    const quota = await postgresQuotaStore().consume(arcaQuotaRules({ profileId, organizationId: scope.organizationId, certificateKey: deps.production.certificateKey }, deps.production.quotas));
    if (!quota.ok) return { kind: "RETRY_LATER", seconds: Math.max(1, Math.ceil(quota.retryAfterMs / 1000)) };
    return checkIssuer({ cuit: scope.targetCuit, service }, deps);
}

export async function verifyIssuer(scope: IssuerScope, profileId: string, service: BillingService, check = guardedCheck, representative: string | null = certificateCuit(), db: PrismaClient = prisma): Promise<void> {
    const result = representative ? await check(scope, profileId, service) : { kind: "NOT_CONFIGURED" as const };
    if (result.kind !== "RESULT" || !representative) throw new ConflictError(checkMessage(result as Exclude<IssuerCheck, { kind: "RESULT" }>));
    const { organizationId, clientId, targetCuit } = scope;
    await db.$transaction(async (tx) => {
        const previous = await tx.billingIssuer.findFirst({ where: { clientId, organizationId, service, targetCuit, representativeCuit: representative }, select: { point: true, enabled: true } });
        const point = previous?.point && result.points.includes(previous.point) ? previous.point : null;
        const data = {
            organizationId, targetCuit, representativeCuit: representative, status: result.status, points: result.points,
            // Sin delegación o sin ese punto de venta no se puede seguir emitiendo.
            point, enabled: point !== null && previous?.enabled === true, checkedAt: new Date(), checkedById: profileId,
        };
        await tx.billingIssuer.upsert({ where: { clientId_service: { clientId, service } }, create: { clientId, service, ...data }, update: data });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.billing_issuer", targetType: "Client", targetId: clientId, metadata: { service, status: result.status } });
    });
}

export async function chooseIssuerPoint(scope: IssuerScope, profileId: string, service: BillingService, point: number, representative: string | null = certificateCuit(), db: PrismaClient = prisma): Promise<void> {
    if (!Number.isInteger(point) || point < 1 || point > 99998) throw new ValidationError("Elegí un punto de venta.", "point");
    const { organizationId, clientId, targetCuit } = scope;
    await db.$transaction(async (tx) => {
        const { count } = await tx.billingIssuer.updateMany({ where: { clientId, organizationId, service, targetCuit, representativeCuit: representative ?? "", status: "OK", points: { has: point } }, data: { point } });
        if (!count) throw new ConflictError("Ese punto de venta ya no está disponible. Comprobá de nuevo en ARCA.");
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.billing_issuer", targetType: "Client", targetId: clientId, metadata: { service, status: "OK", point } });
    });
}

/** Activa o apaga la emisión real de un servicio: facturas del país o de exportación. */
export async function setIssuerEnabled(scope: IssuerScope, profileId: string, service: BillingService, enabled: boolean, print: unknown, representative: string | null = certificateCuit(), db: PrismaClient = prisma): Promise<void> {
    const { organizationId, clientId, targetCuit } = scope;
    let data: Prisma.BillingIssuerUpdateManyMutationInput = { enabled };
    if (enabled) {
        const p = (print && typeof print === "object" ? print : {}) as Record<string, unknown>;
        const text = (key: keyof IssuerPrint, max: number, message: string) => { const v = typeof p[key] === "string" ? (p[key] as string).trim() : ""; if (!v || v.length > max) throw new ValidationError(message, key); return v; };
        const value: IssuerPrint = {
            name: text("name", 200, "Falta la razón social."), address: text("address", 300, "Falta el domicilio comercial."),
            grossIncome: text("grossIncome", 40, "Falta el número de Ingresos Brutos (o «Exento»)."), activityStart: text("activityStart", 10, "Falta la fecha de inicio de actividades."),
        };
        if (!/^(19|20)\d\d-\d\d-\d\d$/.test(value.activityStart) || !isDate(value.activityStart.replace(/^19/, "20"))) throw new ValidationError("Revisá la fecha de inicio de actividades.", "activityStart");
        data = { enabled, print: value as unknown as Prisma.InputJsonValue };
    }
    await db.$transaction(async (tx) => {
        if (enabled) {
            // Reactivar con otros datos no borra el logo.
            const rows = await tx.billingIssuer.findMany({ where: { clientId, organizationId, targetCuit }, select: { print: true } }), logo = rows.map((r) => (r.print as IssuerPrint | null)?.logo).find(Boolean);
            if (logo) data.print = { ...(data.print as Prisma.InputJsonObject), logo };
        }
        const { count } = await tx.billingIssuer.updateMany({ where: { clientId, organizationId, service, targetCuit, ...(enabled ? { representativeCuit: representative ?? "", status: "OK", point: { not: null } } : {}) }, data });
        if (!count) throw new ConflictError("Primero comprobá la delegación en ARCA y elegí el punto de venta.");
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.billing_issuer", targetType: "Client", targetId: clientId, metadata: { service, enabled } });
    });
}

const MAX_LOGO = 150_000;
/** Cambia o quita (null) el logo que se imprime en los comprobantes. Recibe un JPG en base64, ya achicado por la pantalla. */
export async function setIssuerLogo(scope: IssuerScope, profileId: string, logo: unknown, db: PrismaClient = prisma): Promise<void> {
    if (logo !== null) {
        const bad = () => new ValidationError("No se pudo leer la imagen. Elegí un logo en PNG o JPG.", "logo");
        if (typeof logo !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(logo) || !logo.startsWith("/9j/")) throw bad();
        if (logo.length > MAX_LOGO) throw new ValidationError("El logo es muy pesado. Probá con una imagen más simple.", "logo");
        await PDFDocument.create().then((d) => d.embedJpg(logo)).catch(() => { throw bad(); });
    }
    const { organizationId, clientId, targetCuit } = scope, where = { clientId, organizationId, targetCuit };
    await db.$transaction(async (tx) => {
        // El mismo logo para las facturas del país y las de exportación.
        const rows = (await tx.billingIssuer.findMany({ where, select: { service: true, print: true } })).filter((r) => r.print);
        if (!rows.length) throw new ConflictError("Primero hay que activar la emisión.");
        for (const r of rows) await tx.billingIssuer.updateMany({ where: { ...where, service: r.service }, data: { print: { ...(r.print as Prisma.InputJsonObject), logo: logo as string | null } } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.billing_issuer", targetType: "Client", targetId: clientId, metadata: { logo: logo !== null } });
    });
}
