import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { sendNotice, type Notice, type NoticeStatus } from "../mail/notice-mailer";

/**
 * Reapertura de un ejercicio cerrado. Exige el motivo y un contador firmante
 * asignado al ejercicio con su correo: queda una fila FiscalYearReopening y,
 * después de confirmar la transacción, se le manda el aviso. Si el aviso no
 * sale (correo sin configurar, destinatario fuera de la lista, falla del
 * proveedor), el ejercicio queda reabierto igual y el aviso se puede reintentar.
 * Los ejercicios con EECC emitidos (ISSUED) no se reabren.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;
export interface ReopenScope { organizationId: string; clientId: string; profileId: string }
export type Sender = (n: Notice) => Promise<NoticeStatus>;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const dmy = (d: Date) => iso(d).split("-").reverse().join("/");

export function parseReopenReason(raw: unknown): string {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 10) throw new ValidationError("Explicá el motivo de la reapertura (al menos 10 caracteres): va en el aviso al contador firmante.", "reason");
    if (reason.length > 1000) throw new ValidationError("El motivo admite hasta 1000 caracteres.", "reason");
    return reason;
}

export async function reopenFiscalYear(tx: Tx, scope: ReopenScope, fiscalYearId: string, raw: unknown) {
    const reason = parseReopenReason(raw);
    const fy = await tx.fiscalYear.findFirst({
        where: { id: fiscalYearId, organizationId: scope.organizationId, clientId: scope.clientId },
        select: { id: true, name: true, endDate: true, status: true, eeccIssuedAt: true, auditor: { select: { id: true, fullName: true, email: true, active: true } } },
    });
    if (!fy) throw new NotFoundError();
    if (fy.status === "ISSUED" || fy.eeccIssuedAt) throw new ConflictError(`los EECC de «${fy.name}» ya se emitieron: el ejercicio no se reabre`);
    if (fy.status !== "CLOSED") throw new ConflictError(`el ejercicio «${fy.name}» no está cerrado`);
    if (!fy.auditor) throw new ConflictError("antes de reabrir, asigná el contador firmante del ejercicio (Datos para EECC → Ejercicio)");
    if (!fy.auditor.email) throw new ConflictError(`cargá el correo de ${fy.auditor.fullName} en Configuración → Contadores que firman: recibe el aviso de la reapertura`);
    const w = await tx.fiscalYear.updateMany({ where: { id: fy.id, organizationId: scope.organizationId, status: "CLOSED" }, data: { status: "OPEN" } });
    if (w.count === 0) throw new ConflictError(`el ejercicio «${fy.name}» cambió de estado: volvé a intentarlo`);
    const row = await tx.fiscalYearReopening.create({
        data: { organizationId: scope.organizationId, clientId: scope.clientId, fiscalYearId: fy.id, reason, reopenedById: scope.profileId, auditorId: fy.auditor.id },
        select: { id: true },
    });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "fiscal_year.reopen", targetType: "FiscalYear", targetId: fy.id, metadata: { endDate: iso(fy.endDate), reopeningId: row.id } });
    return { reopeningId: row.id };
}

/** Texto del aviso. Sin importes: cliente, ejercicio, quién, cuándo y por qué. */
export function reopenNotice(d: { to: string; auditorName: string; clientName: string; clientCuit: string; fyName: string; startDate: Date; endDate: Date; actor: string; reopenedAt: Date; reason: string }): Notice {
    const when = d.reopenedAt.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "short", timeStyle: "short" });
    return {
        to: d.to,
        subject: `Reapertura del ejercicio «${d.fyName}» · ${d.clientName}`,
        text: [
            `${d.auditorName}:`,
            "",
            `Se reabrió un ejercicio cerrado del que sos contador firmante.`,
            "",
            `Cliente: ${d.clientName} (CUIT ${d.clientCuit})`,
            `Ejercicio: ${d.fyName}, del ${dmy(d.startDate)} al ${dmy(d.endDate)}`,
            `Reabierto por: ${d.actor}`,
            `Fecha y hora: ${when}`,
            "",
            "Motivo:",
            d.reason,
            "",
            "Mientras siga abierto, sus fechas admiten asientos nuevos, cambios y bajas. La apertura del ejercicio siguiente puede quedar desactualizada: revisala antes de volver a cerrarlo.",
        ].join("\n"),
    };
}

/** Manda (o reintenta) el aviso de una reapertura. Fuera de la transacción de la reapertura. */
export async function deliverReopenNotice(db: PrismaClient, scope: ReopenScope, reopeningId: string, send: Sender = (n) => sendNotice(n)): Promise<NoticeStatus> {
    const r = await db.fiscalYearReopening.findFirst({
        where: { id: reopeningId, organizationId: scope.organizationId, clientId: scope.clientId },
        select: {
            id: true, reason: true, reopenedAt: true, reopenedById: true, noticeStatus: true, noticeAttempts: true, fiscalYearId: true,
            auditor: { select: { fullName: true, email: true } },
            fiscalYear: { select: { name: true, startDate: true, endDate: true } },
            client: { select: { name: true, cuit: true } },
        },
    });
    if (!r) throw new NotFoundError();
    if (r.noticeStatus === "SENT") throw new ConflictError("el aviso de esta reapertura ya se envió");
    if (!r.auditor.email) throw new ConflictError(`cargá el correo de ${r.auditor.fullName} en Configuración → Contadores que firman`);
    // Toma el intento: dos clics simultáneos no mandan dos correos.
    const claim = await db.fiscalYearReopening.updateMany({ where: { id: r.id, noticeAttempts: r.noticeAttempts, noticeStatus: { not: "SENT" } }, data: { noticeAttempts: { increment: 1 } } });
    if (claim.count === 0) throw new ConflictError("el aviso se está enviando: actualizá la pantalla");
    const actor = await db.profile.findUnique({ where: { id: r.reopenedById }, select: { fullName: true, email: true } });
    const status = await send(reopenNotice({
        to: r.auditor.email, auditorName: r.auditor.fullName, clientName: r.client.name, clientCuit: r.client.cuit,
        fyName: r.fiscalYear.name, startDate: r.fiscalYear.startDate, endDate: r.fiscalYear.endDate,
        actor: actor?.fullName?.trim() || actor?.email || "un usuario del estudio", reopenedAt: r.reopenedAt, reason: r.reason,
    }));
    await db.$transaction(async (tx) => {
        await tx.fiscalYearReopening.update({ where: { id: r.id }, data: { noticeStatus: status, noticeSentAt: status === "SENT" ? new Date() : null } });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "fiscal_year.reopen_notice", targetType: "FiscalYear", targetId: r.fiscalYearId, metadata: { reopeningId: r.id, status, attempt: r.noticeAttempts + 1 } });
    });
    return status;
}

export async function listReopenings(db: Db, scope: Omit<ReopenScope, "profileId">, fiscalYearId: string) {
    const rows = await db.fiscalYearReopening.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, fiscalYearId },
        orderBy: { reopenedAt: "desc" },
        select: { id: true, reason: true, reopenedAt: true, reopenedById: true, noticeStatus: true, noticeAttempts: true, noticeSentAt: true, auditor: { select: { fullName: true } } },
    });
    const people = await db.profile.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.reopenedById))] } }, select: { id: true, fullName: true, email: true } });
    const name = new Map(people.map((p) => [p.id, p.fullName?.trim() || p.email]));
    return rows.map((r) => ({
        id: r.id, reason: r.reason, reopenedAt: r.reopenedAt.toISOString(), reopenedBy: name.get(r.reopenedById) ?? "—",
        auditor: r.auditor.fullName, noticeStatus: r.noticeStatus, noticeAttempts: r.noticeAttempts, noticeSentAt: r.noticeSentAt?.toISOString() ?? null,
    }));
}
