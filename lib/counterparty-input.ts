import { VAT_CONDITIONS } from "./arca/catalogs";

/**
 * Cuerpo de PUT /api/clients/[id]/counterparties (ficha de proveedor o cliente).
 * Validación pura: documento como figura en los comprobantes, nombre obligatorio,
 * condición frente al IVA de la tabla oficial (o sin informar) y, opcionalmente,
 * corregir los comprobantes de los períodos abiertos.
 */
export interface CounterpartyInput {
    category: "SALES" | "PURCHASES";
    docType: number;
    docNumber: string;
    name: string;
    vatConditionCode: number | null;
    applyToInvoices: boolean;
    /** Token de la ficha existente (null = ficha nueva). */
    expectedUpdatedAt: string | null;
}

export const COUNTERPARTY_MESSAGES = {
    stale: "La ficha cambió mientras la editabas. Volvé a cargar la lista.",
    notFound: "No hay comprobantes con ese documento para este cliente.",
} as const;

const KEYS = new Set(["category", "docType", "docNumber", "name", "vatConditionCode", "applyToInvoices", "expectedUpdatedAt"]);

export function parseCounterpartyInput(body: unknown): { ok: true; data: CounterpartyInput } | { ok: false; field: string; error: string } {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, field: "name", error: "cuerpo inválido" };
    const b = body as Record<string, unknown>;
    const extra = Object.keys(b).find((k) => !KEYS.has(k));
    if (extra) return { ok: false, field: extra, error: "campo no admitido" };
    if (b.category !== "SALES" && b.category !== "PURCHASES") return { ok: false, field: "category", error: "libro inválido" };
    if (typeof b.docType !== "number" || !Number.isInteger(b.docType) || b.docType < 0 || b.docType > 99) return { ok: false, field: "docType", error: "tipo de documento inválido" };
    if (typeof b.docNumber !== "string" || !/^[A-Za-z0-9]{1,20}$/.test(b.docNumber)) return { ok: false, field: "docNumber", error: "número de documento inválido" };
    if (typeof b.name !== "string" || b.name.trim() === "" || b.name.trim().length > 200) return { ok: false, field: "name", error: "Escribí el nombre o la razón social (hasta 200 caracteres)." };
    const v = b.vatConditionCode;
    if (v !== null && v !== undefined && (typeof v !== "number" || !VAT_CONDITIONS.some((c) => c.code === v))) {
        return { ok: false, field: "vatConditionCode", error: "condición frente al IVA fuera de la tabla oficial" };
    }
    if (b.applyToInvoices !== undefined && typeof b.applyToInvoices !== "boolean") return { ok: false, field: "applyToInvoices", error: "debe ser verdadero o falso" };
    const e = b.expectedUpdatedAt;
    if (e !== undefined && e !== null && (typeof e !== "string" || Number.isNaN(Date.parse(e)))) return { ok: false, field: "expectedUpdatedAt", error: "token inválido" };
    return {
        ok: true,
        data: {
            category: b.category, docType: b.docType, docNumber: b.docNumber, name: b.name.trim().replace(/\s+/g, " "),
            vatConditionCode: (v as number | null | undefined) ?? null, applyToInvoices: b.applyToInvoices === true,
            expectedUpdatedAt: typeof e === "string" ? e : null,
        },
    };
}
