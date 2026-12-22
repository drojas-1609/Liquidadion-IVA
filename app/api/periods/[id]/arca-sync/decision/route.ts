import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { parseJsonBody, requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { ConflictError, ValidationError } from "@/lib/auth/errors";
import { ROLES_CREATE } from "@/lib/auth/roles";
import { ARCA_SYNC_SOURCES } from "@/lib/arca-sync/calendar";
import { importerInvoke } from "@/lib/arca-sync/importer-invoke";
import { confirmStoredPreview } from "@/lib/arca-sync/confirm";
import { buildSyncPreview, ImportRejectedError } from "@/lib/arca-sync/preview-run";
import { parseCorrections } from "@/lib/libro-iva-import/request";
import type { SyncPreviewSummary } from "@/lib/arca-sync/preview";
import { getSyncStatus } from "@/lib/arca-sync/service";

type Context = { params: Promise<{ id: string }> };

const json = (value: SyncPreviewSummary) => value as unknown as Prisma.InputJsonValue;

// POST /api/periods/[id]/arca-sync/decision — la persona resuelve la vista
// previa de UNA fuente descargada de ARCA:
//  - { source, action: "confirm", consumerFinalLegend? } incorpora las filas
//    aptas con el importador existente. Antes recalcula la vista previa: si ya
//    no coincide con la que se mostró, no escribe y responde 409 con la nueva.
//  - { source, action: "discard" } descarta la descarga sin incorporar nada.
//  - { source, action: "revise", corrections } recalcula la vista previa de las
//    filas pendientes con las correcciones que eligió la persona; después se
//    confirma como cualquier vista previa (lo ya incorporado queda como duplicado).
// El archivo se conserva mientras queden filas pendientes, para poder corregirlas,
// y se borra al resolverlas todas o al descartar. Ventas y compras no se incorporan
// sin confirmar; retenciones y percepciones sin observaciones se guardan solas
// (app/api/internal/arca-sync).
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { period } = await requirePeriodAccess(profileId, id, ROLES_CREATE);
    const body = await parseJsonBody(request) as { source?: unknown; action?: unknown; consumerFinalLegend?: unknown; corrections?: unknown } | null;
    const source = ARCA_SYNC_SOURCES.find((value) => value === body?.source);
    if (!source) throw new ValidationError("Fuente inválida.", "source");
    if (body?.action !== "confirm" && body?.action !== "discard" && body?.action !== "revise") throw new ValidationError("Acción inválida.", "action");
    if (body.consumerFinalLegend !== undefined && typeof body.consumerFinalLegend !== "boolean") throw new ValidationError("consumerFinalLegend debe ser booleano.", "consumerFinalLegend");
    const consumerFinalLegend = body.consumerFinalLegend === true;
    if (consumerFinalLegend && source !== "SALES") throw new ValidationError("La leyenda «CONSUMIDOR FINAL» sólo se aplica a ventas.", "consumerFinalLegend");

    const latest = await prisma.arcaSyncTask.findFirst({ where: { periodId: id }, orderBy: { createdAt: "desc" }, select: { runKey: true } });
    const task = latest && await prisma.arcaSyncTask.findUnique({
        where: { periodId_runKey_source: { periodId: id, runKey: latest.runKey, source } },
        select: { id: true, status: true, preview: true, imported: true, _count: { select: { files: true } } },
    });
    if (!task || !task.preview) throw new ConflictError("Esa fuente no tiene una vista previa para resolver.");
    const importedBefore = task.imported ?? 0;

    if (body.action === "discard") {
        // Si la fuente ya incorporó filas, descartar sólo cierra la corrección: lo incorporado queda.
        const discarded = await prisma.arcaSyncTask.updateMany({
            where: { id: task.id, OR: [{ status: "PREVIEW" }, { status: "REVIEW" }] },
            data: { status: importedBefore > 0 || task.status === "REVIEW" ? "REVIEW" : "DISCARDED" },
        });
        if (!discarded.count) throw new ConflictError("Esa fuente no tiene una vista previa para resolver.");
        await prisma.arcaSyncFile.deleteMany({ where: { taskId: task.id } });
        return NextResponse.json(await getSyncStatus(id, period.clientId));
    }

    if (body.action === "revise") {
        if (source !== "SALES" && source !== "PURCHASES") throw new ValidationError("Las correcciones sólo se aplican a ventas y compras.", "source");
        const corrections = parseCorrections(body.corrections);
        if (!corrections.ok) throw new ValidationError(corrections.error, "corrections");
        if (period.status !== "OPEN") throw new ConflictError("El período está cerrado.");
        if ((task.status !== "REVIEW" && task.status !== "PREVIEW") || task._count.files === 0) {
            throw new ConflictError("El archivo de esa fuente ya no está guardado: volvé a importar desde ARCA para corregir sus pendientes.");
        }
        const stored = await prisma.arcaSyncFile.findMany({ where: { taskId: task.id }, orderBy: { position: "asc" } });
        const files = stored.map((file) => ({ content: new Uint8Array(file.content), format: file.format, sha256: file.sha256 }));
        let summary: SyncPreviewSummary;
        try {
            summary = await buildSyncPreview({ source, clientId: period.clientId }, files, importerInvoke(request.url, id), corrections.value);
        } catch (error) {
            if (error instanceof ImportRejectedError) throw new ConflictError("El importador no acepta las correcciones indicadas.");
            throw error;
        }
        // La variante de ventas la elige la persona (leyenda marcada en el panel); si no la
        // informa, se mantiene la de la vista previa o la de la confirmación anterior.
        const previous = task.preview as unknown as SyncPreviewSummary;
        const consumerFinalApplied = source === "SALES" && (body.consumerFinalLegend !== undefined
            ? consumerFinalLegend
            : (previous.consumerFinalApplied ?? previous.confirmed?.consumerFinalLegend) === true);
        const { counts } = consumerFinalApplied && summary.consumerFinal ? summary.consumerFinal : summary;
        const revised = await prisma.arcaSyncTask.updateMany({
            where: { id: task.id, status: task.status },
            data: {
                status: "PREVIEW", duplicates: counts.DUPLICATE, pending: counts.REVIEW + counts.ERROR,
                preview: json({ ...summary, importedBefore, ...(source === "SALES" ? { consumerFinalApplied } : {}) }),
            },
        });
        if (!revised.count) throw new ConflictError("Esa fuente cambió mientras se recalculaba. Volvé a intentar.");
        return NextResponse.json(await getSyncStatus(id, period.clientId));
    }

    if (period.status !== "OPEN") throw new ConflictError("El período está cerrado.");
    await confirmStoredPreview({ id: task.id, source, preview: task.preview, importedBefore }, period.clientId, importerInvoke(request.url, id), { consumerFinalLegend });
    return NextResponse.json(await getSyncStatus(id, period.clientId));
});
