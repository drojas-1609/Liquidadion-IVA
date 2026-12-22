import { after, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { parseJsonBody, requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { ConflictError, ValidationError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_CREATE } from "@/lib/auth/roles";
import { parseExtraDays } from "@/lib/arca-sync/calendar";
import { getSyncStatus, importSource, runNextSyncTask, startManualSync, startSourceSync } from "@/lib/arca-sync/service";

type Context = { params: Promise<{ id: string }> };

export const GET = withApiAuthz(async (_request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { period } = await requirePeriodAccess(profileId, id, ROLES_CREATE);
    return NextResponse.json(await getSyncStatus(id, period.clientId));
});

export const PUT = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { period, organizationId } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    const body = await parseJsonBody(request) as { enabled?: unknown; extraDays?: unknown } | null;
    const extraDays = parseExtraDays(body?.extraDays);
    if (!extraDays || typeof body?.enabled !== "boolean") {
        throw new ValidationError("Elegí hasta dos días distintos del 25, entre el 1 y el 31.", "extraDays");
    }
    const settings = { enabled: body.enabled, extraDays, actorProfileId: profileId };
    await prisma.arcaSyncSchedule.upsert({
        where: { clientId: period.clientId },
        create: { ...settings, clientId: period.clientId, organizationId },
        update: settings,
    });
    return NextResponse.json(await getSyncStatus(id, period.clientId));
});

export const POST = withApiAuthz(async (_request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { period, organizationId } = await requirePeriodAccess(profileId, id, ROLES_CREATE);
    if (period.status !== "OPEN") throw new ConflictError("El período está cerrado.");
    const status = await getSyncStatus(id, period.clientId);
    if (!status.configured) {
        throw new ConflictError("Falta conectar el servicio de descarga de ARCA.");
    }
    // Primera importación del mes: la persona confirma los datos iniciales de IVA Simple del período.
    if (status.initialData.required && !status.initialData.period) {
        throw new ConflictError("Confirmá los datos iniciales de IVA Simple del período antes de importar.");
    }
    const params = new URL(_request.url).searchParams;
    const retry = params.get("retry");
    const source = params.get("source");
    let started;
    if (source !== null && retry === null) {
        // Primera importación del período, de una sola fuente.
        if (status.tasks.length || !await startSourceSync(id, organizationId, profileId, source)) {
            throw new ConflictError("La importación cambió. Actualizá el estado antes de importar.");
        }
        started = "STARTED";
    } else if (retry !== null || params.has("version")) {
        const task = status.tasks.find(t => t.id === retry);
        if (!task || task.updatedAt.toISOString() !== params.get("version") ||
            status.tasks.some(t => ["PENDING", "RUNNING", "CONFIRMING"].includes(t.status)) ||
            !await importSource(id, organizationId, profileId, task)) {
            throw new ConflictError("La importación cambió. Actualizá el estado antes de importar.");
        }
        started = "RETRIED";
    } else {
        started = await startManualSync(id, organizationId, profileId);
    }
    if (started === "AWAITING_DECISION") {
        throw new ConflictError("Hay una vista previa sin resolver: confirmá o descartá cada fuente antes de volver a descargar.");
    }
    after(async () => { await runNextSyncTask(id); });
    return NextResponse.json(await getSyncStatus(id, period.clientId), { status: 202 });
});
