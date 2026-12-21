import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/prisma";
import { getSyncStatus, importSource, runNextSyncTask, startManualSync, startSourceSync } from "@/lib/arca-sync/service";

vi.mock("@/lib/prisma", () => ({
    default: {
        arcaSyncTask: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), createMany: vi.fn(), count: vi.fn() },
        arcaSyncFile: { deleteMany: vi.fn() },
        arcaFilingRun: { findMany: vi.fn() },
        period: { findFirst: vi.fn() },
        arcaSyncSchedule: { findUnique: vi.fn() },
        arcaPeriodSetting: { findUnique: vi.fn() },
        periodVatSettings: { findUnique: vi.fn() },
        client: { findUnique: vi.fn() },
        membership: { findUnique: vi.fn() },
    },
}));

const task = {
    id: "task-a", periodId: "period", organizationId: "org", actorProfileId: "profile",
    source: "PURCHASES", runKey: "run", status: "PENDING",
    period: { year: 2026, month: 10, clientId: "client", client: { cuit: "20-12345678-9" } },
};

describe("importación programada de ARCA", () => {
    beforeEach(() => {
        vi.stubEnv("ARCA_SYNC_APP_ORIGIN", "https://connector.example.test/");
        vi.stubEnv("ARCA_SYNC_CREDENTIALS", "{}");
        vi.stubEnv("ARCA_SYNC_CONNECTOR_TOKEN", "a".repeat(32));
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValue([task] as never);
        vi.mocked(prisma.arcaFilingRun.findMany).mockResolvedValue([]);
        vi.mocked(prisma.arcaSyncTask.updateMany).mockResolvedValue({ count: 1 });
        vi.mocked(prisma.membership.findUnique).mockResolvedValue({ id: "member", status: "ACTIVE", role: "OWNER" } as never);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.resetAllMocks();
    });

    it("despacha la fuente con una concesión persistida y conserva RUNNING hasta recibir el resultado", async () => {
        const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
        vi.stubGlobal("fetch", fetcher);
        await expect(runNextSyncTask("period")).resolves.toBe(true);
        expect(fetcher).toHaveBeenCalledOnce();
        expect(fetcher.mock.calls[0][0].pathname).toBe("/_arca-sync/worker");
        expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
            taskId: "task-a", lease: expect.any(String),
        });
        expect(prisma.arcaSyncTask.updateMany).toHaveBeenCalledOnce();
        expect(prisma.arcaSyncTask.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: "RUNNING" }),
        }));
    });

    it("limita el historial al cliente y período sin exponer archivos, incidencias ni vistas previas", async () => {
        vi.mocked(prisma.arcaSyncTask.findFirst).mockResolvedValue({ runKey: "actual" } as never);
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ id: "anterior" }] as never);
        const status = await getSyncStatus("period", "client");
        expect(status.history).toEqual([{ id: "anterior" }]);
        const query = vi.mocked(prisma.arcaSyncTask.findMany).mock.calls[1][0]!;
        expect(query.where).toEqual({ periodId: "period", clientId: "client", runKey: { not: "actual" } });
        expect(query.take).toBe(12);
        for (const key of ["files", "issues", "preview"]) expect(query.select).not.toHaveProperty(key);
    });

    it.each(["FAILED", "AUTH_REQUIRED", "DONE", "EMPTY", "REVIEW", "DISCARDED", "IDLE"])("«Importar» vuelve a descargar sólo la fuente en estado %s del período abierto", async status => {
        const current = { ...task, status, updatedAt: new Date() };
        expect(await importSource("period", "org", "profile", current)).toBe(true);
        expect(prisma.arcaSyncTask.updateMany).toHaveBeenCalledWith({
            where: { id: task.id, periodId: "period", organizationId: "org", source: "PURCHASES", status,
                updatedAt: current.updatedAt, period: { status: "OPEN" } },
            data: { status: "PENDING", actorProfileId: "profile", leaseUntil: null, errorCode: null,
                downloaded: null, imported: null, duplicates: null, pending: 0, preview: Prisma.DbNull },
        });
        expect(prisma.arcaSyncFile.deleteMany).toHaveBeenCalledWith({ where: { taskId: task.id } });
    });

    it.each(["PREVIEW", "RUNNING", "CONFIRMING", "PENDING"])("preserva %s", async status => {
        expect(await importSource("period", "org", "profile", { ...task, status, updatedAt: new Date() })).toBe(false);
        expect(prisma.arcaSyncTask.updateMany).not.toHaveBeenCalled();
    });

    it("la primera importación de una sola fuente deja las demás sin pedir", async () => {
        vi.mocked(prisma.arcaSyncTask.count).mockResolvedValue(0);
        vi.mocked(prisma.period.findFirst).mockResolvedValue({ clientId: "client" } as never);
        vi.mocked(prisma.arcaSyncTask.createMany).mockResolvedValue({ count: 4 });
        expect(await startSourceSync("period", "org", "profile", "PERCEPTIONS")).toBe(true);
        const data = vi.mocked(prisma.arcaSyncTask.createMany).mock.calls[0][0]!.data as { source: string; status?: string }[];
        expect(data.map((d) => [d.source, d.status ?? "PENDING"])).toEqual([["SALES", "IDLE"], ["PURCHASES", "IDLE"], ["RETENTIONS", "IDLE"], ["PERCEPTIONS", "PENDING"]]);
    });

    it("una sola fuente no crea corrida si ya hay una ni acepta fuentes desconocidas", async () => {
        vi.mocked(prisma.arcaSyncTask.count).mockResolvedValue(4);
        expect(await startSourceSync("period", "org", "profile", "SALES")).toBe(false);
        expect(await startSourceSync("period", "org", "profile", "OTRA")).toBe(false);
        expect(prisma.arcaSyncTask.createMany).not.toHaveBeenCalled();
    });

    it("no crea otra corrida ante un reintento obsoleto", async () => {
        vi.mocked(prisma.arcaSyncTask.updateMany).mockResolvedValueOnce({ count: 0 });
        expect(await importSource("period", "org", "profile", { ...task, status: "FAILED", updatedAt: new Date() })).toBe(false);
        expect(prisma.arcaSyncTask.createMany).not.toHaveBeenCalled();
    });

    it("con una fuente fallida, «Importar» vuelve a descargar las cuatro en una corrida nueva", async () => {
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValue([{ status: "FAILED" }] as never);
        vi.mocked(prisma.period.findFirst).mockResolvedValue({ clientId: "client" } as never);
        vi.mocked(prisma.arcaSyncTask.createMany).mockResolvedValue({ count: 4 });
        await expect(startManualSync("period", "org", "profile")).resolves.toBe("STARTED");
        expect(prisma.arcaSyncTask.createMany).toHaveBeenCalledWith(expect.objectContaining({
            data: ["SALES", "PURCHASES", "RETENTIONS", "PERCEPTIONS"].map((source) => expect.objectContaining({ source, runKey: expect.stringMatching(/^manual-\d+$/) })),
        }));
        expect(prisma.arcaSyncTask.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "PENDING" }) }));
    });

    it("con una descarga en curso no crea otra corrida", async () => {
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValue([{ status: "RUNNING" }, { status: "FAILED" }] as never);
        await expect(startManualSync("period", "org", "profile")).resolves.toBe("RUNNING");
        expect(prisma.arcaSyncTask.createMany).not.toHaveBeenCalled();
    });

    it("con vistas previas sin resolver no vuelve a descargar", async () => {
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValue([{ status: "PREVIEW" }, { status: "FAILED" }] as never);
        await expect(startManualSync("period", "org", "profile")).resolves.toBe("AWAITING_DECISION");
        expect(prisma.arcaSyncTask.findMany).toHaveBeenCalledWith({ where: { periodId: "period", status: { notIn: ["DONE", "EMPTY", "REVIEW", "DISCARDED", "IDLE"] } }, select: { status: true } });
        expect(prisma.arcaSyncTask.createMany).not.toHaveBeenCalled();
    });

    it("una corrida nueva descarta las vistas previas anteriores y borra los archivos de las corridas anteriores", async () => {
        vi.mocked(prisma.arcaSyncTask.findMany).mockResolvedValue([]);
        vi.mocked(prisma.period.findFirst).mockResolvedValue({ clientId: "client" } as never);
        vi.mocked(prisma.arcaSyncTask.createMany).mockResolvedValue({ count: 4 });
        await expect(startManualSync("period", "org", "profile")).resolves.toBe("STARTED");
        const older = { not: expect.stringMatching(/^manual-\d+$/) };
        expect(prisma.arcaSyncFile.deleteMany).toHaveBeenCalledWith({ where: { task: { periodId: "period", runKey: older } } });
        expect(prisma.arcaSyncTask.updateMany).toHaveBeenCalledWith({ where: { periodId: "period", runKey: older, status: "PREVIEW" }, data: { status: "DISCARDED" } });
    });
});
