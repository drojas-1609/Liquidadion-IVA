import { NextResponse } from "next/server";
import { syncAuthorized } from "@/lib/arca-sync/auth";
import { confirmSubmission, filingProgress, filingTask, finishFiling, RECEIPT_KINDS, releaseReceipts, reserveSubmission, saveReceipt } from "@/lib/arca-sync/filing";
import type { ReceiptKind } from "@/lib/arca-sync/filing-browser";
import type { FilingLine } from "@/lib/arca-sync/filing-plan";
import { progressOf } from "@/lib/arca-sync/progress";
import { withApiAuthz } from "@/lib/auth/authz";

export const maxDuration = 60;

const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const MAX_SCREENSHOT = 4 * 1024 * 1024;

function parseLines(value: unknown): FilingLine[] | null {
    if (!Array.isArray(value) || value.length < 1 || value.length > 25) return null;
    const lines = value.map((raw) => {
        const { label, app, arca, ok, money } = (raw ?? {}) as Record<string, unknown>;
        // Lo que coincide son importes o cantidades; lo que no, puede traer el texto de ARCA.
        return typeof label === "string" && label.length <= 80 && [app, arca].every((v) => typeof v === "string" && (ok === false ? v.length <= 300 : /^-?\d{1,15}(\.\d{2})?$/.test(v))) && typeof ok === "boolean"
            ? { label, app: app as string, arca: arca as string, ok: ok && app === arca, ...(money === true ? { money: true } : {}) } : null;
    });
    return lines.includes(null) ? null : lines as FilingLine[];
}

// Comandos del robot de carga (netlify/functions/arca-download-background.mts), con el token del conector.
export const POST = withApiAuthz(async (request: Request) => {
    if (!syncAuthorized(request.headers.get("authorization"))) return response({ error: "UNAUTHENTICATED" }, 401);
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (typeof body?.taskId !== "string" || typeof body.lease !== "string") return response({ error: "INVALID_TASK" }, 400);
    const lease = new Date(body.lease);
    if (!Number.isFinite(lease.getTime())) return response({ error: "INVALID_LEASE" }, 400);
    if (body.action === "task") {
        const task = await filingTask(body.taskId, lease);
        return task ? response(task) : response({ error: "LEASE_EXPIRED" }, 409);
    }
    if (body.action === "progress") {
        const item = progressOf(body);
        if (!item) return response({ error: "INVALID_PROGRESS" }, 400);
        const ok = await filingProgress(body.taskId, lease, item);
        return response({ ok }, ok ? 200 : 409);
    }
    if (body.action === "reserve" || body.action === "submitted") {
        const target = body.target;
        if (target !== "BOOK" && target !== "F2051") return response({ error: "INVALID_TARGET" }, 400);
        const lines = parseLines(body.lines);
        if (body.action === "reserve" && !lines) return response({ error: "INVALID_RESULT" }, 400);
        const ok = body.action === "reserve" ? await reserveSubmission(body.taskId, lease, target, lines!) : await confirmSubmission(body.taskId, lease, target);
        return response({ ok }, ok ? 200 : 409);
    }
    if (body.action === "receipt") {
        const content = typeof body.content === "string" ? Buffer.from(body.content, "base64") : null;
        const transaction = typeof body.transaction === "string" && /^\d{1,20}$/.test(body.transaction) ? body.transaction : null;
        if (!RECEIPT_KINDS.includes(body.kind as string) || !content || content.length > MAX_SCREENSHOT || content.toString("latin1", 0, 5) !== "%PDF-") return response({ error: "INVALID_RECEIPT" }, 400);
        const ok = await saveReceipt(body.taskId, lease, { kind: body.kind as ReceiptKind, content, transaction });
        return response({ ok }, ok ? 200 : 409);
    }
    if (body.action === "release") {
        const ok = await releaseReceipts(body.taskId, lease);
        return response({ ok }, ok ? 200 : 409);
    }
    if (body.action !== "finish") return response({ error: "INVALID_ACTION" }, 400);
    let outcome: Parameters<typeof finishFiling>[2];
    if (typeof body.errorCode === "string") outcome = { errorCode: /^[A-Z_]{3,40}$/.test(body.errorCode) ? body.errorCode : "ARCA_PAGE" };
    else {
        const lines = parseLines(body.lines);
        const screenshot = typeof body.screenshot === "string" ? Buffer.from(body.screenshot, "base64") : null;
        if (!lines || !screenshot || screenshot.length > MAX_SCREENSHOT || screenshot[0] !== 0xff || screenshot[1] !== 0xd8) return response({ error: "INVALID_RESULT" }, 400);
        outcome = { lines, screenshot };
    }
    const ok = await finishFiling(body.taskId, lease, outcome);
    return response({ ok }, ok ? 200 : 409);
});
