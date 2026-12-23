import { NextResponse } from "next/server";
import { withApiAuthz } from "@/lib/auth/authz";
import { nextDispatch, reportDispatch, takeDispatch, type DispatchResult } from "@/lib/client-dispatch";
import { deroBody } from "@/lib/dero-auth";
import { queueDueReminders } from "@/lib/tax-due";

export const maxDuration = 30;

const response = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

function parseResults(value: unknown): DispatchResult[] | null {
    if (!Array.isArray(value) || value.length > 2) return null;
    const results = value.map((raw) => {
        const { channel, ok, detail } = (raw ?? {}) as Record<string, unknown>;
        return (channel === "mail" || channel === "whatsapp") && typeof ok === "boolean" && typeof detail === "string" ? { channel, ok, detail: detail.slice(0, 300) } as DispatchResult : null;
    });
    return results.includes(null) ? null : results as DispatchResult[];
}

// Canal de Dero Gestión (la Mac del estudio), con la misma firma que las facturas: retira los avisos a clientes e informa el resultado.
export const POST = withApiAuthz(async (request: Request) => {
    const raw = await deroBody(request), organizationId = process.env.DERO_ORG_ID;
    if (!raw || !organizationId) return response({ error: "UNAUTHENTICATED" }, 401);
    const body = (() => { try { return JSON.parse(raw); } catch { return null; } })() as Record<string, unknown> | null;
    if (body?.action === "next") {
        // Un problema con los recordatorios no frena los avisos ya pedidos.
        await queueDueReminders(organizationId).catch((error) => console.error("[recordatorios]", error instanceof Error ? error.name : ""));
        return response({ dispatch: await nextDispatch(organizationId) });
    }
    if (typeof body?.id !== "string") return response({ error: "INVALID_ACTION" }, 400);
    if (body.action === "take") return response({ ok: await takeDispatch(organizationId, body.id) });
    if (body.action !== "result") return response({ error: "INVALID_ACTION" }, 400);
    const results = parseResults(body.results);
    if (!results || typeof body.done !== "boolean") return response({ error: "INVALID_RESULT" }, 400);
    return response({ ok: await reportDispatch(organizationId, body.id, results, body.done) });
});
