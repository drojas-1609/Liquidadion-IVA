/**
 * Cambio de período IVA de una compra (módulo Comprobantes). Validación pura del
 * cuerpo `{ targetPeriodId, expectedUpdatedAt }` y mensajes de la ruta
 * POST /api/invoices/[id]/period. El token `expectedUpdatedAt` lo valida
 * después `parseExpectedUpdatedAt` (lib/api-input), igual que en la edición.
 */
export const MOVE_PERIOD_MESSAGES = {
    onlyPurchases: "Sólo las compras se pueden pasar a otro período IVA.",
    samePeriod: "El comprobante ya está en ese período.",
    otherClient: "El período elegido es de otro cliente.",
    stale: "El comprobante fue modificado por otra persona. Volvé a cargar la lista para ver los datos actuales.",
    target: "Elegí el período de destino.",
} as const;

export type MovePeriodBody = { targetPeriodId: string; expectedUpdatedAt: unknown };
export type MovePeriodResult = { ok: true; data: MovePeriodBody } | { ok: false; field: string; error: string };

export function parseMovePeriodBody(body: unknown): MovePeriodResult {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return { ok: false, field: "targetPeriodId", error: MOVE_PERIOD_MESSAGES.target };
    }
    const b = body as Record<string, unknown>;
    const keys = Object.keys(b);
    if (keys.some((k) => k !== "targetPeriodId" && k !== "expectedUpdatedAt")) {
        return { ok: false, field: keys.find((k) => k !== "targetPeriodId" && k !== "expectedUpdatedAt") as string, error: "campo no admitido" };
    }
    const t = b.targetPeriodId;
    if (typeof t !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(t)) {
        return { ok: false, field: "targetPeriodId", error: MOVE_PERIOD_MESSAGES.target };
    }
    return { ok: true, data: { targetPeriodId: t, expectedUpdatedAt: b.expectedUpdatedAt } };
}
