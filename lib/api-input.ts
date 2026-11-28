import "server-only";
import { Prisma } from "@prisma/client";
import { D, moneyInRange, MONEY_MAX } from "./decimal";
import { parseMoney, parseRate } from "./validation/decimal";
import { normalizeCuit } from "./cuit";
import { CLIENT_CONDITION_ERROR, isClientCondition } from "./client-condition";
import { LEGACY_INITIAL_IIBB_RATE } from "./legacy-iibb-rate";
import { normalizeContactEmail, normalizeContactPhone, validateIibbProfile, type IibbProfileData } from "./client-profile";
import { isValidPeriodMonth, isValidPeriodYear, periodYearRange } from "./period";
import type { InvoiceCategory, InvoiceModelData } from "./invoice-model";
import { IMPORT_ONLY_VOUCHER_CODES, importOnlyVoucherMessage, VAT_CONDITIONS, VOUCHER_TYPES, type VoucherVariant } from "./arca/catalogs";
import { isTaxRecordType, type TaxRecordType } from "./tax-types";

/**
 * Construcción y validación de los `data` de creación para las rutas de API.
 *
 * Toda la validación de decimales pasa por `lib/validation/decimal` (strings,
 * sin `parseFloat`).
 *
 * Tarea 3B: cuando `ok === false` el `status` es 422 (UNPROCESSABLE_ENTITY):
 * el JSON es válido pero los datos son semánticamente inválidos. El 400
 * (BAD_REQUEST) queda reservado para JSON ausente/malformado y lo produce
 * `parseJsonBody` (lib/auth/authz), ANTES de llegar acá.
 *
 * `invoices` recalcula SIEMPRE `vatAmount` y `totalAmount` en el servidor con
 * `lib/decimal`; ignora cualquier valor de esos campos enviado por el cliente.
 */

export type InputResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 422; field: string; error: string };

function fail(field: string, error: string): { ok: false; status: 422; field: string; error: string } {
  return { ok: false, status: 422, field, error };
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

/**
 * Fecha calendario estricta `YYYY-MM-DD` -> medianoche UTC del mismo día; si
 * no, null. Rechaza horas, zonas, offsets, barras, espacios (sin trim) y
 * formatos alternativos. Sin fecha mínima.
 */
export function parseIsoDateOnly(v: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  // Ida y vuelta UTC: descarta días inexistentes (2026-02-30 -> 2026-03-02).
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? d : null;
}

/** `true` si el día UTC de `date` cae en el mes (1-12) y año del período. Pura: no consulta la base. */
export function isDateInPeriod(date: Date, period: { month: number; year: number }): boolean {
  return date.getUTCFullYear() === period.year && date.getUTCMonth() + 1 === period.month;
}

function parseIntStrict(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
  return null;
}

// ── Period ─────────────────────────────────────────────────────────────────

export interface PeriodCreateData {
  clientId: string;
  month: number;
  year: number;
}

/**
 * Valida la forma de un alta de período. NO comprueba que `clientId` exista ni
 * pertenezca a la organización: de eso se ocupa `requireClientAccess` (404).
 */
export function buildPeriodInput(body: unknown, now: Date = new Date()): InputResult<PeriodCreateData> {
  if (typeof body !== "object" || body === null) return fail("body", "cuerpo inválido");
  const b = body as Record<string, unknown>;

  if (!nonEmptyString(b.clientId)) return fail("clientId", "clientId requerido");

  const month = parseIntStrict(b.month);
  if (month === null || !isValidPeriodMonth(month)) return fail("month", "mes inválido (1 a 12)");

  // Misma regla (UTC) que el formulario de alta: lib/period.ts.
  const year = parseIntStrict(b.year);
  if (year === null || !isValidPeriodYear(year, now)) {
    const { min, max } = periodYearRange(now);
    return fail("year", `año inválido (${min} a ${max})`);
  }

  return { ok: true, data: { clientId: b.clientId, month, year } };
}

// ── Invoice ────────────────────────────────────────────────────────────────

/**
 * Un neto válido puede derivar en un IVA o total fuera de NUMERIC(18,2). Se
 * corta con 422; nunca llega como 500 desde PostgreSQL.
 */
export function modelRangeError(model: InvoiceModelData): { field: string; error: string } | null {
  const limit = `debe estar entre -${MONEY_MAX.toFixed(2)} y ${MONEY_MAX.toFixed(2)}`;
  if (!moneyInRange(model.totalVatAmount)) {
    return { field: "vatAmount", error: `el IVA calculado (${model.totalVatAmount.toFixed(2)}) queda fuera de rango: ${limit}` };
  }
  if (!moneyInRange(model.voucherTotalAmount)) {
    return { field: "totalAmount", error: `el total calculado (${model.voucherTotalAmount.toFixed(2)}) queda fuera de rango: ${limit}` };
  }
  return null;
}

// ── Invoice: contrato v2 (matriz normativa) ────────────────────────────────

export const INVOICE_CONTRACT_VERSION = 2;
export const INVOICE_CONTRACT_OUTDATED_MESSAGE =
  "contrato de comprobantes obsoleto: la solicitud debe usar contractVersion 2";

const VOUCHER_VARIANT_CODES: readonly VoucherVariant[] = ["NONE", "PAGO_EN_CBU_INFORMADA"];

export interface InvoiceV2Data {
  category: InvoiceCategory;
  periodId: string;
  /** Medianoche UTC del día informado. */
  date: Date;
  /** El mismo día como `AAAA-MM-DD` (matriz y clase jurídica). */
  dateIso: string;
  voucherCode: number;
  voucherVariant: VoucherVariant | null;
  pointOfSale: number;
  number: number;
  counterparty: {
    name: string;
    docType: number;
    /** Tal como llegó (sin espacios en los extremos); lo normaliza lib/arca/document-rules. */
    docNumber: string;
    vatConditionCode: number;
  };
  turivaRelationCode: string | null;
  /** Neto informado; una nota de crédito puede venir con signo negativo. */
  netAmount: Prisma.Decimal;
  vatRate: Prisma.Decimal;
  /**
   * Sólo con documento 99 (lib/arca/unidentified-buyer): venta individual sin
   * identificar o venta global diaria (con el último número del rango y la
   * confirmación de que cada comprobante es menor al umbral). null = no aplica.
   */
  unidentifiedSale: { mode: "INDIVIDUAL" | "GLOBAL_DAILY" | null; numberTo: number | null; belowThresholdConfirmed: boolean } | null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Máximo de `Invoice.pointOfSale` / `Invoice.number` (Int de Prisma = integer de PostgreSQL, 32 bits). */
export const VOUCHER_INT_MAX = 2147483647;

/** Entero JSON en 1..VOUCHER_INT_MAX (nunca llega a la base un valor que la columna rechace). */
const positiveSafeInteger = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= VOUCHER_INT_MAX ? v : null;

/**
 * Contrato v2 de POST /api/invoices: SÓLO la forma. La matriz normativa, el
 * documento y el modelo se resuelven con datos de la base (lib/manual-invoice).
 * Sin `contractVersion` exactamente igual al número 2 -> 422 contractVersion
 * (incluido el contrato anterior completo, p. ej. `type: "FC T"`).
 * Se ignoran clientId, organizationId, condición del cliente, lidSection,
 * source, vatAmount, totalAmount, clase jurídica, leyendas y toda otra clave.
 */
export function buildInvoiceInputV2(body: unknown): InputResult<InvoiceV2Data> {
  if (!isPlainObject(body)) return fail("body", "cuerpo inválido");
  const b = body;

  if (b.contractVersion !== INVOICE_CONTRACT_VERSION) return fail("contractVersion", INVOICE_CONTRACT_OUTDATED_MESSAGE);

  const category = b.category;
  if (category !== "SALES" && category !== "PURCHASES") {
    return fail("category", "category debe ser SALES o PURCHASES");
  }
  if (!nonEmptyString(b.periodId)) return fail("periodId", "periodId requerido");

  if (!nonEmptyString(b.date)) return fail("date", "fecha requerida");
  const date = parseIsoDateOnly(b.date);
  if (date === null) return fail("date", "fecha inválida: debe ser AAAA-MM-DD y existir en el calendario");

  if (typeof b.voucherCode !== "number" || !Number.isInteger(b.voucherCode)) {
    return fail("voucherCode", "tipo de comprobante requerido (código oficial numérico)");
  }
  const voucherCode = b.voucherCode;
  if (!VOUCHER_TYPES.some((v) => v.code === voucherCode)) {
    return fail("voucherCode", "tipo de comprobante fuera del catálogo oficial");
  }
  if (IMPORT_ONLY_VOUCHER_CODES.has(voucherCode)) return fail("voucherCode", importOnlyVoucherMessage(voucherCode));

  let voucherVariant: VoucherVariant | null = null;
  if (b.voucherVariant !== undefined && b.voucherVariant !== null) {
    if (!(VOUCHER_VARIANT_CODES as readonly unknown[]).includes(b.voucherVariant)) {
      return fail("voucherVariant", "variante inválida (NONE o PAGO_EN_CBU_INFORMADA)");
    }
    voucherVariant = b.voucherVariant as VoucherVariant;
  }

  // Entero JSON positivo dentro del rango de la columna: se rechazan 0,
  // negativos, decimales, valores mayores a VOUCHER_INT_MAX y texto (incluido
  // "1" o "1e3"). Mismo criterio que el formulario (lib/invoice-form-client).
  const pointOfSale = positiveSafeInteger(b.pointOfSale);
  if (pointOfSale === null) return fail("pointOfSale", `punto de venta inválido: debe ser un entero entre 1 y ${VOUCHER_INT_MAX}`);
  const number = positiveSafeInteger(b.number);
  if (number === null) return fail("number", `número de comprobante inválido: debe ser un entero entre 1 y ${VOUCHER_INT_MAX}`);

  if (!isPlainObject(b.counterparty)) return fail("counterparty", "datos de la contraparte requeridos");
  const cp = b.counterparty;
  if (!nonEmptyString(cp.name)) return fail("counterpartyName", "razón social de la contraparte requerida");
  if (typeof cp.docType !== "number" || !Number.isInteger(cp.docType)) {
    return fail("counterpartyDocType", "tipo de documento requerido (código numérico)");
  }
  if (!nonEmptyString(cp.docNumber)) return fail("counterpartyDocNumber", "número de documento requerido");
  const vatConditionCode = cp.vatConditionCode;
  if (typeof vatConditionCode !== "number" || !VAT_CONDITIONS.some((c) => c.code === vatConditionCode)) {
    return fail("counterpartyVatConditionCode", "condición fiscal de la contraparte inválida (tabla oficial de tipos de responsables)");
  }

  let turivaRelationCode: string | null = null;
  if (b.turivaRelationCode !== undefined && b.turivaRelationCode !== null) {
    if (typeof b.turivaRelationCode !== "string") return fail("turivaRelationCode", "relación TurIVA inválida (0001 a 0006)");
    turivaRelationCode = b.turivaRelationCode;
  }

  const net = parseMoney(b.netAmount, { allowNegative: true });
  if (!net.ok) return fail("netAmount", net.error);
  const rate = parseRate(b.vatRate);
  if (!rate.ok) return fail("vatRate", rate.error);

  let unidentifiedSale: InvoiceV2Data["unidentifiedSale"] = null;
  if (b.unidentifiedSale !== undefined && b.unidentifiedSale !== null) {
    if (!isPlainObject(b.unidentifiedSale)) return fail("unidentifiedSaleMode", "datos de la venta sin identificar inválidos");
    const u = b.unidentifiedSale;
    if (u.mode !== undefined && u.mode !== null && u.mode !== "INDIVIDUAL" && u.mode !== "GLOBAL_DAILY") return fail("unidentifiedSaleMode", "modo inválido (INDIVIDUAL o GLOBAL_DAILY)");
    let numberTo: number | null = null;
    if (u.numberTo !== undefined && u.numberTo !== null) {
      numberTo = positiveSafeInteger(u.numberTo);
      if (numberTo === null) return fail("numberTo", `número hasta inválido: debe ser un entero entre 1 y ${VOUCHER_INT_MAX}`);
    }
    if (u.belowThresholdConfirmed !== undefined && typeof u.belowThresholdConfirmed !== "boolean") return fail("belowThresholdConfirmed", "confirmación inválida");
    unidentifiedSale = { mode: (u.mode as "INDIVIDUAL" | "GLOBAL_DAILY" | null | undefined) ?? null, numberTo, belowThresholdConfirmed: u.belowThresholdConfirmed === true };
  }

  return {
    ok: true,
    data: {
      category,
      periodId: b.periodId,
      date,
      dateIso: b.date,
      voucherCode,
      voucherVariant,
      pointOfSale,
      number,
      counterparty: {
        name: cp.name.trim(),
        docType: cp.docType,
        docNumber: cp.docNumber.trim(),
        vatConditionCode,
      },
      turivaRelationCode,
      netAmount: net.value,
      vatRate: rate.value,
      unidentifiedSale,
    },
  };
}

// ── Invoice: edición y baja (concurrencia optimista) ────────────────────────

export const EXPECTED_UPDATED_AT_ERROR =
  "expectedUpdatedAt inválido: debe ser la fecha ISO exacta del comprobante (AAAA-MM-DDTHH:mm:ss.sssZ)";

/**
 * `updatedAt` que vio el usuario: ISO estricto con milisegundos y `Z`, que
 * además debe existir y volver al MISMO texto con `toISOString()` (así la
 * comparación contra la fila bloqueada es exacta, en milisegundos).
 */
export function parseExpectedUpdatedAt(v: unknown): InputResult<Date> {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) {
    return fail("expectedUpdatedAt", EXPECTED_UPDATED_AT_ERROR);
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime()) || d.toISOString() !== v) return fail("expectedUpdatedAt", EXPECTED_UPDATED_AT_ERROR);
  return { ok: true, data: d };
}

export interface InvoiceUpdateData extends InvoiceV2Data {
  expectedUpdatedAt: Date;
}

/**
 * PATCH /api/invoices/[id]: el contrato v2 COMPLETO (mismas reglas y mensajes
 * que el alta) más `expectedUpdatedAt`. Cualquier otra clave se ignora.
 */
export function buildInvoiceUpdateInput(body: unknown): InputResult<InvoiceUpdateData> {
  const v2 = buildInvoiceInputV2(body);
  if (!v2.ok) return v2;
  const expected = parseExpectedUpdatedAt((body as Record<string, unknown>).expectedUpdatedAt);
  if (!expected.ok) return expected;
  return { ok: true, data: { ...v2.data, expectedUpdatedAt: expected.data } };
}

// ── TaxRecord ──────────────────────────────────────────────────────────────

/** Máximo de caracteres (puntos de código) de `TaxRecord.description`, tras el trim. */
export const TAX_DESCRIPTION_MAX = 200;

export const TAX_PERIOD_IMMUTABLE_MESSAGE =
  "No se puede cambiar el período de una retención/percepción: eliminala y cargala en el período correcto.";

/** Campos de negocio de un TaxRecord, comunes al alta y a la edición. */
export interface TaxFieldsData extends TaxDetailData {
  /** Medianoche UTC del día informado (`AAAA-MM-DD`). */
  date: Date;
  type: TaxRecordType;
  /** Estrictamente mayor que cero, hasta 2 decimales, dentro de NUMERIC(18,2). */
  amount: Prisma.Decimal;
  description: string | null;
}

/**
 * Detalle del F.2051 (F2051-IVA-especificacion-de-importaciones.pdf, 12/11/2025).
 * Todo opcional al cargar (null = sin dato; la exportación lo exige); el
 * reemplazo es completo: una clave ausente se guarda como null.
 */
export interface TaxDetailData {
  nature: "RETENTION" | "PERCEPTION" | "CUSTOMS_PERCEPTION" | null;
  taxCode: number | null;
  regimeCode: number | null;
  agentCuit: string | null;
  intermediaryCuit: string | null;
  voucherTypeCode: number | null;
  voucherNumber: string | null;
  certificateNumber: string | null;
  customsDocument: string | null;
  invoiceId: string | null;
}

/** Tabla "tipo de comprobantes" del F.2051 (códigos admitidos en la importación). */
export const F2051_VOUCHER_TYPE_CODES: readonly number[] = [
  1, 2, 3, 4, 5, 6, 9, 10, 11, 17, 18, 19, 20, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60,
];
const F2051_NUMBER_RE = /^[0-9A-Za-z]+(-[0-9A-Za-z]+)?$/;
const CUSTOMS_DOCUMENT_RE = /^\d{2}-\d{3}-[0-9A-Z]{4}-\d{6}-[A-HJ-NPR-Z]$/;
const CUID_RE = /^[a-z0-9]{20,40}$/;

function optionalCuitDigits(v: unknown, field: string): InputResult<string | null> {
  if (v === undefined || v === null || v === "") return { ok: true, data: null };
  const r = normalizeCuit(v);
  if (!r.ok) return fail(field, r.error);
  return { ok: true, data: r.value.replace(/-/g, "") };
}
function optionalPositiveInt(v: unknown, field: string, max: number): InputResult<number | null> {
  if (v === undefined || v === null || v === "") return { ok: true, data: null };
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isInteger(n) || n <= 0 || n > max) return fail(field, "debe ser un número entero positivo");
  return { ok: true, data: n };
}
function optionalPattern(v: unknown, field: string, re: RegExp, max: number, message: string): InputResult<string | null> {
  if (v === undefined || v === null) return { ok: true, data: null };
  if (typeof v !== "string") return fail(field, message);
  const t = v.trim();
  if (t === "") return { ok: true, data: null };
  if (t.length > max || !re.test(t)) return fail(field, message);
  return { ok: true, data: t };
}

function parseTaxDetail(b: Record<string, unknown>, type: TaxRecordType): InputResult<TaxDetailData> {
  const nature = b.nature === undefined || b.nature === null || b.nature === "" ? null : b.nature;
  if (nature !== null && nature !== "RETENTION" && nature !== "PERCEPTION" && nature !== "CUSTOMS_PERCEPTION") return fail("nature", "naturaleza inválida");
  if (nature !== null && !type.includes("IVA")) return fail("nature", "el detalle del F.2051 es sólo para retenciones y percepciones de IVA");
  if (nature === "RETENTION" && type !== "RETENCION IVA") return fail("nature", "una retención debe ser de tipo Retención IVA");
  if ((nature === "PERCEPTION" || nature === "CUSTOMS_PERCEPTION") && type !== "PERCEPCION IVA") return fail("nature", "una percepción debe ser de tipo Percepción IVA");

  const taxCode = optionalPositiveInt(b.taxCode, "taxCode", 999);
  if (!taxCode.ok) return taxCode;
  if (taxCode.data !== null && taxCode.data !== 767 && taxCode.data !== 216) return fail("taxCode", "impuesto: 767 o 216 según corresponda");
  const regimeCode = optionalPositiveInt(b.regimeCode, "regimeCode", 99999);
  if (!regimeCode.ok) return regimeCode;
  const agentCuit = optionalCuitDigits(b.agentCuit, "agentCuit");
  if (!agentCuit.ok) return agentCuit;
  const intermediaryCuit = optionalCuitDigits(b.intermediaryCuit, "intermediaryCuit");
  if (!intermediaryCuit.ok) return intermediaryCuit;
  const voucherTypeCode = optionalPositiveInt(b.voucherTypeCode, "voucherTypeCode", 999);
  if (!voucherTypeCode.ok) return voucherTypeCode;
  if (voucherTypeCode.data !== null && !F2051_VOUCHER_TYPE_CODES.includes(voucherTypeCode.data)) return fail("voucherTypeCode", "tipo de comprobante fuera de la tabla del F.2051");
  const numberMsg = "número con dígitos o letras y a lo sumo un guion intermedio";
  const voucherNumber = optionalPattern(b.voucherNumber, "voucherNumber", F2051_NUMBER_RE, 20, numberMsg);
  if (!voucherNumber.ok) return voucherNumber;
  const certificateNumber = optionalPattern(b.certificateNumber, "certificateNumber", F2051_NUMBER_RE, 40, numberMsg);
  if (!certificateNumber.ok) return certificateNumber;
  const customsDocument = optionalPattern(b.customsDocument, "customsDocument", CUSTOMS_DOCUMENT_RE, 24, "liquidación o despacho con formato 99-999-XXXX-999999-X (la última letra no puede ser I, O ni Q)");
  if (!customsDocument.ok) return customsDocument;
  let invoiceId: string | null = null;
  if (b.invoiceId !== undefined && b.invoiceId !== null && b.invoiceId !== "") {
    if (typeof b.invoiceId !== "string" || !CUID_RE.test(b.invoiceId)) return fail("invoiceId", "comprobante inválido");
    invoiceId = b.invoiceId;
  }

  // Coherencia por naturaleza (sin completar nada por defecto).
  if (nature !== "RETENTION" && (taxCode.data !== null || certificateNumber.data !== null)) return fail(taxCode.data !== null ? "taxCode" : "certificateNumber", "el impuesto y el certificado son sólo de retenciones");
  if (nature !== "CUSTOMS_PERCEPTION" && customsDocument.data !== null) return fail("customsDocument", "la liquidación o despacho es sólo de percepciones aduaneras");
  if (nature === "CUSTOMS_PERCEPTION" && (agentCuit.data !== null || voucherTypeCode.data !== null || voucherNumber.data !== null)) return fail("agentCuit", "la percepción aduanera no lleva agente ni comprobante");
  if (nature !== "PERCEPTION" && invoiceId !== null) return fail("invoiceId", "sólo una percepción se toma de un comprobante de compra");
  if (nature === null && (regimeCode.data !== null || agentCuit.data !== null || intermediaryCuit.data !== null || voucherTypeCode.data !== null || voucherNumber.data !== null)) {
    return fail("nature", "indicá si es retención, percepción o percepción aduanera");
  }
  return {
    ok: true,
    data: {
      nature, taxCode: taxCode.data, regimeCode: regimeCode.data, agentCuit: agentCuit.data, intermediaryCuit: intermediaryCuit.data,
      voucherTypeCode: voucherTypeCode.data, voucherNumber: voucherNumber.data, certificateNumber: certificateNumber.data,
      customsDocument: customsDocument.data, invoiceId,
    },
  };
}

export interface TaxCreateData extends TaxFieldsData {
  periodId: string;
}

/** PATCH /api/taxes/[id]: reemplazo completo de los campos + token de concurrencia. */
export interface TaxUpdateData extends TaxFieldsData {
  expectedUpdatedAt: Date;
}

/** Tipo «nota de crédito» de la tabla de comprobantes del F.2051. */
export const CREDIT_NOTE_F2051 = 3;
export const TAX_NEGATIVE_AMOUNT_MESSAGE =
  "un importe negativo sólo corresponde a una percepción de una nota de crédito (naturaleza percepción y tipo de comprobante 3)";

/**
 * Reglas comunes de alta y edición. La pertenencia de la fecha al mes/año del
 * período NO se controla acá: requiere el Period leído bajo el bloqueo.
 */
function parseTaxFields(b: Record<string, unknown>): InputResult<TaxFieldsData> {
  if (!nonEmptyString(b.date)) return fail("date", "fecha requerida");
  const date = parseIsoDateOnly(b.date);
  if (date === null) return fail("date", "fecha inválida: debe ser AAAA-MM-DD y existir en el calendario");

  if (!nonEmptyString(b.type)) return fail("type", "tipo requerido");
  if (!isTaxRecordType(b.type)) return fail("type", "tipo fuera del catálogo de retenciones/percepciones");

  // Negativo sólo para la percepción de una nota de crédito (tipo 3 del F.2051): así la informa
  // ARCA en el CSV de percepciones impositivas (decisión del estudio, 28/11/2026). Se valida abajo.
  const amount = parseMoney(b.amount, { allowNegative: true });
  if (!amount.ok) return fail("amount", amount.error);
  if (amount.value.isZero()) return fail("amount", "el importe no puede ser cero");

  let description: string | null;
  if (b.description === undefined || b.description === null) description = null;
  else if (typeof b.description === "string") {
    const trimmed = b.description.trim();
    if (Array.from(trimmed).length > TAX_DESCRIPTION_MAX) {
      return fail("description", `descripción demasiado larga (máximo ${TAX_DESCRIPTION_MAX} caracteres)`);
    }
    description = trimmed === "" ? null : trimmed;
  } else return fail("description", "descripción inválida: debe ser texto");

  const detail = parseTaxDetail(b, b.type);
  if (!detail.ok) return detail;
  if (amount.value.isNegative() && !(detail.data.nature === "PERCEPTION" && detail.data.voucherTypeCode === CREDIT_NOTE_F2051)) {
    return fail("amount", TAX_NEGATIVE_AMOUNT_MESSAGE);
  }
  return { ok: true, data: { date, type: b.type, amount: amount.value, description, ...detail.data } };
}

/**
 * POST /api/taxes. Se ignoran organizationId, clientId, autoría y toda otra
 * clave del body.
 */
export function buildTaxInput(body: unknown): InputResult<TaxCreateData> {
  if (!isPlainObject(body)) return fail("body", "cuerpo inválido");
  const b = body;

  if (!nonEmptyString(b.date)) return fail("date", "fecha requerida");
  if (!nonEmptyString(b.type)) return fail("type", "tipo requerido");
  if (!nonEmptyString(b.periodId)) return fail("periodId", "periodId requerido");

  const fields = parseTaxFields(b);
  if (!fields.ok) return fields;
  return { ok: true, data: { ...fields.data, periodId: b.periodId } };
}

/**
 * PATCH /api/taxes/[id]: mismas reglas que el alta más `expectedUpdatedAt`.
 * `periodId` es opcional; si viene, debe ser exactamente `expectedPeriodId`
 * (el período no se cambia). Se ignoran organizationId, clientId, autoría y
 * toda otra clave del body.
 */
export function buildTaxUpdateInput(body: unknown, expectedPeriodId: string): InputResult<TaxUpdateData> {
  if (!isPlainObject(body)) return fail("body", "cuerpo inválido");
  const b = body;

  const fields = parseTaxFields(b);
  if (!fields.ok) return fields;

  if (b.periodId !== undefined && b.periodId !== expectedPeriodId) {
    return fail("periodId", TAX_PERIOD_IMMUTABLE_MESSAGE);
  }

  const expected = parseExpectedUpdatedAt(b.expectedUpdatedAt);
  if (!expected.ok) return expected;

  return { ok: true, data: { ...fields.data, expectedUpdatedAt: expected.data } };
}

// ── Client ────────────────────────────────────────────────────────────────

export interface ClientCreateData {
  name: string;
  cuit: string;
  condition: string;
  address: string | null;
  defaultIibbRate: Prisma.Decimal;
  /** Contacto confirmado por el estudio: obligatorio en altas nuevas. */
  phone: string;
  contactEmail: string;
  /** Perfil IIBB informativo (opcional en el alta; null = sin clasificar). */
  iibb: IibbProfileData | null;
}

/** Valida `iibb` si viene; ausente o null -> null. */
function iibbInput(v: unknown): InputResult<IibbProfileData | null> {
  if (v === undefined || v === null) return { ok: true, data: null };
  const r = validateIibbProfile(v);
  return r.ok ? { ok: true, data: r.value } : fail(r.field, r.error);
}

export function buildClientInput(body: unknown): InputResult<ClientCreateData> {
  if (typeof body !== "object" || body === null) return fail("body", "cuerpo inválido");
  const b = body as Record<string, unknown>;

  if (!nonEmptyString(b.name)) return fail("name", "nombre requerido");
  // Canónico NN-NNNNNNNN-N antes de persistir: la unicidad por organización
  // compara siempre el mismo formato.
  const cuit = normalizeCuit(b.cuit);
  if (!cuit.ok) return fail("cuit", cuit.error);
  if (!nonEmptyString(b.condition)) return fail("condition", "condición fiscal requerida");
  const condition = b.condition.trim();
  if (!isClientCondition(condition)) return fail("condition", CLIENT_CONDITION_ERROR);

  const address =
    b.address === undefined || b.address === null || b.address === ""
      ? null
      : typeof b.address === "string"
        ? b.address
        : null;

  let defaultIibbRate: Prisma.Decimal;
  if (b.defaultIibbRate === undefined || b.defaultIibbRate === null || b.defaultIibbRate === "") {
    defaultIibbRate = D(LEGACY_INITIAL_IIBB_RATE);
  } else {
    const parsed = parseRate(b.defaultIibbRate);
    if (!parsed.ok) return fail("defaultIibbRate", parsed.error);
    defaultIibbRate = parsed.value;
  }

  // Contactos: obligatorios en altas nuevas (los históricos pueden no tenerlos).
  const phone = normalizeContactPhone(b.phone);
  if (!phone.ok) return fail("phone", phone.error);
  const contactEmail = normalizeContactEmail(b.contactEmail);
  if (!contactEmail.ok) return fail("contactEmail", contactEmail.error);

  const iibb = iibbInput(b.iibb);
  if (!iibb.ok) return iibb;

  return {
    ok: true,
    data: {
      name: b.name,
      cuit: cuit.value,
      condition,
      address,
      defaultIibbRate,
      phone: phone.value,
      contactEmail: contactEmail.value,
      iibb: iibb.data,
    },
  };
}

// ── Client (edición parcial) ────────────────────────────────────────────────

/** Campos escalares editables de un Client. Cualquier otra clave del body se IGNORA. */
export const CLIENT_UPDATABLE_FIELDS = ["name", "cuit", "condition", "address", "defaultIibbRate"] as const;
export type ClientUpdatableField = (typeof CLIENT_UPDATABLE_FIELDS)[number];

export type ClientUpdateFields = Partial<Pick<ClientCreateData, ClientUpdatableField>> & {
  /**
   * Contactos: ausente = sin cambios; string = valor validado; null = el body
   * pidió VACIARLO (la ruta lo rechaza si ya había un valor confirmado, y lo
   * ignora si el cliente histórico no lo tenía).
   */
  phone?: string | null;
  contactEmail?: string | null;
  /** Perfil IIBB completo (reemplazo total); ausente = sin cambios. */
  iibb?: IibbProfileData;
};

export const CLIENT_EXPECTED_UPDATED_AT_ERROR =
  "expectedUpdatedAt inválido: debe ser la fecha ISO exacta del cliente (AAAA-MM-DDTHH:mm:ss.sssZ)";

export type ClientUpdateData = ClientUpdateFields & {
  /**
   * `Client.updatedAt` que vio el formulario al abrirse: versión del cliente
   * COMPLETO (campos generales, contactos y ficha IIBB). Obligatorio.
   */
  expectedUpdatedAt: Date;
};

/**
 * Valida un PATCH de Client. Sólo se consideran las claves presentes de
 * `CLIENT_UPDATABLE_FIELDS`; `organizationId`, `id`, autoría y timestamps del
 * body se ignoran. El CUIT pasa por `normalizeCuit` (mismo formato canónico que
 * el alta). Sin ningún campo editable -> 422. `expectedUpdatedAt` (versión del
 * cliente que vio el formulario) es obligatorio, con la misma regla estricta que
 * comprobantes y períodos: ausente o inválido -> 422.
 */
export function buildClientUpdateInput(body: unknown, options: { allowCredentialOnly?: boolean } = {}): InputResult<ClientUpdateData> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return fail("body", "cuerpo inválido");
  }
  const b = body as Record<string, unknown>;
  const data: ClientUpdateFields = {};

  if (b.name !== undefined) {
    if (!nonEmptyString(b.name)) return fail("name", "nombre requerido");
    data.name = b.name.trim();
  }
  if (b.cuit !== undefined) {
    const cuit = normalizeCuit(b.cuit);
    if (!cuit.ok) return fail("cuit", cuit.error);
    data.cuit = cuit.value;
  }
  if (b.condition !== undefined) {
    if (!nonEmptyString(b.condition)) return fail("condition", "condición fiscal requerida");
    const condition = b.condition.trim();
    if (!isClientCondition(condition)) return fail("condition", CLIENT_CONDITION_ERROR);
    data.condition = condition;
  }
  if (b.address !== undefined) {
    if (b.address === null || b.address === "") data.address = null;
    else if (typeof b.address === "string") data.address = b.address.trim() === "" ? null : b.address.trim();
    else return fail("address", "dirección inválida");
  }
  if (b.defaultIibbRate !== undefined) {
    const parsed = parseRate(b.defaultIibbRate);
    if (!parsed.ok) return fail("defaultIibbRate", parsed.error);
    data.defaultIibbRate = parsed.value;
  }
  if (b.phone !== undefined) {
    if (b.phone === null || (typeof b.phone === "string" && b.phone.trim() === "")) data.phone = null;
    else {
      const phone = normalizeContactPhone(b.phone);
      if (!phone.ok) return fail("phone", phone.error);
      data.phone = phone.value;
    }
  }
  if (b.contactEmail !== undefined) {
    if (b.contactEmail === null || (typeof b.contactEmail === "string" && b.contactEmail.trim() === "")) data.contactEmail = null;
    else {
      const email = normalizeContactEmail(b.contactEmail);
      if (!email.ok) return fail("contactEmail", email.error);
      data.contactEmail = email.value;
    }
  }
  if (b.iibb !== undefined) {
    if (b.iibb === null) return fail("iibb", "perfil de Ingresos Brutos inválido");
    const iibb = validateIibbProfile(b.iibb);
    if (!iibb.ok) return fail(iibb.field, iibb.error);
    data.iibb = iibb.value;
  }

  if (Object.keys(data).length === 0 && !options.allowCredentialOnly) return fail("body", "no hay campos para actualizar");
  const expected = parseExpectedUpdatedAt(b.expectedUpdatedAt);
  if (!expected.ok) return fail("expectedUpdatedAt", CLIENT_EXPECTED_UPDATED_AT_ERROR);
  return { ok: true, data: { ...data, expectedUpdatedAt: expected.data } };
}

// ── PeriodVatSettings: inclusión en el Régimen TurIVA ────────────────────────

export interface TurivaSettingData {
  turivaIncluded: boolean;
}

// ── Period: cierre y reapertura (concurrencia optimista) ───────────────────

export const PERIOD_EXPECTED_UPDATED_AT_ERROR =
  "expectedUpdatedAt inválido: debe ser la fecha ISO exacta del período (AAAA-MM-DDTHH:mm:ss.sssZ)";

export interface PeriodTransitionData {
  /** `Period.updatedAt` que vio la pantalla: versión del ESTADO del período. */
  expectedUpdatedAt: Date;
}

/**
 * POST /api/periods/[id]/close y /reopen: `{ "expectedUpdatedAt": "<ISO>" }`,
 * obligatorio, con la misma regla estricta que la edición de comprobantes.
 * Otras claves se ignoran (el destino lo define la ruta, nunca el cuerpo).
 */
export function buildPeriodTransitionInput(body: unknown): InputResult<PeriodTransitionData> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("body", "cuerpo inválido");
  const expected = parseExpectedUpdatedAt((body as Record<string, unknown>).expectedUpdatedAt);
  if (!expected.ok) return fail("expectedUpdatedAt", PERIOD_EXPECTED_UPDATED_AT_ERROR);
  return { ok: true, data: { expectedUpdatedAt: expected.data } };
}

export interface PeriodReopenData extends PeriodTransitionData {
  reason: string;
}

export const REOPEN_REASON_MIN = 5;
export const REOPEN_REASON_MAX = 500;

/**
 * Reapertura: `{ expectedUpdatedAt, reason }`. El motivo es obligatorio (queda
 * en la versión reemplazada; en el AuditLog sólo su longitud): de 5 a 500
 * caracteres, sin caracteres de control. Los espacios se normalizan.
 */
export function buildPeriodReopenInput(body: unknown): InputResult<PeriodReopenData> {
  const base = buildPeriodTransitionInput(body);
  if (!base.ok) return base;
  const raw = (body as Record<string, unknown>).reason;
  if (typeof raw !== "string") return fail("reason", "indicá el motivo de la reapertura");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) return fail("reason", "el motivo tiene caracteres no admitidos");
  const reason = raw.replace(/\s+/g, " ").trim();
  if (reason.length < REOPEN_REASON_MIN) return fail("reason", `el motivo debe tener al menos ${REOPEN_REASON_MIN} caracteres`);
  if (reason.length > REOPEN_REASON_MAX) return fail("reason", `el motivo admite hasta ${REOPEN_REASON_MAX} caracteres`);
  return { ok: true, data: { ...base.data, reason } };
}

/**
 * `{ "turivaIncluded": true | false }`. Sólo se acepta un booleano JSON: los
 * strings ("true"), números, null o la ausencia de la clave son 422. Otras
 * claves se ignoran y no influyen en la operación.
 */
export function buildTurivaSettingInput(body: unknown): InputResult<TurivaSettingData> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("body", "cuerpo inválido");
  const b = body as Record<string, unknown>;
  if (typeof b.turivaIncluded !== "boolean") return fail("turivaIncluded", "turivaIncluded debe ser true o false");
  return { ok: true, data: { turivaIncluded: b.turivaIncluded } };
}
