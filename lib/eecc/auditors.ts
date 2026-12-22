import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { validateAuditor } from "./entity";
import { asValidation } from "./service";

/** Contadores del estudio que firman informes (Configuración → EECC). Nivel organización. */

type Tx = Prisma.TransactionClient;

export async function listAuditors(db: Tx, organizationId: string) {
    return db.studioAuditor.findMany({ where: { organizationId }, orderBy: [{ active: "desc" }, { fullName: "asc" }], select: { id: true, fullName: true, title: true, registration: true, cuit: true, email: true, active: true } });
}

const dup = (e: unknown) => typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";

export async function createAuditor(tx: Tx, organizationId: string, profileId: string, raw: unknown) {
    const v = asValidation(() => validateAuditor(raw));
    try {
        const row = await tx.studioAuditor.create({ data: { ...v, organizationId }, select: { id: true } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "eecc.auditor_create", targetType: "StudioAuditor", targetId: row.id, metadata: {} });
        return row;
    } catch (e) {
        if (dup(e)) throw new ConflictError("ya hay un contador con ese CUIT");
        throw e;
    }
}

export async function updateAuditor(tx: Tx, organizationId: string, profileId: string, auditorId: string, raw: unknown) {
    const v = asValidation(() => validateAuditor(raw));
    const found = await tx.studioAuditor.findFirst({ where: { id: auditorId, organizationId }, select: { id: true } });
    if (!found) throw new NotFoundError();
    try {
        await tx.studioAuditor.update({ where: { id: auditorId }, data: v });
    } catch (e) {
        if (dup(e)) throw new ConflictError("ya hay un contador con ese CUIT");
        throw e;
    }
    await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "eecc.auditor_update", targetType: "StudioAuditor", targetId: auditorId, metadata: { active: v.active } });
}
