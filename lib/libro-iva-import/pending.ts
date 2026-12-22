import { Prisma } from "@prisma/client";
import { D } from "../decimal";
import type { FieldValue, LidCategory, ParsedFile, ParsedRecord } from "./format";
import { buildImportPreview, type ImportCorrections, type ImportRow, type ImportSource, type PreviewContext } from "./build";

/**
 * Pendientes de importación (módulo Comprobantes, PR A2). Funciones puras:
 *  - qué filas de una vista previa se guardan como pendientes y con qué datos;
 *  - (de)serialización de los valores leídos del archivo (importes exactos);
 *  - re-validación de UNA fila con el MISMO motor de la vista previa
 *    (buildImportPreview), con las ediciones hechas en la fila.
 * Nada de esto escribe ni lee la base.
 */

export type StoredValue = string | { $d: string };
export type StoredRecord = { line: number; values: Record<string, StoredValue> };

export function storeRecord(r: ParsedRecord): StoredRecord {
    return {
        line: r.line,
        values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, typeof v === "string" ? v : { $d: v.toFixed() }])),
    };
}

export function loadRecord(r: StoredRecord): ParsedRecord {
    return {
        line: r.line,
        values: Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, typeof v === "string" ? v : D(v.$d)])) as Record<string, FieldValue>,
    };
}

export function isStoredRecord(v: unknown): v is StoredRecord {
    if (typeof v !== "object" || v === null) return false;
    const r = v as { line?: unknown; values?: unknown };
    if (typeof r.line !== "number" || typeof r.values !== "object" || r.values === null) return false;
    return Object.values(r.values as Record<string, unknown>).every((x) =>
        typeof x === "string" || (typeof x === "object" && x !== null && typeof (x as { $d?: unknown }).$d === "string" && /^-?\d+(\.\d+)?$/.test((x as { $d: string }).$d)));
}

/** Datos de la fila pendiente (sin ids ni autoría). */
export interface PendingRowData {
    category: LidCategory;
    source: ImportSource;
    turiva: boolean;
    line: number;
    key: string | null;
    status: "ERROR" | "REVIEW";
    messages: string[];
    voucherRecord: StoredRecord;
    aliquotRecords: StoredRecord[];
    voucherCode: number | null;
    pointOfSale: number | null;
    number: number | null;
    date: string | null;
    docNumber: string | null;
    name: string | null;
    informedTotal: Prisma.Decimal | null;
}

/**
 * Filas que quedan pendientes: ERROR o REVIEW con su registro leído (las
 * líneas ilegibles, sin registro, no se pueden corregir acá: se corrige el
 * archivo) y con clave de comprobante (la que evita duplicar la fila abierta).
 */
export function pendingRowsOf(rows: ImportRow[], category: LidCategory, source: ImportSource, turiva: boolean): PendingRowData[] {
    return rows.flatMap((r) => {
        if ((r.status !== "ERROR" && r.status !== "REVIEW") || !r.raw || r.key === null) return [];
        return [{
            category, source, turiva: turiva || r.raw.voucher.values.portalTuriva === "1", line: r.line, key: r.key, status: r.status, messages: r.messages,
            voucherRecord: storeRecord(r.raw.voucher), aliquotRecords: r.raw.aliquots.map(storeRecord),
            voucherCode: r.voucherCode, pointOfSale: r.pointOfSale, number: r.number, date: r.date,
            docNumber: r.docNumber === null ? null : r.docNumber.slice(0, 20), name: r.name === null ? null : r.name.slice(0, 200),
            informedTotal: r.informedTotal,
        }];
    });
}

// ── Edición en la fila ──────────────────────────────────────────────────────

export { EDITABLE_VOUCHER_FIELDS, EDITABLE_ALIQUOT_FIELDS, type EditableVoucherField, type EditableAliquotField } from "./pending-fields";
import { EDITABLE_VOUCHER_FIELDS, EDITABLE_ALIQUOT_FIELDS, type EditableVoucherField, type EditableAliquotField } from "./pending-fields";

export interface PendingEdits {
    voucher?: Partial<Record<EditableVoucherField, string>>;
    /** Por índice de alícuota (0, 1, …) del comprobante. */
    aliquots?: Record<string, Partial<Record<EditableAliquotField, string>>>;
}

function validYmd(t: string): boolean {
    if (!/^\d{8}$/.test(t)) return false;
    const y = Number(t.slice(0, 4)), m = Number(t.slice(4, 6)), d = Number(t.slice(6, 8));
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const AMOUNT_RE = /^-?\d{1,13}(\.\d{1,2})?$/;
const MAX_TEXT = 200;

export type EditsResult = { ok: true; value: PendingEdits } | { ok: false; field: string; error: string };

/** Validación del cuerpo de ediciones: sólo campos conocidos, importes con punto decimal y hasta 2 decimales. */
export function parsePendingEdits(raw: unknown, aliquotCount: number): EditsResult {
    if (raw === undefined || raw === null) return { ok: true, value: {} };
    if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, field: "edits", error: "ediciones inválidas" };
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r)) if (k !== "voucher" && k !== "aliquots") return { ok: false, field: `edits.${k}`, error: "campo no admitido" };
    const out: PendingEdits = {};
    if (r.voucher !== undefined) {
        if (typeof r.voucher !== "object" || r.voucher === null || Array.isArray(r.voucher)) return { ok: false, field: "edits.voucher", error: "ediciones inválidas" };
        const v: Partial<Record<EditableVoucherField, string>> = {};
        for (const [k, val] of Object.entries(r.voucher as Record<string, unknown>)) {
            if (!(k in EDITABLE_VOUCHER_FIELDS)) return { ok: false, field: `edits.voucher.${k}`, error: "campo no editable" };
            if (typeof val !== "string" || val.length > MAX_TEXT) return { ok: false, field: `edits.voucher.${k}`, error: "valor inválido" };
            const spec = EDITABLE_VOUCHER_FIELDS[k as EditableVoucherField];
            const t = val.trim();
            if (spec.kind === "amount" && t !== "" && !AMOUNT_RE.test(t)) return { ok: false, field: `edits.voucher.${k}`, error: "importe inválido: usá punto decimal y hasta 2 decimales" };
            if (k === "date" && !validYmd(t)) return { ok: false, field: "edits.voucher.date", error: "fecha inválida: AAAAMMDD" };
            if (k === "docType" && t !== "" && !/^\d{1,2}$/.test(t)) return { ok: false, field: "edits.voucher.docType", error: "tipo de documento inválido" };
            if (k === "operationCode" && !/^[A-Z ]?$/.test(t)) return { ok: false, field: "edits.voucher.operationCode", error: "código de operación inválido" };
            v[k as EditableVoucherField] = t;
        }
        out.voucher = v;
    }
    if (r.aliquots !== undefined) {
        if (typeof r.aliquots !== "object" || r.aliquots === null || Array.isArray(r.aliquots)) return { ok: false, field: "edits.aliquots", error: "ediciones inválidas" };
        const a: Record<string, Partial<Record<EditableAliquotField, string>>> = {};
        for (const [idx, val] of Object.entries(r.aliquots as Record<string, unknown>)) {
            if (!/^\d+$/.test(idx) || Number(idx) >= aliquotCount) return { ok: false, field: `edits.aliquots.${idx}`, error: "alícuota inexistente" };
            if (typeof val !== "object" || val === null || Array.isArray(val)) return { ok: false, field: `edits.aliquots.${idx}`, error: "ediciones inválidas" };
            const line: Partial<Record<EditableAliquotField, string>> = {};
            for (const [k, x] of Object.entries(val as Record<string, unknown>)) {
                if (!(EDITABLE_ALIQUOT_FIELDS as readonly string[]).includes(k)) return { ok: false, field: `edits.aliquots.${idx}.${k}`, error: "campo no editable" };
                if (typeof x !== "string") return { ok: false, field: `edits.aliquots.${idx}.${k}`, error: "valor inválido" };
                const t = x.trim();
                if (k === "rateCode" ? !/^\d{1,4}$/.test(t) : !AMOUNT_RE.test(t)) return { ok: false, field: `edits.aliquots.${idx}.${k}`, error: k === "rateCode" ? "código de alícuota inválido" : "importe inválido" };
                line[k as EditableAliquotField] = t;
            }
            a[idx] = line;
        }
        out.aliquots = a;
    }
    return { ok: true, value: out };
}

const AMOUNT_FIELDS = new Set(["net", "vat", ...Object.entries(EDITABLE_VOUCHER_FIELDS).filter(([, s]) => s.kind === "amount").map(([k]) => k)]);

/** Aplica las ediciones a los registros guardados (texto vacío en un importe = 0). */
export function applyPendingEdits(voucher: ParsedRecord, aliquots: ParsedRecord[], edits: PendingEdits): { voucher: ParsedRecord; aliquots: ParsedRecord[] } {
    const value = (k: string, t: string): FieldValue => (AMOUNT_FIELDS.has(k) ? D(t === "" ? "0" : t) : t);
    const v = { ...voucher, values: { ...voucher.values } };
    for (const [k, t] of Object.entries(edits.voucher ?? {})) v.values[k] = value(k, t as string);
    // En el par TXT las alícuotas se vinculan por la clave del comprobante (en
    // compras incluye el documento): el documento corregido va también a ellas.
    const docEdits = Object.fromEntries(Object.entries(edits.voucher ?? {}).filter(([k]) => k === "docType" || k === "docNumber"));
    const a = aliquots.map((rec, i) => {
        const e = edits.aliquots?.[String(i)];
        const linked = Object.keys(docEdits).length > 0 && ("docNumber" in rec.values || "docType" in rec.values);
        if (!e && !linked) return rec;
        const next = { ...rec, values: { ...rec.values } };
        if (linked) for (const [k, t] of Object.entries(docEdits)) if (k in rec.values) next.values[k] = t as string;
        if (!e) return next;
        for (const [k, t] of Object.entries(e)) next.values[k] = value(k, t as string);
        return next;
    });
    return { voucher: v, aliquots: a };
}

/**
 * Re-valida UNA fila pendiente con el motor de la vista previa: el mismo
 * contexto del período (claves cargadas, configuración, correcciones), con sólo
 * ese comprobante y sus alícuotas. Devuelve la fila resultante (OK con modelo,
 * o con sus motivos).
 */
export function rebuildPendingRow(
    ctx: PreviewContext,
    row: { category: LidCategory; source: ImportSource; turiva: boolean; voucherRecord: StoredRecord; aliquotRecords: StoredRecord[] },
    edits: PendingEdits,
    corrections?: ImportCorrections,
): ImportRow {
    const edited = applyPendingEdits(loadRecord(row.voucherRecord), row.aliquotRecords.map(loadRecord), edits);
    const vouchers: ParsedFile = { kind: "VOUCHERS", category: row.category, turiva: row.turiva, records: [edited.voucher], issues: [] };
    const aliquots: ParsedFile = { kind: "ALIQUOTS", category: row.category, turiva: false, records: edited.aliquots, issues: [] };
    const preview = buildImportPreview({ ...ctx, category: row.category, source: row.source, corrections }, vouchers, aliquots);
    const out = preview.rows[0];
    if (!out) throw new Error("rebuildPendingRow: la fila no se pudo reconstruir");
    return out;
}

/** Vista de una fila guardada para la pantalla (importes en texto). */
export function pendingFieldValues(r: StoredRecord): Record<string, string> {
    return Object.fromEntries(Object.entries(r.values).map(([k, v]) => [k, typeof v === "string" ? v : v.$d]));
}
