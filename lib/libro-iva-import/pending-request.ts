import { parseCorrections } from "./request";
import type { ImportCorrections } from "./build";
import { parsePendingEdits, type PendingEdits } from "./pending";

/**
 * Cuerpo de POST /api/import-pending/[id] (validación pura):
 *  - action "check": re-valida la fila con las ediciones (no escribe);
 *  - action "confirm": la importa si queda OK;
 *  - action "discard": la descarta con un motivo.
 * `expectedUpdatedAt` (token de concurrencia de la fila) es obligatorio para
 * confirmar y descartar.
 */
export type PendingAction = "check" | "confirm" | "discard";
export interface PendingRequest {
    action: PendingAction;
    edits: PendingEdits;
    corrections: ImportCorrections | undefined;
    reason: string | null;
    expectedUpdatedAt: string | null;
}

export const PENDING_MESSAGES = {
    resolved: "Esta fila ya se resolvió. Volvé a cargar la lista.",
    stale: "La fila cambió mientras la editabas. Volvé a cargar la lista.",
    notOk: "La fila todavía tiene problemas: corregila antes de cargarla.",
    reason: "Escribí el motivo del descarte (hasta 300 caracteres).",
} as const;

const KEYS = new Set(["action", "edits", "corrections", "reason", "expectedUpdatedAt"]);

export function parsePendingRequest(body: unknown, aliquotCount: number): { ok: true; data: PendingRequest } | { ok: false; field: string; error: string } {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, field: "action", error: "cuerpo inválido" };
    const b = body as Record<string, unknown>;
    const extra = Object.keys(b).find((k) => !KEYS.has(k));
    if (extra) return { ok: false, field: extra, error: "campo no admitido" };
    const action = b.action;
    if (action !== "check" && action !== "confirm" && action !== "discard") return { ok: false, field: "action", error: "acción inválida" };
    const edits = parsePendingEdits(b.edits, aliquotCount);
    if (!edits.ok) return edits;
    const corr = parseCorrections(b.corrections);
    if (!corr.ok) return { ok: false, field: "corrections", error: corr.error };
    if (corr.value?.lineAmounts) return { ok: false, field: "corrections.lineAmounts", error: "en la fila los importes se corrigen con las ediciones" };
    let reason: string | null = null;
    if (action === "discard") {
        if (typeof b.reason !== "string" || b.reason.trim() === "" || b.reason.trim().length > 300) return { ok: false, field: "reason", error: PENDING_MESSAGES.reason };
        reason = b.reason.trim();
    }
    const expected = b.expectedUpdatedAt;
    if (action !== "check" && typeof expected !== "string") return { ok: false, field: "expectedUpdatedAt", error: "falta el token de la fila" };
    return { ok: true, data: { action, edits: edits.value, corrections: corr.value, reason, expectedUpdatedAt: typeof expected === "string" ? expected : null } };
}
