import * as XLSX from "xlsx";

/**
 * Índices FACPCE para la reexpresión en moneda de cierre (RT 6 / RT 54,
 * índice definido por la Res. JG FACPCE 539/18: «IPC nacional empalme IPIM»).
 *
 * Fuente única: la planilla que FACPCE publica en su página de índices
 * (https://www.facpce.org.ar/indices-facpce/, sección «Índice RT 6 – RT 54»).
 * El nombre del archivo cambia cada mes (…-JG-539-18-AAAA-MM.xlsx), así que se
 * busca el enlace en la página. Nunca se inventa ni se estima un índice: un mes
 * que la planilla marca con «*» (todavía no publicado) no se carga.
 */

export const FACPCE_INDEX_PAGE = "https://www.facpce.org.ar/indices-facpce/";
const FILE_RE = /^https:\/\/www\.facpce\.org\.ar\/wp-content\/uploads\/\d{4}\/\d{2}\/Indice-FACPCE-Res\.-JG-539-18-(\d{4})-(\d{2})\.xlsx$/i;

export class FacpceIndexError extends Error {
    constructor(public code: "LINK_NOT_FOUND" | "UNREADABLE" | "LAYOUT" | "VALUES" | "DOWNLOAD", message: string) {
        super(message);
        this.name = "FacpceIndexError";
    }
}

/** Mes calendario («AAAA-MM»). */
export type YearMonth = string;
export const ym = (year: number, month: number): YearMonth => `${year}-${String(month).padStart(2, "0")}`;
export function nextMonth(m: YearMonth): YearMonth {
    const [y, mm] = m.split("-").map(Number);
    return mm === 12 ? ym(y + 1, 1) : ym(y, mm + 1);
}

/**
 * Enlace a la planilla del índice en el HTML de la página de FACPCE. Sólo se
 * aceptan archivos del propio sitio de FACPCE con el nombre oficial; si hay más
 * de uno, el del período más reciente.
 */
export function findIndexFileUrl(html: string): string {
    const found: { url: string; key: string }[] = [];
    for (const m of html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)) {
        const href = m[1].trim().replace(/&amp;/g, "&");
        let url: URL;
        try { url = new URL(href, FACPCE_INDEX_PAGE); } catch { continue; }
        const abs = url.origin + url.pathname;
        const f = FILE_RE.exec(abs);
        if (f && !url.search && !url.hash) found.push({ url: abs, key: `${f[1]}-${f[2]}` });
    }
    if (found.length === 0) throw new FacpceIndexError("LINK_NOT_FOUND", "no se encontró la planilla del índice en la página de FACPCE");
    found.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
    return found[0].url;
}

export type ParsedIndex = {
    /** Meses publicados, consecutivos y en orden. */
    values: { month: YearMonth; value: string }[];
    /** Mes que la planilla marca como pendiente («*»), si lo hay. */
    pendingMonth: YearMonth | null;
    /** Fecha anunciada de publicación del mes pendiente (AAAA-MM-DD), si la nota la trae. */
    nextPublication: string | null;
};

const fold = (v: unknown) => String(v ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "");
const norm = (v: unknown) => fold(v).toUpperCase().replace(/\s+/g, " ").trim();

/** Fecha de Excel (número de serie) → mes calendario. */
function cellMonth(v: unknown): YearMonth | null {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const d = XLSX.SSF.parse_date_code(v);
    return d && d.y >= 1900 && d.m >= 1 && d.m <= 12 ? ym(d.y, d.m) : null;
}

/** Número tal como lo guarda Excel, sin redondear (representación mínima exacta del valor). */
function cellValue(v: unknown): string | null {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    const s = String(v);
    return /e/i.test(s) ? null : s;
}

/**
 * Lee la planilla oficial. Formato verificado el 11/12/2026 (archivo de
 * octubre/2026): una hoja, encabezado «MES» | «IPC NACIONAL EMPALME IPIM», una
 * fila por mes desde enero de 1993 con la fecha del primer día del mes, el mes
 * siguiente al último publicado con «*» y una nota al pie con la fecha de
 * publicación. Cualquier desvío de ese formato se rechaza (no se adivina).
 */
export function parseIndexWorkbook(buf: Buffer | Uint8Array): ParsedIndex {
    let rows: unknown[][];
    try {
        const wb = XLSX.read(buf, { type: "buffer", sheetRows: 2000, cellFormula: false, cellHTML: false, cellStyles: false, cellDates: false });
        const ws = wb.Sheets[wb.SheetNames[0]];
        if (!ws) throw new Error("sin hojas");
        rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null });
    } catch {
        throw new FacpceIndexError("UNREADABLE", "no se pudo leer la planilla de FACPCE");
    }
    const header = rows.findIndex((r) => norm(r?.[0]) === "MES" && norm(r?.[1]).includes("IPC NACIONAL EMPALME IPIM"));
    if (header < 0) throw new FacpceIndexError("LAYOUT", "la planilla no tiene el encabezado «MES | IPC NACIONAL EMPALME IPIM»: cambió el formato");
    const values: ParsedIndex["values"] = [];
    let pendingMonth: YearMonth | null = null;
    let i = header + 1;
    for (; i < rows.length; i++) {
        const r = rows[i] ?? [];
        const month = cellMonth(r[0]);
        if (!month) break;
        if (values.length > 0 && nextMonth(values[values.length - 1].month) !== month) throw new FacpceIndexError("VALUES", `la serie salta de ${values[values.length - 1].month} a ${month}`);
        if (String(r[1] ?? "").trim() === "*") { pendingMonth = month; i++; break; }
        const value = cellValue(r[1]);
        if (!value) throw new FacpceIndexError("VALUES", `índice inválido para ${month}`);
        values.push({ month, value });
    }
    if (values.length < 12) throw new FacpceIndexError("VALUES", "la planilla trae menos de 12 meses");
    let nextPublication: string | null = null;
    for (; i < rows.length && !nextPublication; i++) {
        const m = /publicado en la web de facpce el dia (\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(fold(rows[i]?.[0]));
        if (m) nextPublication = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    }
    return { values, pendingMonth, nextPublication };
}

export type IndexImportPlan = {
    /** Meses nuevos, a continuación del último cargado. */
    added: { month: YearMonth; value: string }[];
    /** Meses ya cargados cuyo valor publicado hoy es otro: NO se aplican solos. */
    discrepancies: { month: YearMonth; stored: string; published: string }[];
    /** Meses cargados que la planilla ya no trae. */
    missing: YearMonth[];
};

const sameNumber = (a: string, b: string) => Number(a) === Number(b);

/**
 * Compara lo cargado con lo publicado. Sólo se agregan meses posteriores al
 * último cargado (la serie queda siempre consecutiva); un cambio en un mes ya
 * cargado se informa como discrepancia para que lo resuelva el estudio.
 */
export function planIndexImport(stored: { month: YearMonth; value: string }[], parsed: ParsedIndex): IndexImportPlan {
    const published = new Map(parsed.values.map((v) => [v.month, v.value]));
    const discrepancies: IndexImportPlan["discrepancies"] = [];
    const missing: YearMonth[] = [];
    for (const s of stored) {
        const p = published.get(s.month);
        if (p === undefined) missing.push(s.month);
        else if (!sameNumber(p, s.value)) discrepancies.push({ month: s.month, stored: s.value, published: p });
    }
    const last = stored.reduce<YearMonth | null>((m, s) => (m === null || s.month > m ? s.month : m), null);
    const added = parsed.values.filter((v) => last === null || v.month > last);
    if (last !== null && added.length > 0 && added[0].month !== nextMonth(last)) {
        throw new FacpceIndexError("VALUES", `la planilla no trae el mes siguiente a ${last}`);
    }
    return { added, discrepancies, missing };
}
