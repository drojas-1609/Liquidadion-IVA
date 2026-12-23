import { syncAuthorized, syncOrigin } from "../../lib/arca-sync/auth";
import { downloadReceipts, loadFiling, type ArcaFilingTask, type FilingReceipt, type ReceiptKind } from "../../lib/arca-sync/filing-browser";
import { downloadArca, ArcaBrowserError, type ArcaDownloadTask } from "../../lib/arca-sync/browser";

export const config = { background: true, path: "/_arca-sync/worker", method: "POST" };

export default async function arcaDownload(request: Request) {
    if (!syncAuthorized(request.headers.get("authorization"))) return new Response(null, { status: 401 });
    const origin = syncOrigin();
    if (!origin) throw new Error("ARCA_SYNC_CONFIGURATION");
    const input = await request.json() as { taskId?: unknown; lease?: unknown; filing?: unknown };
    if (typeof input.taskId !== "string" || typeof input.lease !== "string") return new Response(null, { status: 400 });
    const command = async (action: string, data: Record<string, unknown> = {}, timeout = 55000) => fetch(new URL(input.filing === true ? "/api/internal/arca-filing" : "/api/internal/arca-sync", origin), {
        method: "POST", redirect: "error",
        headers: { Authorization: request.headers.get("authorization")!, "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, action, ...data }), signal: AbortSignal.timeout(timeout),
    });
    const details = await command("task");
    if (!details.ok) return new Response(null, { status: 204 });
    if (input.filing === true) {
        const task = await details.json() as ArcaFilingTask & { receipts?: true; saved?: ReceiptKind[] };
        const options = {
            onProgress: async (stage: string, retry: number) => { await command("progress", { stage, retry }, 2500).catch(() => undefined); },
            deadline: Date.parse(input.lease) - 60000,
        };
        const receipt = async (saved: FilingReceipt) => { if (!(await command("receipt", { ...saved }, 20000)).ok) throw new Error("RECEIPT_REJECTED"); };
        if (task.receipts) {
            await downloadReceipts(task, options, receipt, task.saved).catch((error) => {
                console.warn("[arca-filing] receipts failure", { code: error instanceof ArcaBrowserError ? error.code : "ARCA_PAGE" });
            });
            await command("release");
            return new Response(null, { status: 204 });
        }
        try {
            const result = await loadFiling(task, options, {
                reserve: async (target, lines) => (await command("reserve", { target, lines })).ok,
                // Si no se puede avisar, la corrida queda «verificar en ARCA»: nunca como no presentada.
                submitted: async (target) => {
                    for (let i = 0; i < 3; i++) if ((await command("submitted", { target }, 10000).catch(() => null))?.ok) return;
                },
                receipt,
            });
            await command("finish", { ...result });
        } catch (error) {
            const errorCode = error instanceof ArcaBrowserError ? error.code : "ARCA_PAGE";
            console.warn("[arca-filing] worker failure", { code: errorCode, error: error instanceof Error ? error.name : "UnknownError" });
            await command("finish", { errorCode });
        }
        return new Response(null, { status: 204 });
    }
    const task = await details.json() as ArcaDownloadTask;
    try {
        const onProgress = async (stage: string, retry: number) => {
            await command("progress", { stage, retry }, 2500).catch(() => undefined);
        };
        const result = await downloadArca(task, { onProgress, deadline: Date.parse(input.lease) - 60000 });
        if (!result.empty) await onProgress("PREPARE", 0);
        const saved = await command(result.empty ? "finish" : "import", result.empty ? { status: "EMPTY" } : { files: result.files, targetCuit: task.cuit });
        if (!saved.ok) throw new Error("ARCA_IMPORT_FAILED");
    } catch (error) {
        const code = error instanceof ArcaBrowserError ? error.code : "ARCA_DOWNLOAD";
        console.warn("[arca-sync] worker failure", { source: task.source, code, error: error instanceof Error ? error.name : "UnknownError" });
        await command("finish", { status: code === "ARCA_SESSION" || code === "VERIFICATION_REQUIRED" ? "AUTH_REQUIRED" : "FAILED", errorCode: code });
    }
    return new Response(null, { status: 204 });
}
