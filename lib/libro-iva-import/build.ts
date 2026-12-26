import "server-only";
import { Prisma } from "@prisma/client";
import { D, ZERO, sum } from "../decimal";
import {
    computeLineVat,
    computeVoucherTotal,
    iibbSalesBase,
    directComputableOf,
    purchaseHasNoVatBreakdown,
    voucherSign,
    voucherDisplayLabel,
    TURIVA_NOT_INCLUDED_MESSAGE,
    type InvoiceModelData,
    type LidSection,
    type PeriodVatSettingsLike,
    type VatLineData,
    type VoucherAmounts,
} from "../invoice-model";
import { checkVoucherDate, type InvoiceWarning } from "../invoice-rules";
import { DOCUMENT_TYPES, VAT_RATES, VOUCHER_TYPES, VOUCHER_LIQUIDACIONES_A, CURRENCY_PESOS } from "../arca/catalogs";
import { DOC_TYPE_CUIL, normalizeImportedDocNumber } from "../arca/document-rules";
import { LEGEND_UNIDENTIFIED, UNIDENTIFIED_DOC_TYPE, unidentifiedExportProblem } from "../arca/unidentified-buyer";
import { VOUCHER_INT_MAX } from "../api-input";
import type { LidCategory, ParsedFile, ParsedRecord } from "./format";
import { usableRate } from "./mis-comprobantes-csv";

/**
 * Vista previa de una importación del Libro IVA Digital: vincula comprobantes y
 * alícuotas, arma el modelo contable de cada fila con las reglas de las
 * Especificaciones (revisión 30/07/2025) y concilia totales. Función pura: la
 * base sólo aporta el período, su configuración de IVA y las claves de
 * comprobantes ya cargados (duplicidad).
 *
 * Estados por fila (sólo OK se importa):
 *  - ERROR:     el registro contradice el diseño oficial o una regla vigente;
 *  - REVIEW:    falta un dato o es ambiguo; no se importa hasta revisarlo;
 *  - DUPLICATE: ya cargado para el cliente (misma clave que la carga manual);
 *  - OK.
 */

export type RowStatus = "OK" | "DUPLICATE" | "REVIEW" | "ERROR";
const RANK: Record<RowStatus, number> = { OK: 0, DUPLICATE: 1, REVIEW: 2, ERROR: 3 };

export interface ImportRow {
    destination?: import("./months").Month;
    line: number;
    aliquotLines: number[];
    status: RowStatus;
    /** Motivos de ERROR/REVIEW/DUPLICATE, en lenguaje de operador. */
    messages: string[];
    warnings: InvoiceWarning[];
    /** Notas informativas del lector (no cambian el estado de la fila). */
    notes: string[];
    /** Observación que se guarda en el comprobante importado (nota del papel de trabajo). */
    observation: string | null;
    voucherCode: number | null;
    pointOfSale: number | null;
    number: number | null;
    date: string | null;
    docType: number | null;
    docNumber: string | null;
    name: string | null;
    section: LidSection | null;
    /** Clave de duplicidad (sin datos personales en el texto expuesto: sólo para comparar). */
    key: string | null;
    /** AAAA-MM-DD en que se eliminó de la app un importado con esta clave (null si no). */
    deletedOn: string | null;
    /** Modelo listo para escribir; sólo filas sin ERROR. */
    model: InvoiceModelData | null;
    /** Total informado en el archivo (campo "Importe total de la operación"). */
    informedTotal: Prisma.Decimal | null;
    /**
     * Registros leídos del archivo (comprobante y sus alícuotas), para guardar la
     * fila como pendiente de importación (lib/libro-iva-import/pending). Ausente
     * en las líneas ilegibles. Nunca se expone en la vista previa serializada.
     */
    raw?: { voucher: ParsedRecord; aliquots: ParsedRecord[] };
}

export interface SectionTotals {
    count: number;
    taxedNet: Prisma.Decimal;
    vat: Prisma.Decimal;
    netWithoutVatBreakdown: Prisma.Decimal;
    nonTaxed: Prisma.Decimal;
    exempt: Prisma.Decimal;
    vatPerception: Prisma.Decimal;
    nationalPerception: Prisma.Decimal;
    iibbPerception: Prisma.Decimal;
    municipalPerception: Prisma.Decimal;
    internalTaxes: Prisma.Decimal;
    otherTaxes: Prisma.Decimal;
    total: Prisma.Decimal;
    turivaRefund: Prisma.Decimal;
    computableCredit: Prisma.Decimal;
}

export interface ImportPreview {
    category: LidCategory;
    turivaFile: boolean;
    rows: ImportRow[];
    /** Problemas que impiden confirmar (pareja de archivos inconsistente). */
    fileErrors: string[];
    reconciliation: {
        files: { voucherRecords: number; voucherIssues: number; aliquotRecords: number; aliquotIssues: number; orphanAliquots: number };
        /** Sumas tal como figuran en los archivos (sin signo contable). */
        informed: { voucherTotal: Prisma.Decimal; aliquotNet: Prisma.Decimal; aliquotVat: Prisma.Decimal };
        statusCounts: Record<RowStatus, number>;
        /** Filas OK, con signo contable (notas de crédito restan). */
        importable: { GENERAL: SectionTotals; TURIVA: SectionTotals; CONSOLIDATED: SectionTotals };
        /** Filas OK por alícuota, con signo. */
        byRate: Record<string, { net: Prisma.Decimal; vat: Prisma.Decimal }>;
        /**
         * Por tipo de comprobante: total del archivo SIN signo (todas las filas
         * leídas) y total que se importa CON signo (filas OK). Explica la
         * diferencia entre ambos totales.
         */
        byVoucherType: VoucherTypeTotals[];
        /**
         * Puente entre el total sin signo y el total con signo de lo que se
         * importa: signedTotal = unsignedTotal − 2 × creditNotesTotal, porque
         * una nota de crédito suma en el total del archivo y resta en el contable.
         */
        signBridge: { unsignedTotal: Prisma.Decimal; creditNotesTotal: Prisma.Decimal; creditNotesCount: number; signedTotal: Prisma.Decimal };
        /**
         * Lo que NO se importa, con signo contable: filas para revisar y ya
         * cargadas (con su modelo calculado) y filas con error (sólo cantidad y
         * total del archivo, porque no tienen modelo confiable).
         */
        notImported: {
            REVIEW: SectionTotals;
            DUPLICATE: SectionTotals;
            ERROR: { count: number; informedTotal: Prisma.Decimal };
            /** Filas para revisar sin modelo calculable (p. ej. código no admitido). */
            reviewWithoutModel: number;
        };
    };
}

export interface VoucherTypeTotals {
    voucherCode: number;
    label: string;
    /** +1 suma (facturas y notas de débito) · −1 resta (notas de crédito). */
    sign: 1 | -1;
    rows: number;
    importableRows: number;
    /** Total informado en el archivo, sin signo, de todas las filas leídas de este tipo. */
    informedTotal: Prisma.Decimal;
    /** Total con signo de las filas que se importan. */
    signedTotal: Prisma.Decimal;
}

export interface PreviewContext {
    monthFor?: ReturnType<typeof import("./months").calendar>;
    confirmedOriginalDate?: string;
    category: LidCategory;
    period: { month: number; year: number };
    settings: PeriodVatSettingsLike;
    /** Claves de comprobantes ya cargados para el cliente (todas sus categorías/períodos). */
    existingKeys: ReadonlySet<string>;
    /** Claves ya cargadas que se modificaron en la app después de importarlas (sólo para el mensaje). */
    editedKeys?: ReadonlySet<string>;
    /** Importados eliminados de la app: fecha de eliminación por clave (lib/invoice-import-deletion). */
    deletedLookup?: (key: string) => { deletedOn: string } | undefined;
    /** Confirmación expresa de volver a importar los eliminados (si no, quedan para revisar). */
    reimportDeleted?: boolean;
    /** Ventas: rango de venta global diaria ya cargado que contiene ese comprobante (lib/invoice-range). */
    rangeOf?: (voucherCode: number, pointOfSale: number, number: number) => { from: number; to: number } | undefined;
    /**
     * Origen de los registros: el par TXT del Libro IVA Digital (por defecto) o
     * la descarga de comprobantes del período de Portal IVA (portal-csv.ts), que
     * trae las notas de crédito en negativo y no informa código de operación ni
     * reintegro TurIVA.
     */
    source?: ImportSource;
    /**
     * Sugerencia «CONSUMIDOR FINAL» (confirmación expresa del usuario): en una
     * descarga, una VENTA con documento 99 y denominación vacía toma la leyenda
     * «CONSUMIDOR FINAL» (Libro IVA Digital, Especificaciones, Ventas, campos 6
     * a 8; ver lib/arca/unidentified-buyer). Sólo completa la denominación: no
     * agrupa comprobantes ni toca importes, alícuotas o códigos, y la fila pasa
     * igual por los controles del documento 99 (clase B o C, número 0, umbral).
     * Sin la confirmación, esas filas quedan para revisar.
     */
    consumerFinalLegend?: boolean;
    /** Correcciones que la persona eligió para las filas pendientes (ver ImportCorrections). */
    corrections?: ImportCorrections;
    /**
     * CUIT del informante (el cliente), sólo dígitos. Un 063 cuyo campo 23
     * "CUIT Emisor / Corredor" es esta CUIT no tiene intermediario
     * (Especificaciones, Libro Compras, campo 23).
     */
    informantCuit?: string;
}

export type ImportSource = "LID_TXT" | "PORTAL_CSV" | "MIS_COMPROBANTES";

/** Descargas de ARCA sin código de operación ni reintegro TurIVA (no son el TXT del Libro IVA Digital). */
function downloadLabel(source: ImportSource | undefined): string | null {
    return source === "PORTAL_CSV" ? "la descarga de Portal IVA" : source === "MIS_COMPROBANTES" ? "la consulta de Mis Comprobantes" : null;
}

export interface PreviewExtras {
    /** Errores de archivo detectados por el lector (encabezado, ZIP). */
    fileErrors?: string[];
    /** Notas informativas por línea del archivo (no cambian el estado). */
    rowNotes?: ReadonlyMap<number, string[]>;
}

/** Códigos de operación (Libro IVA Digital, Tablas del Sistema). */
export const OPERATION_CODES: ReadonlySet<string> = new Set(["A", "C", "D", "E", "N", "T", "X", "Z"]);

/** Importes de cabecera que la persona puede corregir en una fila pendiente. */
export const CORRECTABLE_AMOUNTS = [
    "nonTaxed", "exempt", "vatPerception", "nationalPerception", "iibbPerception", "municipalPerception", "internalTaxes", "otherTaxes",
] as const;
export type CorrectableAmount = (typeof CORRECTABLE_AMOUNTS)[number];
/** Diferencia de redondeo entre el total informado y la suma de sus componentes que se puede aceptar. */
export const ROUNDING_TOLERANCE = D("0.02");

/**
 * Topes de la diferencia de total por origen (decisión del estudio, 18/12/2026):
 *  - Mis Comprobantes no detalla todos los tributos (p. ej. percepciones): por
 *    encima de MIS_COMPROBANTES_TOTAL_CAP la fila queda para revisar;
 *  - Portal IVA: sólo una diferencia evidente (más de PORTAL_GROSS_AMOUNT y más
 *    de PORTAL_GROSS_RATIO del total) queda para revisar;
 *  - TXT del Libro IVA Digital y de TurIVA: siempre se importa con observación.
 */
export const MIS_COMPROBANTES_TOTAL_CAP = D("1.00");
export const PORTAL_GROSS_AMOUNT = D("100.00");
export const PORTAL_GROSS_RATIO = D("0.01");

/** rate: tipo de cambio ya aplicado (1 en pesos); un centavo de la moneda original son varios pesos. */
export function totalDifferenceNeedsReview(source: ImportSource | undefined, informed: Prisma.Decimal, computed: Prisma.Decimal, rate = D(1)) {
    const diff = informed.minus(computed).abs();
    if (source === "MIS_COMPROBANTES") return diff.greaterThan(Prisma.Decimal.max(MIS_COMPROBANTES_TOTAL_CAP, ROUNDING_TOLERANCE.times(rate)));
    if (source === "PORTAL_CSV") return diff.greaterThan(PORTAL_GROSS_AMOUNT) && diff.greaterThan(informed.abs().times(PORTAL_GROSS_RATIO));
    return false;
}

/** Observación que se guarda cuando el total informado no es la suma de los componentes. */
export const totalDifferenceObservation = (informed: Prisma.Decimal, computed: Prisma.Decimal) =>
    `Importado con diferencia: el total informado por ARCA es ${informed.toFixed(2)} y la suma de sus componentes ${computed.toFixed(2)} (diferencia ${informed.minus(computed).toFixed(2)}); se guardó la suma de componentes.`;

/**
 * Correcciones de filas pendientes, siempre elegidas por la persona (ninguna
 * se aplica por inferencia):
 *  - acceptRounding: si el total informado difiere de la suma de sus
 *    componentes en hasta ROUNDING_TOLERANCE, se guarda el total calculado y
 *    la fila conserva el informado y la diferencia en sus notas;
 *  - acceptReportedVat: si el IVA informado de una línea difiere del calculado
 *    (neto × alícuota) en hasta REPORTED_VAT_TOLERANCE, se registra el
 *    informado (el del comprobante) y la fila lo deja en sus notas;
 *  - exemptSaleOperationCode: código de operación para las ventas B cuyo total
 *    se explica sólo con exento o no gravado según el archivo;
 *  - zeroRateOperationCode: código de operación para el neto gravado al 0 %;
 *  - lineAmounts: importes de cabecera corregidos por línea del archivo
 *    (p. ej. el concepto que la descarga no detalla en un tique).
 */
export interface ImportCorrections {
    acceptRounding?: boolean;
    acceptReportedVat?: boolean;
    exemptSaleOperationCode?: string;
    zeroRateOperationCode?: string;
    lineAmounts?: Record<string, Partial<Record<CorrectableAmount, string>>>;
}
const VAT_TOLERANCE = D("0.01");
/** Diferencia máxima por línea para registrar el IVA informado (corrección acceptReportedVat; decisión del estudio, 28/11/2026). */
export const REPORTED_VAT_TOLERANCE = D("1.00");

/** Clave de duplicidad: misma composición que duplicateVoucherWhere (lib/invoice-rules). */
export function voucherKey(k: {
    category: LidCategory;
    voucherCode: number;
    pointOfSale: number;
    number: number;
    counterpartyDocType: number | null;
    counterpartyDocNumber: string | null;
}): string {
    const base = `${k.category}|${k.voucherCode}|${k.pointOfSale}|${k.number}`;
    return k.category === "PURCHASES" ? `${base}|${k.counterpartyDocType}|${k.counterpartyDocNumber}` : base;
}

function str(v: unknown): string {
    return typeof v === "string" ? v : "";
}
function dec(v: unknown): Prisma.Decimal {
    return v instanceof Prisma.Decimal ? v : ZERO;
}
/** Número sin ceros a la izquierda ("0" si es todo ceros). */
function stripZeros(raw: string): string {
    const t = raw.trim().replace(/^0+(?=.)/, "");
    return t === "" ? "0" : t;
}
function safeInt(raw: string): number | null {
    if (!/^\d+$/.test(raw)) return null;
    const n = BigInt(raw);
    return n >= BigInt(1) && n <= BigInt(VOUCHER_INT_MAX) ? Number(n) : null;
}

function emptyTotals(): SectionTotals {
    return {
        count: 0, taxedNet: ZERO, vat: ZERO, netWithoutVatBreakdown: ZERO, nonTaxed: ZERO, exempt: ZERO, vatPerception: ZERO,
        nationalPerception: ZERO, iibbPerception: ZERO, municipalPerception: ZERO, internalTaxes: ZERO, otherTaxes: ZERO,
        total: ZERO, turivaRefund: ZERO, computableCredit: ZERO,
    };
}

function addModel(t: SectionTotals, m: InvoiceModelData): SectionTotals {
    const s = voucherSign(m.voucherCode);
    const signed = (x: Prisma.Decimal) => x.times(s);
    return {
        count: t.count + 1,
        taxedNet: t.taxedNet.plus(signed(m.taxedNetAmount)),
        vat: t.vat.plus(signed(m.totalVatAmount)),
        netWithoutVatBreakdown: t.netWithoutVatBreakdown.plus(signed(m.netWithoutVatBreakdownAmount)),
        nonTaxed: t.nonTaxed.plus(signed(m.nonTaxedAmount)),
        exempt: t.exempt.plus(signed(m.exemptAmount)),
        vatPerception: t.vatPerception.plus(signed(m.vatPerceptionAmount)),
        nationalPerception: t.nationalPerception.plus(signed(m.nationalPerceptionAmount)),
        iibbPerception: t.iibbPerception.plus(signed(m.iibbPerceptionAmount)),
        municipalPerception: t.municipalPerception.plus(signed(m.municipalPerceptionAmount)),
        internalTaxes: t.internalTaxes.plus(signed(m.internalTaxesAmount)),
        otherTaxes: t.otherTaxes.plus(signed(m.otherTaxesAmount)),
        total: t.total.plus(signed(m.voucherTotalAmount)),
        turivaRefund: t.turivaRefund.plus(signed(m.turivaRefundAmount)),
        computableCredit: t.computableCredit.plus(signed(m.directComputableVatCreditAmount)),
    };
}

function aliquotKey(category: LidCategory, r: ParsedRecord): string {
    const v = r.values;
    const base = `${Number(str(v.voucherCode))}|${Number(str(v.pointOfSale))}|${stripZeros(str(v.number))}`;
    return category === "PURCHASES" ? `${base}|${Number(str(v.docType))}|${stripZeros(str(v.docNumber))}` : base;
}

interface RowDraft {
    row: ImportRow;
    raise(status: RowStatus, message: string): void;
}
function draft(line: number): RowDraft {
    const row: ImportRow = {
        line, aliquotLines: [], status: "OK", messages: [], warnings: [], notes: [], observation: null, voucherCode: null, pointOfSale: null, number: null,
        date: null, docType: null, docNumber: null, name: null, section: null, key: null, deletedOn: null, model: null, informedTotal: null,
    };
    return {
        row,
        raise(status, message) {
            row.messages.push(message);
            if (RANK[status] > RANK[row.status]) row.status = status;
        },
    };
}

/** Motivo de revisión que la sugerencia «CONSUMIDOR FINAL» resuelve (se usa para contarlo). */
/** Comprobante clase T leído fuera del archivo de TurIVA. */
export const TURIVA_ELSEWHERE = (where: string) =>
    `Factura clase T (TurIVA): ${where} no informa el reintegro ni los datos del turista. Importala con el TXT de la pestaña TurIVA del Libro IVA Digital (o la descarga TurIVA de Portal IVA) y descartá esta fila.`;
export const CONSUMER_FINAL_PENDING = (label: string) => `${label} no informa la denominación de la contraparte (documento 99): se puede aplicar la leyenda «${LEGEND_UNIDENTIFIED}»`;

const CORRECTABLE_LABELS: Record<CorrectableAmount, string> = {
    nonTaxed: "no gravado", exempt: "exento", vatPerception: "percepción de IVA", nationalPerception: "percepciones nacionales",
    iibbPerception: "percepción de Ingresos Brutos", municipalPerception: "percepciones municipales", internalTaxes: "impuestos internos",
    otherTaxes: "otros tributos",
};

/** Modelo de una fila con sus alícuotas ya vinculadas. */
function buildRow(ctx: PreviewContext, turivaFile: boolean, rec: ParsedRecord, aliquots: ParsedRecord[], d: RowDraft): void {
    const corrected = ctx.corrections?.lineAmounts?.[String(rec.line)];
    const v: typeof rec.values = corrected
        ? { ...rec.values, ...Object.fromEntries(Object.entries(corrected).map(([field, amount]) => [field, D(amount!)])) }
        : rec.values;
    if (corrected) {
        d.row.notes.push(`importes corregidos en la app: ${Object.keys(corrected).map((field) => CORRECTABLE_LABELS[field as CorrectableAmount]).join(", ")}`);
    }
    const { category } = ctx;
    const row = d.row;
    row.aliquotLines = aliquots.map((a) => a.line);

    // Identificación.
    const voucherCode = Number(str(v.voucherCode));
    row.voucherCode = voucherCode;
    const vt = VOUCHER_TYPES.find((t) => t.code === voucherCode);
    const pointOfSale = Number(str(v.pointOfSale));
    row.pointOfSale = pointOfSale;
    const number = safeInt(str(v.number));
    row.number = number;
    const dateRaw = str(v.date);
    const dateIso = `${dateRaw.slice(0, 4)}-${dateRaw.slice(4, 6)}-${dateRaw.slice(6, 8)}`;
    row.date = dateIso;
    row.name = str(v.name).trim();
    row.informedTotal = dec(v.total);

    if (!vt) d.raise("REVIEW", `tipo de comprobante ${String(voucherCode).padStart(3, "0")} no admitido todavía por la importación`);
    if (!(pointOfSale >= 1 && pointOfSale <= 99999)) d.raise("ERROR", "punto de venta inválido (debe ser mayor que 0)");
    if (number === null) d.raise("ERROR", `número de comprobante inválido (entre 1 y ${VOUCHER_INT_MAX})`);
    if (category === "SALES") {
        const numberTo = BigInt(str(v.numberTo) || "0");
        if (number !== null && numberTo !== BigInt(number)) {
            if (numberTo < BigInt(number)) d.raise("ERROR", "el número 'hasta' es menor que el número de comprobante");
            else d.raise("REVIEW", "rango de comprobantes agrupado (número 'hasta' distinto): no se importa en esta etapa");
        }
    }
    // Documento de la contraparte (formato técnico; la condición fiscal no viene en el libro).
    const missingBuyer = ctx.source === "PORTAL_CSV" && category === "SALES" && voucherCode === 6
        && str(v.docType) === "" && str(v.docNumber).trim() === "";
    const docType = missingBuyer && ctx.consumerFinalLegend ? UNIDENTIFIED_DOC_TYPE : Number(str(v.docType));
    row.docType = docType;
    if (missingBuyer && !ctx.consumerFinalLegend) {
        row.docType = null;
        d.raise("REVIEW", "Portal IVA no informa tipo ni número del comprador. Si corresponde a una venta sin identificar, se puede aplicar la leyenda «CONSUMIDOR FINAL» y el documento 99.");
    } else if (!DOCUMENT_TYPES.some((t) => t.code === docType)) {
        d.raise("REVIEW", `tipo de documento ${docType} fuera del catálogo admitido`);
    } else {
        const doc = normalizeImportedDocNumber(docType, stripZeros(str(v.docNumber)));
        if (!doc.ok) d.raise("ERROR", `documento de la contraparte: ${doc.error}`);
        else row.docNumber = doc.value;
        if (missingBuyer) row.notes.push("Documento 99 aplicado por confirmación. Portal IVA no informó el documento del comprador.");
    }

    // Clase T fuera del archivo de TurIVA: el archivo general no trae el reintegro
    // ni los datos del turista, así que el resto de los controles sólo agrega ruido.
    if (vt?.letter === "T" && !turivaFile) {
        const where = downloadLabel(ctx.source) ?? "El archivo general del Libro IVA Digital";
        d.raise(downloadLabel(ctx.source) ? "REVIEW" : "ERROR", `${TURIVA_ELSEWHERE(where)}`);
        return;
    }

    if (row.name === "" && !(missingBuyer && !ctx.consumerFinalLegend)) {
        // La descarga de Portal IVA deja vacía la denominación de algunos consumidores
        // identificados (p. ej. con DNI): falta un dato, no es un registro inválido.
        const label = downloadLabel(ctx.source);
        const unidentifiedSale = label !== null && category === "SALES" && docType === UNIDENTIFIED_DOC_TYPE;
        if (ctx.source === "PORTAL_CSV" && category === "SALES" && voucherCode === 6 && docType === DOC_TYPE_CUIL && row.docNumber !== null) {
            // Preservar el dato fiscal vacío. El CUIL ya fue validado, no corresponde aplicar la leyenda de 99.
            row.notes.push("Factura B con CUIL validado. Portal IVA no informó la denominación del comprador.");
        } else if (unidentifiedSale && ctx.consumerFinalLegend) {
            row.name = LEGEND_UNIDENTIFIED;
            row.notes.push(`denominación «${LEGEND_UNIDENTIFIED}» aplicada por confirmación: ${label} informa documento 99 sin denominación`);
        } else if (unidentifiedSale) d.raise("REVIEW", CONSUMER_FINAL_PENDING(label));
        else if (label) d.raise("REVIEW", `${label} no informa la denominación de la contraparte: completarla antes de importar`);
        else d.raise("ERROR", "apellido y nombre o denominación vacío");
    }

    // Fecha frente al período (misma regla que la carga manual).
    const date = new Date(`${dateIso}T00:00:00.000Z`);
    const dest=ctx.monthFor?.(dateIso);
    if(dest){
        row.destination=dest;
        if(dest.status==="closed")d.raise("REVIEW","Mes de emisión cerrado. No se incorpora.");
        if(dest.status==="review")d.raise("REVIEW","Mes de emisión anterior inexistente. Confirmá el destino en pendientes.");
        if(dest.status==="create"||dest.status==="use"&&(dest.month!==ctx.period.month||dest.year!==ctx.period.year))
            row.notes.push((dest.status==="create"?"Se abrirá el período ":"Se imputará al período ")+dateIso.slice(0,7));
        ctx={...ctx,period:dest,settings:dest.settings};
    }
    const dateCheck = ctx.confirmedOriginalDate===dateIso ? {ok:true as const,warnings:[]} : checkVoucherDate(category, date, ctx.period);
    if (!dateCheck.ok) d.raise("ERROR", dateCheck.error);
    else row.warnings = dateCheck.warnings;

    // Pestaña: TurIVA sólo 195–197 y sólo en el archivo de TurIVA.
    const section: LidSection = turivaFile ? "TURIVA" : "GENERAL";
    row.section = section;
    // portal: importes CON signo (notas de crédito en negativo). download: descargas sin código de operación ni TurIVA.
    const portal = ctx.source === "PORTAL_CSV";
    const download = downloadLabel(ctx.source);
    // La descarga de la pestaña TurIVA de Portal IVA sí informa el reintegro: se valida como el archivo TurIVA.
    if (vt && download && !(portal && turivaFile)) {
        if (vt.letter === "T") d.raise("REVIEW", `${download} no informa el reintegro TurIVA: importar este comprobante con el TXT de TurIVA`);
    } else if (vt) {
        if (vt.letter === "T" && !turivaFile) d.raise("ERROR", "los comprobantes clase T (195–197) van en el archivo de TurIVA");
        // Especificaciones: la pestaña TURIVA de Compras admite también el 063; la app no lo modela ahí.
        if (vt.code === VOUCHER_LIQUIDACIONES_A && turivaFile) d.raise("REVIEW", "063 (Liquidaciones A) en la pestaña TURIVA: no se admite en esta etapa");
        else if (vt.letter !== "T" && turivaFile) d.raise("ERROR", "el archivo de TurIVA sólo admite comprobantes clase T (195–197)");
    }
    if (section === "TURIVA" && ctx.settings.turivaIncluded !== true) d.raise("ERROR", TURIVA_NOT_INCLUDED_MESSAGE);

    // Moneda: los importes del modelo están en pesos.
    const currency = str(v.currency).trim();
    const rate = dec(v.exchangeRate);
    if (currency !== CURRENCY_PESOS && portal && currency !== "" && rate.greaterThan(0)) {
        // La descarga de Portal IVA expresa todos los importes en pesos (lo dice su nombre de archivo):
        // la moneda original y el tipo de cambio sólo se informan (decisión del estudio, 27/11/2026).
        d.row.notes.push(`moneda original ${currency} con tipo de cambio ${rate.toFixed(6).replace(/\.?0+$/, "")}: la descarga de Portal IVA ya expresa los importes en pesos`);
    } else if (currency !== CURRENCY_PESOS && currency !== "?" && ctx.source === "MIS_COMPROBANTES") {
        // Mis Comprobantes informa la moneda original: el lector ya multiplicó por el tipo de cambio, si sirve.
        if (usableRate(rate)) d.row.notes.push(`moneda original ${currency} con tipo de cambio ${rate.toFixed(6).replace(/\.?0+$/, "")}: los importes de Mis Comprobantes se pasaron a pesos`);
        else d.raise("REVIEW", `moneda ${currency}: no trae un tipo de cambio para pasar los importes a pesos; cargá el comprobante a mano o importalo desde Portal IVA`);
    } else if (currency !== CURRENCY_PESOS) d.raise("REVIEW", `moneda ${currency || "vacía"}: confirmar que los importes estén en pesos`);
    else if (!rate.equals(1)) d.raise("REVIEW", "moneda PES con tipo de cambio distinto de 1");

    // Redondeo: se mide en la moneda original, porque los importes en pesos salen de multiplicar centavos por el tipo de cambio.
    const originRate = currency !== CURRENCY_PESOS && download && rate.greaterThan(1) ? rate : D(1);
    const vatTolerance = VAT_TOLERANCE.times(originRate);

    // Código de operación.
    const opRaw = str(v.operationCode);
    let operationCode = opRaw === " " || opRaw === "0" ? null : opRaw;
    if (operationCode !== null && !OPERATION_CODES.has(operationCode)) d.raise("ERROR", `código de operación '${operationCode}' fuera de la tabla oficial`);

    // Compras: despacho e intermediarios no se modelan en esta etapa.
    if (category === "PURCHASES") {
        const dispatch = str(v.customsDispatch).trim();
        if (dispatch !== "" && !/^0+$/.test(dispatch)) d.raise("REVIEW", "despacho de importación informado: las importaciones se cargan en otra etapa");
        const broker = str(v.brokerCuit).replace(/^0+/, "");
        const commission = dec(v.commissionVat);
        if (voucherCode === VOUCHER_LIQUIDACIONES_A) {
            // Campo 23: para el 063 se informa el emisor/corredor; sin tercero, la CUIT del informante.
            const own = (ctx.informantCuit ?? "").replace(/^0+/, "");
            if ((broker !== "" && broker !== own) || !commission.isZero()) {
                d.raise("REVIEW", "063 (Liquidaciones A) con intermediario o IVA comisión: el corredor y la comisión no se modelan en esta etapa");
            } else if (broker === "") {
                row.notes.push("063 (Liquidaciones A) sin intermediario: el Libro IVA Digital informará la CUIT del informante como emisor/corredor y el IVA comisión en cero");
            }
        } else if (broker !== "" || !commission.isZero()) {
            d.raise("REVIEW", "emisor/corredor o IVA comisión informados: no se modelan en esta etapa");
        }
    } else if (voucherCode === VOUCHER_LIQUIDACIONES_A) {
        d.raise("REVIEW", "063 (Liquidaciones A) sólo se admite en compras en esta etapa");
    }

    // Importes de cabecera.
    const header = {
        nonTaxed: dec(v.nonTaxed), exempt: dec(v.exempt), vatPerception: dec(v.vatPerception), nationalPerception: dec(v.nationalPerception),
        iibbPerception: dec(v.iibbPerception), municipalPerception: dec(v.municipalPerception), internalTaxes: dec(v.internalTaxes),
        otherTaxes: dec(v.otherTaxes), total: dec(v.total), turivaRefund: dec(v.turivaRefund), computableCredit: dec(v.computableCredit),
    };
    if (portal) {
        // La descarga trae las notas de crédito en negativo: el signo de cada
        // importe debe coincidir con el del código (nunca se invierte dos veces).
        const expectNegative = vt ? voucherSign(vt.code) === -1 : false;
        const signed = [...Object.values(header), ...aliquots.flatMap((a) => [dec(a.values.net), dec(a.values.vat)])].filter((x) => !x.isZero());
        if (signed.some((x) => x.isNegative() !== expectNegative)) {
            d.raise("REVIEW", expectNegative
                ? "nota de crédito con importes positivos en la descarga (se esperan negativos): revisar el signo"
                : "importe negativo en un comprobante que no es nota de crédito: revisar el signo");
        }
    } else if (Object.values(header).some((x) => x.isNegative())) d.raise("REVIEW", "importe negativo informado en el comprobante: revisar el signo");

    // Alícuotas.
    const declaredCount = Number(str(v.aliquotCount));
    if (declaredCount !== aliquots.length) {
        d.raise("ERROR", `cantidad de alícuotas declarada ${declaredCount} y encontradas ${aliquots.length} en el archivo de alícuotas`);
    }
    const noBreakdown = vt ? purchaseHasNoVatBreakdown(category, vt.code) : false;
    if (noBreakdown && aliquots.length > 0) d.raise("REVIEW", "comprobante B o C de compras con alícuotas: no discrimina IVA");
    if (vt && aliquots.length === 0 && !noBreakdown) {
        if (category === "SALES" && vt.letter === "C") {
            // Venta C sin IVA: el neto va sin discriminación.
        } else if (category === "SALES" && vt.letter === "B") {
            // Sin detalle de alícuotas hay dos casos que el archivo sí distingue:
            // el total se explica con exento / no gravado / otros tributos (no hay
            // IVA que determinar, pero falta el código de operación) o no se
            // explica (falta información). Ninguno se completa por inferencia.
            const withoutVat = sum([header.nonTaxed, header.exempt, header.vatPerception, header.nationalPerception, header.iibbPerception,
                header.municipalPerception, header.internalTaxes, header.otherTaxes].map((x) => x.abs()));
            const backed = download !== null && (!header.exempt.isZero() || !header.nonTaxed.isZero()) && withoutVat.equals(header.total.abs());
            const chosen = ctx.corrections?.exemptSaleOperationCode;
            if (backed && operationCode === null && chosen) {
                operationCode = chosen;
                d.row.notes.push(`código de operación ${chosen} asignado en la app a una venta exenta o no gravada`);
            } else {
                d.raise("REVIEW", backed
                    ? `venta B exenta o no gravada según ${download} (sin IVA): falta el código de operación, que la consulta no informa`
                    : "venta B sin detalle de alícuotas: no se puede determinar el débito fiscal");
            }
        } else if (download && (!header.exempt.isZero() || !header.nonTaxed.isZero())) {
            // Comprobante sólo exento / no gravado: la descarga no trae línea de alícuota 0 % ni código de operación.
            d.row.notes.push(`operación exenta o no gravada: ${download} no informa el código de operación`);
        } else if (category === "PURCHASES" && download && Object.values(header).every((x) => x.isZero())) {
            // P. ej., facturas A de bonificación total: ARCA las tiene en el Libro sin alícuotas.
            d.row.notes.push("comprobante por $0,00: se registra sin IVA, como figura en ARCA");
        } else {
            d.raise("ERROR", "el comprobante discrimina IVA y no tiene alícuotas");
        }
    }

    // Prorrateo global (sin asignación directa): todo el IVA de compras va al prorrateo y el
    // computable sale en la liquidación (IVA × coeficiente del período). Criterio del estudio, 27/11/2026.
    const globalOnly = category === "PURCHASES" && ctx.settings.creditProrationMode === "GLOBAL";
    const allocation = category === "PURCHASES" ? (globalOnly ? "GLOBAL_PRORATION" : "DIRECT_COMPUTABLE") : "NOT_APPLICABLE";
    const rateCodes = aliquots.map((a) => Number(str(a.values.rateCode)));
    if (new Set(rateCodes).size !== rateCodes.length) d.raise("REVIEW", "la misma alícuota aparece más de una vez en el comprobante: unificar antes de importar");
    const lines: VatLineData[] = [];
    for (const a of aliquots) {
        const code = Number(str(a.values.rateCode));
        const net = dec(a.values.net);
        const vat = dec(a.values.vat);
        if (!VAT_RATES.some((r) => r.code === code)) {
            d.raise("ERROR", `alícuota ${String(code).padStart(4, "0")} fuera de la tabla oficial (línea ${a.line} de alícuotas)`);
            continue;
        }
        if (!portal && (net.isNegative() || vat.isNegative())) d.raise("REVIEW", `importe negativo en la alícuota (línea ${a.line})`);
        if (vat.abs().greaterThan(net.abs()) && operationCode !== "C") d.raise("ERROR", `el impuesto liquidado supera al neto gravado (línea ${a.line} de alícuotas)`);
        const computed = computeLineVat(net.abs(), code);
        const vatDiff = computed.minus(vat.abs()).abs();
        if (vatDiff.greaterThan(vatTolerance) && ctx.corrections?.acceptReportedVat && !vatDiff.greaterThan(REPORTED_VAT_TOLERANCE)) {
            d.row.notes.push(`IVA informado ${vat.abs().toFixed(2)} registrado; el calculado es ${computed.toFixed(2)} (diferencia ${vatDiff.toFixed(2)}, línea ${a.line} de alícuotas)`);
        } else if (vatDiff.greaterThan(vatTolerance)) {
            d.raise("REVIEW", `IVA informado ${vat.abs().toFixed(2)} y calculado ${computed.toFixed(2)} difieren en más de ${vatTolerance.toFixed(2).replace(".", ",")} (línea ${a.line} de alícuotas)`);
        }
        if (code === 3 && operationCode === null && ctx.corrections?.zeroRateOperationCode) {
            operationCode = ctx.corrections.zeroRateOperationCode;
            d.row.notes.push(`código de operación ${operationCode} asignado en la app al neto gravado al 0 %`);
        } else if (code === 3 && operationCode === null) {
            d.raise("REVIEW", download ? `neto gravado al 0 %: ${download} no informa el código de operación` : `alícuota 0% sin código de operación (línea ${a.line} de alícuotas)`);
        }
        lines.push({
            vatRateCode: code,
            netAmount: net.abs(),
            vatAmount: vat.abs(),
            creditAllocation: allocation,
            computableVatAmount: category === "PURCHASES" && !globalOnly ? vat.abs() : null,
            computableOverridden: false,
        });
    }

    const taxedNet = sum(lines.map((l) => l.netAmount));
    const totalVat = sum(lines.map((l) => l.vatAmount));
    const others = sum([header.nonTaxed, header.exempt, header.vatPerception, header.nationalPerception, header.iibbPerception,
        header.municipalPerception, header.internalTaxes, header.otherTaxes].map((x) => x.abs()));
    let netWithoutBreakdown = ZERO;
    if (aliquots.length === 0 && (noBreakdown || (category === "SALES" && vt?.letter === "C"))) {
        netWithoutBreakdown = header.total.abs().minus(others);
        if (netWithoutBreakdown.isNegative()) d.raise("ERROR", "el total es menor que la suma de los conceptos informados");
    }

    // Crédito fiscal computable (compras), según la modalidad de prorrateo del período.
    let reportedCredit: Prisma.Decimal | null = null;
    if (category === "PURCHASES") {
        reportedCredit = header.computableCredit.abs();
        const mode = ctx.settings.creditProrationMode;
        if (mode === "GLOBAL") {
            if (lines.length > 0) {
                d.row.notes.push(`IVA sujeto a prorrateo global (coeficiente del período)${ctx.source === "MIS_COMPROBANTES" ? "" : `; crédito computable informado en el archivo ${reportedCredit.toFixed(2)}, sólo como referencia`}`);
            }
        } else if (ctx.source === "MIS_COMPROBANTES" && mode !== "NONE") {
            // La consulta no informa el crédito computable: sólo sin prorrateo es igual al IVA (Especificaciones, campo 21).
            d.raise("REVIEW", "la consulta de Mis Comprobantes no informa el crédito fiscal computable y el período tiene prorrateo: cargarlo por otra vía");
        } else if (mode === "DIRECT_AND_GLOBAL") {
            d.raise("REVIEW", "período con prorrateo por asignación directa y global: la asignación del crédito por línea no se puede determinar desde el archivo");
        } else if (reportedCredit.greaterThan(totalVat)) {
            d.raise("ERROR", "el crédito fiscal computable informado supera al IVA liquidado");
        } else if (!reportedCredit.equals(totalVat)) {
            if (mode === "NONE") {
                d.raise("REVIEW", "crédito fiscal computable distinto del IVA liquidado en un período sin prorrateo");
            } else if (lines.length === 1) {
                lines[0] = { ...lines[0], computableVatAmount: reportedCredit, computableOverridden: true };
            } else {
                d.raise("REVIEW", "crédito computable parcial con varias alícuotas: asignar por línea manualmente");
            }
        }
    }

    const amounts: VoucherAmounts = {
        taxedNetAmount: taxedNet,
        totalVatAmount: totalVat,
        netWithoutVatBreakdownAmount: netWithoutBreakdown.isNegative() ? ZERO : netWithoutBreakdown,
        nonTaxedAmount: header.nonTaxed.abs(),
        exemptAmount: header.exempt.abs(),
        vatPerceptionAmount: header.vatPerception.abs(),
        nationalPerceptionAmount: header.nationalPerception.abs(),
        iibbPerceptionAmount: header.iibbPerception.abs(),
        municipalPerceptionAmount: header.municipalPerception.abs(),
        internalTaxesAmount: header.internalTaxes.abs(),
        otherTaxesAmount: header.otherTaxes.abs(),
    };
    const computedTotal = computeVoucherTotal(amounts);
    const totalDifference = header.total.abs().minus(computedTotal);
    // Decisión del estudio (18/12/2026): el comprobante se incorpora igual, con el
    // total igual a la suma de sus componentes, y la diferencia queda como observación,
    // salvo que supere el tope de su origen (ver totalDifferenceNeedsReview).
    if (!totalDifference.isZero() && totalDifferenceNeedsReview(ctx.source, header.total.abs(), computedTotal, originRate)) {
        const cap = ctx.source === "MIS_COMPROBANTES"
            ? `supera el tope de ${Prisma.Decimal.max(MIS_COMPROBANTES_TOTAL_CAP, ROUNDING_TOLERANCE.times(originRate)).toFixed(2)} para Mis Comprobantes, que no detalla todos los tributos`
            : `es demasiado grande para atribuirla a redondeos de Portal IVA`;
        d.raise("REVIEW", `el total informado ${header.total.abs().toFixed(2)} no coincide con la suma de sus componentes ${computedTotal.toFixed(2)} (diferencia ${totalDifference.toFixed(2)}): ${cap}; corregí los importes de la línea o importala desde el Libro IVA Digital`);
    } else if (!totalDifference.isZero()) {
        const observation = totalDifferenceObservation(header.total.abs(), computedTotal);
        d.row.notes.push(observation);
        d.row.observation = observation;
    }

    // Documento 99 (sin identificar / venta global diaria): mismas reglas que la
    // carga manual y la exportación (lib/arca/unidentified-buyer). Si no se
    // cumplen, queda para revisar (no se corrige ni se identifica nada).
    if (vt && docType === UNIDENTIFIED_DOC_TYPE && number !== null) {
        const numberTo = category === "SALES" ? Number(str(v.numberTo) || number) : number;
        const problem = unidentifiedExportProblem({
            category, voucherCode, number, numberTo, voucherDate: dateIso, counterpartyDocType: docType,
            counterpartyDocNumber: row.docNumber, counterpartyName: row.name, totalCents: BigInt(header.total.abs().times(100).toFixed(0)),
        });
        if (problem) d.raise("REVIEW", problem);
    }

    if (vt && number !== null && row.docNumber !== null) {
        row.key = voucherKey({ category, voucherCode, pointOfSale, number, counterpartyDocType: docType, counterpartyDocNumber: row.docNumber });
    }
    if (row.status === "ERROR" || !vt || number === null || row.docNumber === null) return;

    row.model = {
        ...amounts,
        category,
        voucherCode,
        pointOfSale,
        number,
        voucherDate: date,
        counterpartyDocType: docType,
        counterpartyDocNumber: row.docNumber,
        counterpartyName: row.name,
        currencyCode: CURRENCY_PESOS,
        exchangeRate: D(1),
        directComputableVatCreditAmount: directComputableOf(lines),
        reportedComputableVatCreditAmount: reportedCredit,
        grossIncomeTaxBaseAmount: category === "SALES" ? iibbSalesBase(amounts, voucherCode) : null,
        voucherTotalAmount: computedTotal,
        turivaRefundAmount: header.turivaRefund.abs(),
        lidSection: section,
        operationCode,
        vatLines: lines,
    };
}

export function buildImportPreview(ctx: PreviewContext, vouchers: ParsedFile, aliquots: ParsedFile, extras: PreviewExtras = {}): ImportPreview {
    const fileErrors: string[] = [...(extras.fileErrors ?? [])];
    if (vouchers.kind !== "VOUCHERS" || aliquots.kind !== "ALIQUOTS" || vouchers.category !== ctx.category || aliquots.category !== ctx.category) {
        throw new Error("buildImportPreview: archivos o categoría inconsistentes");
    }
    for (const i of aliquots.issues) fileErrors.push(`alícuotas, línea ${i.line}: ${i.message}`);
    if (vouchers.records.length === 0 && vouchers.issues.length === 0) fileErrors.push("el archivo de comprobantes está vacío");

    // Alícuotas agrupadas por comprobante, en el orden del archivo. En el par de
    // TXT se vinculan por la clave del comprobante; en las descargas de un solo
    // archivo (Portal IVA, Mis Comprobantes) cada alícuota sale de SU línea, así
    // que se vinculan por línea: un comprobante repetido en el archivo no le
    // suma sus alícuotas a la primera aparición.
    const byLine = downloadLabel(ctx.source) !== null;
    const linkKey = (r: ParsedRecord) => (byLine ? `L${r.line}` : aliquotKey(ctx.category, r));
    const byKey = new Map<string, ParsedRecord[]>();
    for (const a of aliquots.records) {
        const k = linkKey(a);
        byKey.set(k, [...(byKey.get(k) ?? []), a]);
    }

    const rows: ImportRow[] = [];
    // Líneas ilegibles del archivo de comprobantes: fila con ERROR (no se puede vincular).
    for (const i of vouchers.issues) {
        const d = draft(i.line);
        d.raise("ERROR", i.message + (i.field ? ` (campo ${i.field})` : ""));
        rows.push(d.row);
    }
    const seen = new Set<string>();
    for (const rec of vouchers.records) {
        const d = draft(rec.line);
        const k = aliquotKey(ctx.category, rec);
        const lk = linkKey(rec);
        const mine = byKey.get(lk) ?? [];
        // TXT: la primera aparición de la clave toma sus alícuotas; una repetición
        // no. Descargas: cada fila toma las de su línea.
        const taken = !byLine && seen.has(k) ? [] : mine;
        if (byLine || !seen.has(k)) byKey.delete(lk);
        buildRow(ctx, vouchers.turiva || rec.values.portalTuriva === "1", rec, taken, d);
        d.row.raw = { voucher: rec, aliquots: taken };
        d.row.notes.push(...(extras.rowNotes?.get(rec.line) ?? []));
        if (seen.has(k)) d.raise("ERROR", "comprobante repetido en el archivo");
        seen.add(k);
        rows.push(d.row);
    }
    const orphanAliquots = [...byKey.values()].reduce((n, list) => n + list.length, 0);
    if (orphanAliquots > 0) {
        const linesList = [...byKey.values()].flat().map((a) => a.line).slice(0, 10).join(", ");
        fileErrors.push(`${orphanAliquots} alícuota(s) sin comprobante en el archivo de comprobantes (líneas ${linesList}${orphanAliquots > 10 ? ", …" : ""}): verificar que ambos archivos sean del mismo período y libro`);
    }

    // Duplicidad contra lo ya cargado. Un comprobante que ya existe para el
    // cliente queda «ya cargado» aunque además tenga motivos de revisión (p. ej.
    // denominación vacía en la descarga de Portal IVA, ya completada por otra
    // carga): no queda pendiente ni suma en «lo que queda afuera para revisar».
    // Los motivos de revisión se conservan como detalle. Un ERROR sigue siendo ERROR.
    for (const r of rows) {
        if (r.status !== "ERROR" && r.key !== null && ctx.existingKeys.has(r.key)) {
            // Nunca se sobrescribe lo cargado: tampoco las correcciones hechas en la app.
            r.messages.unshift(ctx.editedKeys?.has(r.key)
                ? "ya cargado para este cliente y modificado en la app después de importarlo: se omite (la importación no sobrescribe los cambios)"
                : "ya cargado para este cliente: se omite");
            r.status = "DUPLICATE";
            continue;
        }
        // Ventas: dentro de un rango de venta global diaria ya cargado (superposición).
        const range = r.status !== "ERROR" && r.voucherCode !== null && r.pointOfSale !== null && r.number !== null ? ctx.rangeOf?.(r.voucherCode, r.pointOfSale, r.number) : undefined;
        if (range) {
            r.messages.push(`está dentro del rango de venta global diaria ${range.from}–${range.to} ya cargado (mismo tipo y punto de venta): revisar`);
            if (RANK.REVIEW > RANK[r.status]) r.status = "REVIEW";
        }
        // Importado y después eliminado de la app: no se vuelve a cargar en silencio.
        const deleted = r.status !== "ERROR" && r.key !== null ? ctx.deletedLookup?.(r.key) : undefined;
        if (deleted) {
            r.deletedOn = deleted.deletedOn;
            if (ctx.reimportDeleted) {
                r.notes.push(`se había eliminado de la app el ${deleted.deletedOn}: se vuelve a importar por confirmación expresa`);
            } else {
                r.messages.push(`se eliminó de la app el ${deleted.deletedOn}: no se vuelve a importar salvo que marques «Volver a importar los comprobantes eliminados»`);
                if (RANK.REVIEW > RANK[r.status]) r.status = "REVIEW";
            }
        }
    }
    rows.sort((a, b) => a.line - b.line);

    let general = emptyTotals(), turiva = emptyTotals(), consolidated = emptyTotals();
    const byRate: Record<string, { net: Prisma.Decimal; vat: Prisma.Decimal }> = {};
    for (const r of rows) {
        if (r.status !== "OK" || !r.model) continue;
        if (r.model.lidSection === "TURIVA") turiva = addModel(turiva, r.model);
        else general = addModel(general, r.model);
        consolidated = addModel(consolidated, r.model);
        const s = voucherSign(r.model.voucherCode);
        for (const l of r.model.vatLines) {
            const k = String(l.vatRateCode).padStart(4, "0");
            const cur = byRate[k] ?? { net: ZERO, vat: ZERO };
            byRate[k] = { net: cur.net.plus(l.netAmount.times(s)), vat: cur.vat.plus(l.vatAmount.times(s)) };
        }
    }
    const statusCounts: Record<RowStatus, number> = { OK: 0, DUPLICATE: 0, REVIEW: 0, ERROR: 0 };
    for (const r of rows) statusCounts[r.status]++;

    let reviewTotals = emptyTotals(), duplicateTotals = emptyTotals(), reviewWithoutModel = 0;
    const errorTotals = { count: 0, informedTotal: ZERO };
    for (const r of rows) {
        if (r.status === "REVIEW") {
            if (r.model) reviewTotals = addModel(reviewTotals, r.model);
            else reviewWithoutModel++;
        } else if (r.status === "DUPLICATE" && r.model) duplicateTotals = addModel(duplicateTotals, r.model);
        else if (r.status === "ERROR") {
            errorTotals.count++;
            errorTotals.informedTotal = errorTotals.informedTotal.plus((r.informedTotal ?? ZERO).abs());
        }
    }

    const byType = new Map<number, VoucherTypeTotals>();
    let creditNotesTotal = ZERO, creditNotesCount = 0, unsignedTotal = ZERO;
    for (const r of rows) {
        const vt = r.voucherCode === null ? undefined : VOUCHER_TYPES.find((t) => t.code === r.voucherCode);
        if (!vt) continue;
        const s = voucherSign(vt.code);
        const cur = byType.get(vt.code) ?? { voucherCode: vt.code, label: voucherDisplayLabel(vt.code), sign: s, rows: 0, importableRows: 0, informedTotal: ZERO, signedTotal: ZERO };
        cur.rows++;
        cur.informedTotal = cur.informedTotal.plus((r.informedTotal ?? ZERO).abs());
        if (r.status === "OK" && r.model) {
            cur.importableRows++;
            cur.signedTotal = cur.signedTotal.plus(r.model.voucherTotalAmount.times(s));
            unsignedTotal = unsignedTotal.plus(r.model.voucherTotalAmount);
            if (s === -1) {
                creditNotesTotal = creditNotesTotal.plus(r.model.voucherTotalAmount);
                creditNotesCount++;
            }
        }
        byType.set(vt.code, cur);
    }

    return {
        category: ctx.category,
        turivaFile: vouchers.turiva,
        rows,
        fileErrors,
        reconciliation: {
            files: {
                voucherRecords: vouchers.records.length, voucherIssues: vouchers.issues.length,
                aliquotRecords: aliquots.records.length, aliquotIssues: aliquots.issues.length, orphanAliquots,
            },
            informed: {
                voucherTotal: sum(vouchers.records.map((r) => dec(r.values.total).abs())),
                aliquotNet: sum(aliquots.records.map((r) => dec(r.values.net).abs())),
                aliquotVat: sum(aliquots.records.map((r) => dec(r.values.vat).abs())),
            },
            statusCounts,
            importable: { GENERAL: general, TURIVA: turiva, CONSOLIDATED: consolidated },
            byRate,
            byVoucherType: [...byType.values()].sort((a, b) => a.voucherCode - b.voucherCode),
            signBridge: { unsignedTotal, creditNotesTotal, creditNotesCount, signedTotal: consolidated.total },
            notImported: { REVIEW: reviewTotals, DUPLICATE: duplicateTotals, ERROR: errorTotals, reviewWithoutModel },
        },
    };
}
