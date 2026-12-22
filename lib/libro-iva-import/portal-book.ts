/**
 * Archivo de la descarga de Portal IVA: encabezados, ZIP y CSV. Lo usa también el
 * robot (lib/arca-sync/browser.ts), que corre en una función de Netlify: no puede
 * importar Prisma ni módulos «server-only», o la función no arranca.
 */
import { inflateRawSync } from "node:zlib";
import type { LidCategory } from "./format";

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const COMMON_AMOUNTS = [
    "Importe Total", "Moneda Original", "Tipo de Cambio", "Importe No Gravado", "Importe Exento",
] as const;
const RATE_COLUMNS = [
    "Neto Gravado IVA 0%", "Neto Gravado IVA 2,5%", "Importe IVA 2,5%", "Neto Gravado IVA 5%", "Importe IVA 5%",
    "Neto Gravado IVA 10,5%", "Importe IVA 10,5%", "Neto Gravado IVA 21%", "Importe IVA 21%", "Neto Gravado IVA 27%", "Importe IVA 27%",
    "Total Neto Gravado", "Total IVA",
] as const;

/** Encabezados exactos de la descarga (decodificados en Windows-1252). */
export const PORTAL_HEADERS: Record<LidCategory, readonly string[]> = {
    SALES: [
        "Fecha de Emisión", "Tipo de Comprobante", "Punto de Venta", "Número de Comprobante", "Número de Comprobante Hasta",
        "Tipo Doc. Comprador", "Nro. Doc. Comprador", "Denominación Comprador", "Fecha de Vencimiento del Pago", ...COMMON_AMOUNTS,
        "Importe de Per. o Pagos a Cta. de Otros Imp. Nac.", "Importe de Percepciones de Ingresos Brutos", "Importe de Impuestos Municipales",
        "Percepción a No Categorizados", "Importe de Impuestos Internos", "Importe Otros Tributos", ...RATE_COLUMNS,
    ],
    PURCHASES: [
        "Fecha de Emisión", "Tipo de Comprobante", "Punto de Venta", "Número de Comprobante", "Tipo Doc. Vendedor", "Nro. Doc. Vendedor",
        "Denominación Vendedor", ...COMMON_AMOUNTS, "Crédito Fiscal Computable", "Importe de Per. o Pagos a Cta. de Otros Imp. Nac.",
        "Importe de Percepciones de Ingresos Brutos", "Importe de Impuestos Municipales", "Importe de Percepciones o Pagos a Cuenta de IVA",
        "Importe de Impuestos Internos", "Importe Otros Tributos", ...RATE_COLUMNS,
    ],
};

/** Columna del reintegro en la descarga de ventas de la pestaña TurIVA (observada el 27/11/2026). */
export const PORTAL_TURIVA_REFUND = "Importe Reintegro Decreto 1043/2016 (TurIVA)";

/** Ambas pestañas agregan el reintegro inmediatamente después de los otros tributos. */
function turivaHeader(category: LidCategory) {
    const header = [...PORTAL_HEADERS[category]];
    header.splice(header.indexOf("Importe Otros Tributos") + 1, 0, PORTAL_TURIVA_REFUND);
    return header;
}
export const PORTAL_TURIVA_HEADERS: Record<LidCategory, readonly string[]> = {
    SALES: turivaHeader("SALES"), PURCHASES: turivaHeader("PURCHASES"),
};

// ── ZIP mínimo: una sola entrada .csv, stored o deflate, con CRC ─────────────

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(b: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

export const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** Extrae el único .csv del ZIP de Portal IVA o explica por qué no. */
export function extractSingleCsv(zip: Uint8Array): { ok: true; name: string; bytes: Uint8Array } | { ok: false; error: string } {
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let eocd = -1;
    for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
        if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return { ok: false, error: "ZIP inválido" };
    const entries = view.getUint16(eocd + 10, true);
    if (entries !== 1) return { ok: false, error: `el ZIP debe contener un único archivo .csv (contiene ${entries})` };
    const cd = view.getUint32(eocd + 16, true);
    if (cd + 46 > zip.length || view.getUint32(cd, true) !== 0x02014b50) return { ok: false, error: "ZIP inválido" };
    const flags = view.getUint16(cd + 8, true), method = view.getUint16(cd + 10, true), crc = view.getUint32(cd + 16, true);
    const csize = view.getUint32(cd + 20, true), usize = view.getUint32(cd + 24, true);
    const nameLen = view.getUint16(cd + 28, true), local = view.getUint32(cd + 42, true);
    const name = new TextDecoder("windows-1252").decode(zip.subarray(cd + 46, cd + 46 + nameLen));
    if (flags & 1) return { ok: false, error: "ZIP cifrado: no admitido" };
    if (!/\.csv$/i.test(name) || /[\\/]/.test(name)) return { ok: false, error: "el ZIP debe contener un único archivo .csv" };
    if (usize > MAX_FILE_BYTES) return { ok: false, error: "el .csv del ZIP supera 2 MB" };
    if (local + 30 > zip.length || view.getUint32(local, true) !== 0x04034b50) return { ok: false, error: "ZIP inválido" };
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + csize > zip.length) return { ok: false, error: "ZIP incompleto" };
    const data = zip.subarray(start, start + csize);
    let out: Uint8Array;
    try {
        if (method === 0) out = data;
        else if (method === 8) out = new Uint8Array(inflateRawSync(data, { maxOutputLength: MAX_FILE_BYTES }));
        else return { ok: false, error: "método de compresión no admitido" };
    } catch {
        return { ok: false, error: "no se pudo descomprimir el ZIP (o el .csv supera 2 MB)" };
    }
    if (out.length !== usize || crc32(out) !== crc) return { ok: false, error: "ZIP dañado (CRC o tamaño no coinciden)" };
    return { ok: true, name, bytes: out };
}

// ── CSV ";" con comillas ─────────────────────────────────────────────────────

export function csvRows(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], field = "", quoted = false, inQuotes = false;
    const push = () => { row.push(field); field = ""; quoted = false; };
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inQuotes) {
            if (c === '"') {
                if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
            } else field += c;
        } else if (c === '"' && field === "" && !quoted) { inQuotes = true; quoted = true; }
        else if (c === ";") push();
        else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            push(); rows.push(row); row = [];
        } else field += c;
    }
    if (field !== "" || row.length > 0) { push(); rows.push(row); }
    return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Une ambas pestañas conservando los encabezados, los bytes ANSI y las líneas
 * de cada comprobante. Así la confirmación y sus correcciones son una sola operación. */
export function portalBookBytes(input: Uint8Array, category: LidCategory, turiva: boolean): Uint8Array {
    const extracted = isZip(input) ? extractSingleCsv(input) : { ok: true as const, bytes: input };
    if (!extracted.ok || extracted.bytes.length > MAX_FILE_BYTES) throw Error("Descarga de libro inválida");
    const header = csvRows(new TextDecoder("windows-1252").decode(extracted.bytes))[0];
    const expected = turiva ? PORTAL_TURIVA_HEADERS[category] : PORTAL_HEADERS[category];
    if (!header || !expected || header.length !== expected.length || !header.every((h, i) => h.trim() === expected[i]))
        throw Error("El encabezado no corresponde a la pestaña del libro");
    return extracted.bytes;
}
