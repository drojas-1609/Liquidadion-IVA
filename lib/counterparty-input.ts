import { VAT_CONDITION_EXENTO, VAT_CONDITION_MONOTRIBUTO, VAT_CONDITION_MONOTRIBUTO_PROMOVIDO, VAT_CONDITION_MONOTRIBUTO_SOCIAL, VAT_CONDITION_RI, VAT_CONDITIONS } from "./arca/catalogs";
import { JURISDICTIONS } from "./iibb/jurisdictions";

/**
 * Cuerpo de PUT /api/clients/[id]/counterparties (ficha de proveedor o cliente).
 * Validación pura. Obligatorios: libro, documento y nombre. El resto es
 * opcional (null = vacío). Vínculos con la liquidación:
 *  - condición frente al IVA → comprobantes de períodos abiertos (si se pide);
 *  - cuenta de compras (proveedores con CUIT) → la que usa la importación;
 *  - actividad de IIBB del prestador (proveedores con CUIT) → base por diferencia;
 *  - jurisdicción → atribución de ventas en Convenio Multilateral (paso siguiente).
 * Percepción predeterminada y retenciones: sólo datos (decisión del estudio 28/11/2026).
 */
export interface CounterpartyInput {
    category: "SALES" | "PURCHASES";
    docType: number;
    docNumber: string;
    name: string;
    vatConditionCode: number | null;
    address: string | null;
    province: string | null;
    locality: string | null;
    phone: string | null;
    email: string | null;
    dueDays: number | null;
    contraAccountCode: string | null;
    withholdings: WithholdingsData | null;
    /** undefined: no se toca. null: sin cuenta. */
    purchaseAccount?: string | null;
    /** undefined: no se toca. null: deja de ser prestador para IIBB. */
    iibb?: { activityCode: string; mode: "SINGLE" | "MANUAL" } | null;
    /** Actividades de ARCA consultadas desde la ficha. undefined: no se tocan. */
    arcaActivities?: ArcaActivity[];
    applyToInvoices: boolean;
    /** Token de la ficha existente (null = ficha nueva). */
    expectedUpdatedAt: string | null;
}

/** `order`: 1 = principal. Falta en las fichas guardadas antes del 21/12/2026, que quedaron por código. */
export interface ArcaActivity { code: string; description: string; order?: number }
export const MAX_ARCA_ACTIVITIES = 20;

export const WITHHOLDING_FIELDS = {
    defaultPerception: "Percepción predeterminada",
    gananciasRetention: "Retención de Ganancias",
    sussRetention: "Retención de SUSS",
    iibbBsAsRetention: "Retención IIBB Bs. As.",
} as const;
export type WithholdingsData = Partial<Record<keyof typeof WITHHOLDING_FIELDS, string>>;

export const COUNTERPARTY_MESSAGES = {
    stale: "La ficha cambió mientras la editabas. Volvé a cargar la página.",
    notFound: "No hay comprobantes con ese documento para este cliente.",
} as const;

const KEYS = new Set([
    "category", "docType", "docNumber", "name", "vatConditionCode", "address", "province", "locality", "phone", "email", "dueDays",
    "contraAccountCode", "withholdings", "purchaseAccount", "iibb", "arcaActivities", "applyToInvoices", "expectedUpdatedAt",
]);

type Bad = { ok: false; field: string; error: string };
const bad = (field: string, error: string): Bad => ({ ok: false, field, error });

/** Texto opcional: recortado, espacios simples; vacío = null. */
function optText(v: unknown, max: number, field: string): { ok: true; value: string | null } | Bad {
    if (v === undefined || v === null) return { ok: true, value: null };
    if (typeof v !== "string") return bad(field, "valor inválido");
    const t = v.trim().replace(/\s+/g, " ");
    if (t.length > max) return bad(field, `hasta ${max} caracteres`);
    return { ok: true, value: t === "" ? null : t };
}

export function parseCounterpartyInput(body: unknown): { ok: true; data: CounterpartyInput } | Bad {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return bad("name", "cuerpo inválido");
    const b = body as Record<string, unknown>;
    const extra = Object.keys(b).find((k) => !KEYS.has(k));
    if (extra) return bad(extra, "campo no admitido");
    if (b.category !== "SALES" && b.category !== "PURCHASES") return bad("category", "libro inválido");
    if (typeof b.docType !== "number" || !Number.isInteger(b.docType) || b.docType < 0 || b.docType > 99) return bad("docType", "tipo de documento inválido");
    if (typeof b.docNumber !== "string" || !/^[A-Za-z0-9]{1,20}$/.test(b.docNumber)) return bad("docNumber", "número de documento inválido");
    if (typeof b.name !== "string" || b.name.trim() === "" || b.name.trim().length > 200) return bad("name", "Escribí el nombre o la razón social (hasta 200 caracteres).");
    const v = b.vatConditionCode;
    if (v !== null && v !== undefined && (typeof v !== "number" || !VAT_CONDITIONS.some((c) => c.code === v))) {
        return bad("vatConditionCode", "condición frente al IVA fuera de la tabla oficial");
    }
    const texts: Record<string, string | null> = {};
    for (const [k, max] of [["address", 200], ["locality", 100], ["phone", 50], ["email", 200], ["contraAccountCode", 20]] as const) {
        const r = optText(b[k], max, k);
        if (!r.ok) return r;
        texts[k] = r.value;
    }
    if (texts.email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(texts.email)) return bad("email", "e-mail inválido");
    const prov = b.province;
    if (prov !== undefined && prov !== null && prov !== "" && (typeof prov !== "string" || !JURISDICTIONS.some((j) => j.code === prov))) return bad("province", "provincia inválida");
    const due = b.dueDays;
    if (due !== undefined && due !== null && (typeof due !== "number" || !Number.isInteger(due) || due < 0 || due > 365)) return bad("dueDays", "días de vencimiento entre 0 y 365");

    let withholdings: WithholdingsData | null = null;
    if (b.withholdings !== undefined && b.withholdings !== null) {
        if (typeof b.withholdings !== "object" || Array.isArray(b.withholdings)) return bad("withholdings", "datos inválidos");
        const w: WithholdingsData = {};
        for (const [k, val] of Object.entries(b.withholdings as Record<string, unknown>)) {
            if (!(k in WITHHOLDING_FIELDS)) return bad(`withholdings.${k}`, "campo no admitido");
            const r = optText(val, 100, `withholdings.${k}`);
            if (!r.ok) return r;
            if (r.value !== null) w[k as keyof WithholdingsData] = r.value;
        }
        withholdings = Object.keys(w).length > 0 ? w : null;
    }

    let purchaseAccount: string | null | undefined;
    if (b.purchaseAccount !== undefined) {
        const r = optText(b.purchaseAccount, 120, "purchaseAccount");
        if (!r.ok) return r;
        purchaseAccount = r.value;
    }
    let iibb: CounterpartyInput["iibb"];
    if (b.iibb === null) iibb = null;
    else if (b.iibb !== undefined) {
        const i = b.iibb as Record<string, unknown>;
        if (typeof i !== "object" || Array.isArray(i) || typeof i.activityCode !== "string" || i.activityCode.length > 12 || (i.mode !== "SINGLE" && i.mode !== "MANUAL")) {
            return bad("iibb", "actividad de IIBB inválida");
        }
        iibb = { activityCode: i.activityCode, mode: i.mode };
    }
    if ((purchaseAccount !== undefined || iibb !== undefined) && (b.category !== "PURCHASES" || b.docType !== 80)) {
        return bad(purchaseAccount !== undefined ? "purchaseAccount" : "iibb", "sólo para proveedores identificados con CUIT");
    }

    let arcaActivities: ArcaActivity[] | undefined;
    if (b.arcaActivities !== undefined) {
        if (!Array.isArray(b.arcaActivities) || b.arcaActivities.length > MAX_ARCA_ACTIVITIES) return bad("arcaActivities", "actividades inválidas");
        arcaActivities = [];
        for (const a of b.arcaActivities) {
            const r = (typeof a === "object" && a !== null ? a : {}) as Record<string, unknown>;
            if (typeof r.code !== "string" || !/^\d{1,12}$/.test(r.code.trim()) || typeof r.description !== "string" || r.description.length > 300) return bad("arcaActivities", "actividades inválidas");
            const code = r.code.trim(), description = r.description.trim().replace(/\s+/g, " ").slice(0, 200);
            if (!arcaActivities.some((x) => x.code === code)) arcaActivities.push({ code, description, ...(Number.isInteger(r.order) && (r.order as number) > 0 ? { order: r.order as number } : {}) });
        }
    }

    if (b.applyToInvoices !== undefined && typeof b.applyToInvoices !== "boolean") return bad("applyToInvoices", "debe ser verdadero o falso");
    const e = b.expectedUpdatedAt;
    if (e !== undefined && e !== null && (typeof e !== "string" || Number.isNaN(Date.parse(e)))) return bad("expectedUpdatedAt", "token inválido");
    return {
        ok: true,
        data: {
            category: b.category, docType: b.docType, docNumber: b.docNumber, name: b.name.trim().replace(/\s+/g, " "),
            vatConditionCode: (v as number | null | undefined) ?? null,
            address: texts.address, province: typeof prov === "string" && prov !== "" ? prov : null, locality: texts.locality,
            phone: texts.phone, email: texts.email, dueDays: (due as number | null | undefined) ?? null, contraAccountCode: texts.contraAccountCode,
            withholdings, ...(purchaseAccount !== undefined ? { purchaseAccount } : {}), ...(iibb !== undefined ? { iibb } : {}),
            ...(arcaActivities !== undefined ? { arcaActivities } : {}),
            applyToInvoices: b.applyToInvoices === true, expectedUpdatedAt: typeof e === "string" ? e : null,
        },
    };
}

/** Provincia de la constancia de ARCA → código de jurisdicción (por nombre, sin tildes). null si no coincide. */
export function provinceFromArcaName(name: string | null): string | null {
    if (!name) return null;
    const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase().replace(/[^A-Z ]/g, "").replace(/\s+/g, " ").trim();
    const n = norm(name);
    if (n === "CAPITAL FEDERAL" || n === "CIUDAD DE BUENOS AIRES" || n === "CABA") return "901";
    return JURISDICTIONS.find((j) => norm(j.name) === n)?.code ?? (n.startsWith("TIERRA DEL FUEGO") ? "923" : null);
}

/** Lo que usa la ficha de la constancia de ARCA (estructura mínima de ArcaPersonDTO / PadronPerson). */
export interface ArcaPersonData {
    name: string | null;
    fiscalAddress: { street: string | null; locality: string | null; provinceName: string | null } | null;
    taxes: ReadonlyArray<{ id: string; status: string | null }>;
    monotributoCategory: string | null;
}

/**
 * Condición frente al IVA según los impuestos de la constancia; null = la elige el usuario.
 * El manual de ws_sr_constancia_inscripcion (v4.1) no trae esta equivalencia: es un criterio
 * del estudio (21/12/2026) sobre los códigos oficiales 20 MONOTRIBUTO, 30 IVA y 32 IVA EXENTO
 * (manual de facturación electrónica RG 4291) y los estados AC activo / EX exento (diseño de
 * registro del archivo de constancias). Sólo casos inequívocos: con dos a la vez no decide.
 */
export function vatConditionFromArca(p: Pick<ArcaPersonData, "taxes" | "monotributoCategory">): number | null {
    const has = (id: string, status: string) => p.taxes.some((t) => t.id === id && t.status === status);
    const found: (number | null)[] = [];
    if (has("30", "AC")) found.push(VAT_CONDITION_RI);
    if (has("32", "AC") || has("30", "EX")) found.push(VAT_CONDITION_EXENTO);
    if (has("20", "AC")) {
        const cat = p.monotributoCategory?.toUpperCase();
        // Sin categoría ARCA los considera datos incompletos: no se sabe si es común, social o promovido.
        found.push(!cat ? null : cat.includes("SOCIAL") ? VAT_CONDITION_MONOTRIBUTO_SOCIAL : cat.includes("PROMOVIDO") ? VAT_CONDITION_MONOTRIBUTO_PROMOVIDO : VAT_CONDITION_MONOTRIBUTO);
    }
    return found.length === 1 ? found[0] : null;
}

export interface ArcaRecordData { name: string | null; vatConditionCode: number | null; address: string | null; locality: string | null; province: string | null }

/** Datos de la ficha que salen de la constancia de ARCA (no informa teléfono ni e-mail). */
export function recordDataFromArca(p: ArcaPersonData): ArcaRecordData {
    const clip = (v: string | null | undefined, max: number) => v?.trim().slice(0, max) || null;
    return {
        name: clip(p.name, 200), vatConditionCode: vatConditionFromArca(p),
        address: clip(p.fiscalAddress?.street, 200), locality: clip(p.fiscalAddress?.locality, 100), province: provinceFromArcaName(p.fiscalAddress?.provinceName ?? null),
    };
}
