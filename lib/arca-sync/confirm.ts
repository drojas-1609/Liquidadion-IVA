import "server-only";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { ConflictError } from "@/lib/auth/errors";
import type { SyncPreviewSummary } from "./preview";
import { confirmSyncPreview, ConfirmFailedError, ImportRejectedError, PreviewChangedError, type Invoke, type SyncSource } from "./preview-run";

/** Una confirmación interrumpida se puede retomar pasado este tiempo. */
const CONFIRM_STALE_MS = 2 * 60 * 1000;
const json = (value: SyncPreviewSummary) => value as unknown as Prisma.InputJsonValue;

/**
 * Incorpora la vista previa guardada de una fuente: la confirma una persona
 * desde el panel o, sin observaciones, la corrida (`automatic`). Recalcula antes
 * de escribir; si algo falla, la vista previa sigue disponible.
 */
export async function confirmStoredPreview(
    task: { id: string; source: SyncSource; preview: unknown; importedBefore: number }, clientId: string,
    invoke: Invoke, options: { consumerFinalLegend: boolean; automatic?: boolean },
): Promise<void> {
    const claimed = await prisma.arcaSyncTask.updateMany({
        where: { id: task.id, OR: [{ status: "PREVIEW" }, { status: "CONFIRMING", updatedAt: { lt: new Date(Date.now() - CONFIRM_STALE_MS) } }] },
        data: { status: "CONFIRMING" },
    });
    if (!claimed.count) throw new ConflictError("Esa fuente no tiene una vista previa para resolver.");
    const release = (data: Prisma.ArcaSyncTaskUpdateManyMutationInput) => prisma.arcaSyncTask.updateMany({ where: { id: task.id, status: "CONFIRMING" }, data });
    try {
        const stored = await prisma.arcaSyncFile.findMany({ where: { taskId: task.id }, orderBy: { position: "asc" } });
        if (!stored.length) throw new ImportRejectedError("file-errors");
        const files = stored.map((file) => ({ content: new Uint8Array(file.content), format: file.format, sha256: file.sha256 }));
        const result = await confirmSyncPreview(
            { id: task.id, source: task.source, clientId }, files,
            task.preview as unknown as SyncPreviewSummary, { consumerFinalLegend: options.consumerFinalLegend }, invoke,
        );
        const { counts } = result.variant;
        const pending = counts.REVIEW + counts.ERROR;
        await release({
            status: pending ? "REVIEW" : "DONE", imported: task.importedBefore + result.imported, duplicates: counts.DUPLICATE, pending,
            preview: json({
                ...result.summary, importedBefore: task.importedBefore,
                confirmed: { ...result.summary.confirmed, ...(options.automatic ? { automatic: true } : {}) },
            }),
        });
        // Mientras queden pendientes, el archivo se conserva para poder corregirlos.
        if (!pending) await prisma.arcaSyncFile.deleteMany({ where: { taskId: task.id } });
    } catch (error) {
        if (error instanceof PreviewChangedError) {
            const { counts } = error.summary;
            await release({ status: "PREVIEW", duplicates: counts.DUPLICATE, pending: counts.REVIEW + counts.ERROR, preview: json(error.summary) });
            throw new ConflictError("La vista previa cambió desde que la viste. Revisá la nueva antes de confirmar.");
        }
        // No se escribió o el importador ya registró su resultado: la vista previa sigue disponible.
        await release({ status: "PREVIEW" });
        if (error instanceof ImportRejectedError) throw new ConflictError("El importador ya no acepta el archivo descargado. Descartá la vista previa y volvé a importar.");
        if (error instanceof ConfirmFailedError) throw new ConflictError("No se pudo confirmar la incorporación. Volvé a intentar.");
        throw error;
    }
}
