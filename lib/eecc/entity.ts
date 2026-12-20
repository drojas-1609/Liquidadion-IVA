import { normalizeCuit } from "@/lib/cuit";
import { JURISDICTIONS, type Jurisdiction } from "./jurisdictions-v1";

/**
 * Validación de los datos societarios que usan los EECC (especificación del
 * módulo de EECC v1.2, sección 2). Lógica pura, apta para cliente y servidor.
 *
 * Nada se completa con valores supuestos: un dato vacío queda en `null` y se
 * informa como INFORMACIÓN FALTANTE (lib/eecc/readiness.ts). Única excepción,
 * decidida con el estudio: un socio o accionista sin la marca se guarda como
 * parte relacionada (lo es por regla general); el usuario puede desmarcarla.
 */

export const LEGAL_FORMS = ["SAS", "SRL", "SA", "SAU", "SECTION_IV", "CIVIL_ASSOCIATION", "FOUNDATION", "OTHER"] as const;
export type LegalForm = (typeof LEGAL_FORMS)[number];
export const LEGAL_FORM_LABEL: Record<LegalForm, string> = {
    SAS: "Sociedad por Acciones Simplificada (SAS)", SRL: "Sociedad de Responsabilidad Limitada (SRL)", SA: "Sociedad Anónima (SA)",
    SAU: "Sociedad Anónima Unipersonal (SAU)", SECTION_IV: "Sociedad de la Sección IV (LGS)", CIVIL_ASSOCIATION: "Asociación civil",
    FOUNDATION: "Fundación", OTHER: "Otra",
};
export const MINUTE_KINDS = ["PARTNERS", "BOARD", "ADMINISTRATION"] as const;
export const MINUTE_KIND_LABEL: Record<(typeof MINUTE_KINDS)[number], string> = { PARTNERS: "Reunión de socios / asamblea", BOARD: "Directorio", ADMINISTRATION: "Órgano de administración" };
export const CAPITAL_KINDS = ["SUBSCRIPTION", "PAYMENT", "INCREASE", "REDUCTION"] as const;
export const CAPITAL_KIND_LABEL: Record<(typeof CAPITAL_KINDS)[number], string> = { SUBSCRIPTION: "Suscripción", PAYMENT: "Integración", INCREASE: "Aumento", REDUCTION: "Reducción" };
export const MEDIUMS = ["TRANSFER", "DEPOSIT", "CASH", "OTHER"] as const;
export const MEDIUM_LABEL: Record<(typeof MEDIUMS)[number], string> = { TRANSFER: "Transferencia", DEPOSIT: "Depósito", CASH: "Efectivo con comprobante", OTHER: "Otro" };
export const LOAN_DIRECTIONS = ["RECEIVED", "GRANTED"] as const;
export const LOAN_DIRECTION_LABEL: Record<(typeof LOAN_DIRECTIONS)[number], string> = { RECEIVED: "Recibido del socio", GRANTED: "Otorgado al socio" };
export const ENTITY_SIZES = ["SMALL", "MEDIUM", "OTHER"] as const;
export type EntitySize = (typeof ENTITY_SIZES)[number];
export const ENTITY_SIZE_LABEL: Record<EntitySize, string> = { SMALL: "Entidad pequeña (EP)", MEDIUM: "Entidad mediana (EM)", OTHER: "Resto de las entidades" };
export const FY_STATUSES = ["OPEN", "CLOSING", "CLOSED", "ISSUED"] as const;
export type FyStatus = (typeof FY_STATUSES)[number];
export const FY_STATUS_LABEL: Record<FyStatus, string> = { OPEN: "Abierto", CLOSING: "En cierre", CLOSED: "Cerrado", ISSUED: "EECC emitidos" };

export class EntityInputError extends Error {
    constructor(public field: string, message: string) { super(message); }
}

type Raw = Record<string, unknown>;

function asObject(raw: unknown, allowed: readonly string[]): Raw {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new EntityInputError("body", "datos inválidos");
    const r = raw as Raw;
    for (const k of Object.keys(r)) if (!allowed.includes(k)) throw new EntityInputError(k, "campo no admitido");
    return r;
}
const empty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

export function text(r: Raw, field: string, max: number, required = false): string | null {
    const v = r[field];
    if (empty(v)) { if (required) throw new EntityInputError(field, "dato obligatorio"); return null; }
    if (typeof v !== "string") throw new EntityInputError(field, "texto inválido");
    const t = v.trim().replace(/\s+/g, " ");
    if (t.length > max) throw new EntityInputError(field, `hasta ${max} caracteres`);
    return t;
}
export function longText(r: Raw, field: string, max: number, required = false): string | null {
    const v = r[field];
    if (empty(v)) { if (required) throw new EntityInputError(field, "dato obligatorio"); return null; }
    if (typeof v !== "string") throw new EntityInputError(field, "texto inválido");
    const t = v.trim();
    if (t.length > max) throw new EntityInputError(field, `hasta ${max} caracteres`);
    return t;
}
export function isoDate(r: Raw, field: string, required = false): string | null {
    const v = r[field];
    if (empty(v)) { if (required) throw new EntityInputError(field, "fecha obligatoria"); return null; }
    const parsed = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== v) throw new EntityInputError(field, "fecha inválida (AAAA-MM-DD)");
    return v;
}
function oneOf<T extends string>(r: Raw, field: string, list: readonly T[], required = false): T | null {
    const v = r[field];
    if (empty(v)) { if (required) throw new EntityInputError(field, "dato obligatorio"); return null; }
    if (!(list as readonly unknown[]).includes(v)) throw new EntityInputError(field, "valor no admitido");
    return v as T;
}
function bool(r: Raw, field: string): boolean {
    const v = r[field];
    if (v === undefined || v === null) return false;
    if (typeof v !== "boolean") throw new EntityInputError(field, "indicá sí o no");
    return v;
}
function cuit(r: Raw, field: string): string {
    const c = normalizeCuit(r[field]);
    if (!c.ok) throw new EntityInputError(field, c.error);
    return c.value;
}
function email(r: Raw, field: string): string | null {
    const t = text(r, field, 254);
    if (t === null) return null;
    const v = t.toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new EntityInputError(field, "correo inválido");
    return v;
}
function url(r: Raw, field: string): string | null {
    const t = text(r, field, 500);
    if (t === null) return null;
    let u: URL;
    try { u = new URL(t); } catch { throw new EntityInputError(field, "enlace inválido"); }
    if (u.protocol !== "https:") throw new EntityInputError(field, "el enlace tiene que empezar con https://");
    return u.toString();
}
/** Importe decimal positivo (punto o coma decimal; sin separadores de miles ambiguos). */
export function amount(r: Raw, field: string, opts: { dp: number; allowZero?: boolean; max?: number } = { dp: 2 }): string {
    const v = r[field];
    if (empty(v)) throw new EntityInputError(field, "importe obligatorio");
    // «1.500» es ambiguo (¿mil quinientos o uno coma cinco?) donde no se admiten 3 decimales: se rechaza y se pide coma
    // decimal sin separador de miles. Con 3 o más decimales (porcentajes, valor nominal) un único punto es decimal;
    // «1.500.000» se rechaza siempre.
    if (typeof v === "string" && /^\d{1,3}(\.\d{3})+$/.test(v.trim()) && (opts.dp < 3 || v.trim().split(".").length > 2)) throw new EntityInputError(field, "sin separador de miles; usá coma para los decimales (p. ej. 1500 o 1,5)");
    const t = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().replace(",", ".") : "";
    const decimals = opts.dp > 0 ? `(\\.\\d{1,${opts.dp}})?` : "";
    const re = new RegExp(`^\\d{1,${opts.max ?? 13}}${decimals}$`);
    if (!re.test(t)) throw new EntityInputError(field, opts.dp === 0 ? "cantidad entera inválida" : `importe inválido (hasta ${opts.dp} decimales)`);
    if (!opts.allowZero && Number(t) === 0) throw new EntityInputError(field, "tiene que ser mayor que cero");
    return t;
}
function idRef(r: Raw, field: string, required = false): string | null {
    const v = r[field];
    if (empty(v)) { if (required) throw new EntityInputError(field, "dato obligatorio"); return null; }
    if (typeof v !== "string" || v.length > 40 || !/^[a-z0-9]+$/i.test(v)) throw new EntityInputError(field, "referencia inválida");
    return v;
}

/**
 * Entidades sin fines de lucro: cómo se presenta la evolución del patrimonio
 * neto (CENCyA 28). COMBINED = estado combinado de evolución del PN y de
 * recursos y gastos (RT 54, párr. 733, cuando no hay capital ni aportes
 * similares); SEPARATE = estados separados. Sin elegir, se propone el
 * combinado cuando la entidad no tiene cuentas de capital.
 */
export const ESFL_EEPN_MODES = ["COMBINED", "SEPARATE"] as const;
export type EsflEepnMode = (typeof ESFL_EEPN_MODES)[number];
export const ESFL_EEPN_MODE_LABEL: Record<EsflEepnMode, string> = {
    COMBINED: "Estado combinado de evolución del PN y de recursos y gastos", SEPARATE: "Estados separados (evolución del PN y recursos y gastos)",
};

export interface CorporateInput {
    legalForm: LegalForm | null; nonProfit: boolean; legalName: string | null;
    /** Sólo entidades sin fines de lucro: exenta del impuesto a las ganancias (CENCyA 28, nota 6). */
    incomeTaxExempt: boolean;
    esflEepnMode: EsflEepnMode | null;
    legalAddress: string | null; legalLocality: string | null; legalProvince: string | null;
    mainActivity: string | null; secondaryActivities: string | null;
    statuteRegisteredOn: string | null; registryReference: string | null; registryCorrelative: string | null;
    noAmendments: boolean; lastAmendmentOn: string | null; lastAmendmentReference: string | null;
    duration: string | null; controlBody: string | null; jurisdiction: Jurisdiction | null;
    fiscalCloseDay: number | null; fiscalCloseMonth: number | null;
}

const CORPORATE_FIELDS = ["legalForm", "nonProfit", "incomeTaxExempt", "esflEepnMode", "legalName", "legalAddress", "legalLocality", "legalProvince", "mainActivity", "secondaryActivities",
    "statuteRegisteredOn", "registryReference", "registryCorrelative", "noAmendments", "lastAmendmentOn", "lastAmendmentReference", "duration", "controlBody",
    "jurisdiction", "fiscalCloseDay", "fiscalCloseMonth"] as const;

export function validateCorporate(raw: unknown): CorporateInput {
    const r = asObject(raw, CORPORATE_FIELDS);
    const legalForm = oneOf(r, "legalForm", LEGAL_FORMS);
    const nonProfit = bool(r, "nonProfit") || legalForm === "CIVIL_ASSOCIATION" || legalForm === "FOUNDATION";
    // Son datos del modelo CENCyA 28: en una entidad con fines de lucro no se guardan (al desmarcarla se limpian).
    const incomeTaxExempt = bool(r, "incomeTaxExempt") && nonProfit;
    const esflEepnMode = nonProfit ? oneOf(r, "esflEepnMode", ESFL_EEPN_MODES) : null;
    const out: CorporateInput = {
        legalForm, nonProfit, incomeTaxExempt, esflEepnMode,
        legalName: text(r, "legalName", 200), legalAddress: text(r, "legalAddress", 200), legalLocality: text(r, "legalLocality", 100), legalProvince: text(r, "legalProvince", 100),
        mainActivity: text(r, "mainActivity", 300), secondaryActivities: longText(r, "secondaryActivities", 600),
        statuteRegisteredOn: isoDate(r, "statuteRegisteredOn"), registryReference: text(r, "registryReference", 200), registryCorrelative: text(r, "registryCorrelative", 100),
        noAmendments: bool(r, "noAmendments"), lastAmendmentOn: isoDate(r, "lastAmendmentOn"), lastAmendmentReference: text(r, "lastAmendmentReference", 200),
        duration: text(r, "duration", 100), controlBody: text(r, "controlBody", 150), jurisdiction: oneOf(r, "jurisdiction", JURISDICTIONS),
        fiscalCloseDay: null, fiscalCloseMonth: null,
    };
    if (out.noAmendments && (out.lastAmendmentOn || out.lastAmendmentReference)) throw new EntityInputError("noAmendments", "marcaste que no registra modificaciones pero cargaste una modificación");
    const d = r.fiscalCloseDay, m = r.fiscalCloseMonth;
    if (!empty(d) || !empty(m)) {
        // Sólo números o texto: Number(true) daría 1 y guardaría el 1 de enero.
        if (typeof m === "boolean" || (typeof m === "object" && m !== null)) throw new EntityInputError("fiscalCloseMonth", "mes de cierre inválido");
        if (typeof d === "boolean" || (typeof d === "object" && d !== null)) throw new EntityInputError("fiscalCloseDay", "día de cierre inválido");
        const day = Number(d), month = Number(m);
        if (!Number.isInteger(month) || month < 1 || month > 12) throw new EntityInputError("fiscalCloseMonth", "mes de cierre inválido");
        const maxDay = new Date(Date.UTC(2024, month, 0)).getUTCDate(); // 2024: admite 29/02
        if (!Number.isInteger(day) || day < 1 || day > maxDay) throw new EntityInputError("fiscalCloseDay", "día de cierre inválido para ese mes");
        out.fiscalCloseDay = day; out.fiscalCloseMonth = month;
    }
    return out;
}

/** Opciones de las actas para los desplegables; si dos rótulos coinciden, se numeran para distinguirlos. */
export function minuteOptions(minutes: { id: string; heldOn: string; topics: string }[]) {
    const base = minutes.map((m) => `${m.heldOn.split("-").reverse().join("/")} · ${m.topics.slice(0, 40)}`);
    const total = new Map<string, number>(), seen = new Map<string, number>();
    for (const l of base) total.set(l, (total.get(l) ?? 0) + 1);
    return minutes.map((m, i) => {
        const l = base[i];
        if (total.get(l)! < 2) return { value: m.id, label: l };
        const k = (seen.get(l) ?? 0) + 1; seen.set(l, k);
        return { value: m.id, label: `${l} (${k} de ${total.get(l)})` };
    });
}

export function validatePartner(raw: unknown) {
    const r = asObject(raw, ["fullName", "cuit", "sharePercent", "relatedParty"]);
    let sharePercent: string | null = null;
    if (!empty(r.sharePercent)) {
        sharePercent = amount(r, "sharePercent", { dp: 4, max: 3 });
        if (Number(sharePercent) > 100) throw new EntityInputError("sharePercent", "la participación no puede superar el 100 %");
    }
    return { fullName: text(r, "fullName", 150, true)!, cuit: cuit(r, "cuit"), sharePercent, relatedParty: r.relatedParty === undefined || r.relatedParty === null ? true : bool(r, "relatedParty") };
}

export function validateOfficer(raw: unknown) {
    const r = asObject(raw, ["fullName", "cuit", "position", "mandateFrom", "mandateTo", "signsStatements"]);
    const v = {
        fullName: text(r, "fullName", 150, true)!, cuit: cuit(r, "cuit"), position: text(r, "position", 80, true)!,
        mandateFrom: isoDate(r, "mandateFrom"), mandateTo: isoDate(r, "mandateTo"), signsStatements: bool(r, "signsStatements"),
    };
    if (v.mandateFrom && v.mandateTo && v.mandateFrom > v.mandateTo) throw new EntityInputError("mandateTo", "el mandato termina antes de empezar");
    return v;
}

export function validateMinute(raw: unknown) {
    const r = asObject(raw, ["kind", "heldOn", "topics", "resolutions", "documentUrl"]);
    return { kind: oneOf(r, "kind", MINUTE_KINDS, true)!, heldOn: isoDate(r, "heldOn", true)!, topics: longText(r, "topics", 1000, true)!, resolutions: longText(r, "resolutions", 4000), documentUrl: url(r, "documentUrl") };
}

export function validateCapitalEvent(raw: unknown) {
    const r = asObject(raw, ["kind", "date", "shareClass", "quantity", "nominalValue", "subscribedAmount", "paidInAmount", "minuteId"]);
    const v = {
        kind: oneOf(r, "kind", CAPITAL_KINDS, true)!, date: isoDate(r, "date", true)!, shareClass: text(r, "shareClass", 60, true)!,
        quantity: amount(r, "quantity", { dp: 0, allowZero: true, max: 18 }), nominalValue: amount(r, "nominalValue", { dp: 4, max: 11 }),
        subscribedAmount: empty(r.subscribedAmount) ? "0" : amount(r, "subscribedAmount", { dp: 2, allowZero: true }),
        paidInAmount: empty(r.paidInAmount) ? "0" : amount(r, "paidInAmount", { dp: 2, allowZero: true }),
        minuteId: idRef(r, "minuteId"),
    };
    if (Number(v.subscribedAmount) === 0 && Number(v.paidInAmount) === 0) throw new EntityInputError("subscribedAmount", "indicá el importe suscripto o integrado");
    // En una suscripción o un aumento se integra, como mucho, lo suscripto; el resto se integra después con eventos de pago.
    if ((v.kind === "SUBSCRIPTION" || v.kind === "INCREASE") && Number(v.paidInAmount) > Number(v.subscribedAmount)) throw new EntityInputError("paidInAmount", "no puede superar el importe suscripto");
    return v;
}

export function validateContribution(raw: unknown) {
    const r = asObject(raw, ["partnerId", "integratedOn", "amount", "medium", "agreementOn", "agreementUrl", "approvalMinuteId", "conversionTerms"]);
    return {
        partnerId: idRef(r, "partnerId", true)!, integratedOn: isoDate(r, "integratedOn", true)!, amount: amount(r, "amount"),
        medium: oneOf(r, "medium", MEDIUMS, true)!, agreementOn: isoDate(r, "agreementOn"), agreementUrl: url(r, "agreementUrl"),
        approvalMinuteId: idRef(r, "approvalMinuteId"), conversionTerms: longText(r, "conversionTerms", 2000),
    };
}

export function validateLoan(raw: unknown) {
    const r = asObject(raw, ["partnerId", "date", "amount", "direction", "interestRate", "term", "nonDemandAgreementOn", "agreementUrl"]);
    return {
        partnerId: idRef(r, "partnerId", true)!, date: isoDate(r, "date", true)!, amount: amount(r, "amount"), direction: oneOf(r, "direction", LOAN_DIRECTIONS, true)!,
        interestRate: text(r, "interestRate", 100), term: text(r, "term", 200), nonDemandAgreementOn: isoDate(r, "nonDemandAgreementOn"), agreementUrl: url(r, "agreementUrl"),
    };
}

export function validateAuditor(raw: unknown) {
    const r = asObject(raw, ["fullName", "title", "registration", "cuit", "email", "active"]);
    return {
        fullName: text(r, "fullName", 150, true)!, title: text(r, "title", 120, true)!, registration: text(r, "registration", 150, true)!,
        cuit: cuit(r, "cuit"), email: email(r, "email"), active: r.active === undefined || r.active === null ? true : bool(r, "active"),
    };
}

export function validateFiscalYearEecc(raw: unknown) {
    const r = asObject(raw, ["number", "entitySize", "entitySizeBasis", "auditorId"]);
    let number: number | null = null;
    if (!empty(r.number)) {
        // Texto sólo con dígitos: Number("0x1A") o Number("1e2") darían otro número que el escrito.
        if (typeof r.number === "string" && !/^\d+$/.test(r.number.trim())) throw new EntityInputError("number", "número de ejercicio inválido");
        if (typeof r.number !== "number" && typeof r.number !== "string") throw new EntityInputError("number", "número de ejercicio inválido");
        number = Number(r.number);
        if (!Number.isInteger(number) || number < 1 || number > 999) throw new EntityInputError("number", "número de ejercicio inválido");
    }
    const entitySize = oneOf(r, "entitySize", ENTITY_SIZES);
    const entitySizeBasis = longText(r, "entitySizeBasis", 1000);
    if (entitySize && !entitySizeBasis) throw new EntityInputError("entitySizeBasis", "la clasificación del ente necesita su fundamento");
    const auditorId = empty(r.auditorId) ? null : typeof r.auditorId === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(r.auditorId) ? r.auditorId : (() => { throw new EntityInputError("auditorId", "contador inválido"); })();
    return { number, entitySize, entitySizeBasis, auditorId };
}
