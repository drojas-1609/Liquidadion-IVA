/**
 * Lectura del PDF del EECC del ejercicio anterior — etapa EECC E4a.
 * Lógica pura sobre las filas de texto con posición (lib/bank-statements/pdf-rows.ts).
 *
 * Decisión del estudio (13/12/2026): cuando el ejercicio anterior no se llevó en
 * la app, el comparativo sale del PDF de los EECC presentados (los estudios no
 * suelen pasar papeles de trabajo). La app propone las cifras; el contador las
 * revisa y confirma antes de usarlas (principio P1: nada se toma sin revisión).
 *
 * Criterios de lectura:
 *  · Se buscan la página del estado de situación patrimonial y la del estado de
 *    resultados (la que tiene el título y renglones con importes; no el índice).
 *  · La primera columna de fechas del encabezado es el cierre de ese EECC (el
 *    que acá es comparativo); la segunda es su propio comparativo y se ignora.
 *  · Un rótulo puede ocupar varias filas: las filas sin importes se juntan con
 *    la siguiente que los tiene. Las ligaduras «fi» / «fl» llegan como celdas
 *    sueltas y se pegan a la palabra.
 *  · Corriente / no corriente sale del subtítulo de la sección.
 *  · Los rubros se reconocen por su nombre (CENCyA 27 y variantes habituales).
 *    Lo que no se reconoce queda en la lista para que el contador lo asigne.
 *  · Los totales del propio PDF controlan la lectura: si la suma de los
 *    renglones leídos no da el total impreso, se avisa.
 */
import type { Prisma } from "@prisma/client";
import { parseAmount } from "../accounting/opening";
import type { PdfRow } from "../bank-statements/pdf-rows";
import { sum, ZERO } from "../decimal";
import { ASSET_GROUPS, LIABILITY_GROUPS, type EspGroup } from "./catalog";
import type { ErLine, Term } from "./statements";

type Dec = Prisma.Decimal;

export type EspTotalKey = "ASSET_CURRENT" | "ASSET_NON_CURRENT" | "ASSETS" | "LIAB_CURRENT" | "LIAB_NON_CURRENT" | "LIABILITIES" | "LIAB_EQUITY";
export type ErTotalKey = "GROSS" | "PRE_TAX" | "RESULT";

export type ReadLine =
    | { statement: "ESP"; kind: "ITEM"; group: EspGroup; term: Term; label: string; amount: Dec; page: number }
    | { statement: "ESP"; kind: "EQUITY"; label: string; amount: Dec; page: number }
    | { statement: "ESP"; kind: "TOTAL"; total: EspTotalKey; label: string; amount: Dec; page: number }
    | { statement: "ER"; kind: "ITEM"; line: ErLine; label: string; amount: Dec; page: number }
    | { statement: "ER"; kind: "TOTAL"; total: ErTotalKey; label: string; amount: Dec; page: number };

export interface UnreadLine { statement: "ESP" | "ER"; label: string; amount: Dec; page: number; term: Term | null; side: "ASSET" | "LIABILITY" | null }
export interface ReadIssue { level: "ERROR" | "WARN"; code: string; message: string }
export interface ComparativeReading {
    /** Fecha de cierre del EECC leído (primera columna), ISO. */
    endDate: string | null;
    lines: ReadLine[];
    unread: UnreadLine[];
    issues: ReadIssue[];
}

const AMOUNT = /^\(?-?\$?\s?\d{1,3}(\.\d{3})*(,\d{1,2})?\)?-?$|^\(?\d+,\d{1,2}\)?$|^-$|^–$/;
const DATE = /\b(\d{2})\/(\d{2})\/(\d{4})\b/g;
const LIGATURE = /^(fi|fl|ff|ffi|ffl)$/i;

const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
/** Saca las referencias a notas y anexos: «Caja y bancos (Nota 4.1)» → «Caja y bancos». */
export const stripRefs = (t: string) => t.replace(/\((?:[^()]*\b(?:nota|notas|anexo|anexos)\b[^()]*)\)/gi, "").replace(/\s+/g, " ").replace(/[\s–-]+$/, "").trim();

interface Cell { x: number; text: string }
/** Pega las ligaduras sueltas a la palabra («Deudas | fi | scales» → «Deudas fiscales»). */
export function mergeLigatures(cells: readonly Cell[]): Cell[] {
    const out: Cell[] = [];
    for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (LIGATURE.test(c.text) && out.length > 0 && !AMOUNT.test(out[out.length - 1].text)) {
            const next = cells[i + 1];
            const glued = out[out.length - 1].text + c.text + (next && !AMOUNT.test(next.text) ? next.text : "");
            out[out.length - 1] = { x: out[out.length - 1].x, text: glued };
            if (next && !AMOUNT.test(next.text)) i++;
            continue;
        }
        out.push({ ...c });
    }
    return out;
}

const ESP_TOTALS: [RegExp, EspTotalKey][] = [
    [/^total (del )?activo corriente/, "ASSET_CURRENT"],
    [/^total (del )?activo no corriente/, "ASSET_NON_CURRENT"],
    [/^total (del )?activo/, "ASSETS"],
    [/^total (del )?pasivo corriente/, "LIAB_CURRENT"],
    [/^total (del )?pasivo no corriente/, "LIAB_NON_CURRENT"],
    [/^total (del )?pasivo y (del )?patrimonio neto/, "LIAB_EQUITY"],
    [/^total (del )?pasivo/, "LIABILITIES"],
];
const ESP_GROUP_RULES: [RegExp, EspGroup][] = [
    [/^(caja|bancos|caja y bancos|disponibilidades|efectivo)/, "CASH_BANKS"],
    [/^inversiones/, "INVESTMENTS"],
    [/^(creditos por ventas|deudores por ventas|cuentas por cobrar)/, "TRADE_RECEIVABLES"],
    [/^(creditos impositivos|creditos fiscales)/, "TAX_CREDITS"],
    [/^otros creditos/, "OTHER_RECEIVABLES"],
    [/^(bienes de cambio|existencias|inventarios)/, "INVENTORIES"],
    [/^(bienes de uso|propiedad(es)?,? planta)/, "FIXED_ASSETS"],
    [/^(activos )?intangibles/, "INTANGIBLES"],
    [/^(deudas comerciales|proveedores)/, "TRADE_PAYABLES"],
    [/^(deudas fiscales|deudas impositivas|cargas fiscales)/, "TAX_PAYABLES"],
    [/^(deudas laborales|remuneraciones|deudas sociales|cargas sociales)/, "PAYROLL_PAYABLES"],
    [/^(prestamos|deudas financieras|deudas bancarias)/, "LOANS"],
    [/^otras deudas/, "OTHER_PAYABLES"],
    [/^deudas con (socios|accionistas|partes relacionadas|directores)/, "OTHER_PAYABLES"],
    [/^previsiones/, "PROVISIONS"],
];
const ER_RULES: [RegExp, { line: ErLine } | { total: ErTotalKey }][] = [
    [/antes del impuesto/, { total: "PRE_TAX" }],
    [/^(ganancia|perdida|resultado)( \(perdida\)| \(ganancia\))? bruta?o?\b/, { total: "GROSS" }],
    [/^(ganancia|perdida|resultado)( \(perdida\)| \(ganancia\))? (neta? )?del ejercicio/, { total: "RESULT" }],
    [/^costo/, { line: "COST" }],
    [/^gastos de comercializacion/, { line: "SELLING" }],
    [/^gastos de administracion/, { line: "ADMIN" }],
    [/^otros ingresos|^otros egresos/, { line: "OTHER_INCOME_EXPENSE" }],
    [/^(resultados financieros|gastos de financiacion|resultado financiero)/, { line: "FIN_HOLDING" }],
    [/^impuesto a las ganancias/, { line: "INCOME_TAX" }],
    [/^(ingresos|ventas)/, { line: "SALES" }],
];

const toIso = (m: RegExpExecArray) => `${m[3]}-${m[2]}-${m[1]}`;

function pageWithTitle(rows: readonly PdfRow[], title: RegExp): number | null {
    const pages = [...new Set(rows.filter((r) => title.test(norm(r.text))).map((r) => r.page))];
    for (const p of pages) {
        const withAmounts = rows.filter((r) => r.page === p && r.cells.some((c) => AMOUNT.test(c.text) && /\d/.test(c.text))).length;
        if (withAmounts >= 3) return p;
    }
    return null;
}

/** Columnas de fechas del encabezado: fecha de la primera, x de cada columna y fila donde están. */
function dateColumns(rows: readonly PdfRow[]): { endDate: string | null; xs: number[]; index: number } {
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const cells = r.cells.filter((c) => /^\s*\d{2}\/\d{2}\/\d{4}\s*$/.test(c.text)).sort((a, b) => a.x - b.x);
        // Encabezado de columnas: fechas en celdas separadas, o una fila que sólo tiene fechas (no el subtítulo del estado).
        const onlyDates = r.text.replace(DATE, "").replace(/[$\s|]/g, "") === "";
        if (cells.length >= 2 || (onlyDates && [...r.text.matchAll(DATE)].length >= 2)) {
            const first = new RegExp(DATE.source).exec(cells[0]?.text ?? r.text)!;
            return { endDate: toIso(first), xs: cells.length >= 2 ? cells.map((c) => c.x) : [], index: i };
        }
    }
    return { endDate: null, xs: [], index: -1 };
}

/** Los rótulos se comparan sin espacios: las ligaduras partidas («Deudas fi scales») no cambian el resultado. */
const compact = (t: string) => norm(t).replace(/ /g, "");
const rx = (re: RegExp) => new RegExp(re.source.replace(/ /g, ""));
const matches = <T,>(rules: [RegExp, T][], key: string) => rules.find(([re]) => rx(re).test(key))?.[1];

interface PageRead { pending: string[]; section: { term: Term | null; side: "ASSET" | "LIABILITY" | null } }

function readPage(rows: readonly PdfRow[], statement: "ESP" | "ER", issues: ReadIssue[]) {
    const { endDate, xs, index } = dateColumns(rows);
    const lines: ReadLine[] = [];
    const unread: UnreadLine[] = [];
    const st: PageRead = { pending: [], section: { term: null, side: null } };
    for (const row of rows.slice(Math.max(index, 0))) {
        const cells = mergeLigatures(row.cells);
        const amounts = cells.filter((c) => AMOUNT.test(c.text));
        const labelText = cells.filter((c) => !AMOUNT.test(c.text)).map((c) => c.text.replace(DATE, " ").replace(/(^|\s)\$(?=\s|$)/g, " ")).join(" ").replace(/\s+/g, " ").trim();
        const n = norm(labelText);
        const k = compact(labelText);
        if (/^(lasnotas|firmado|denominacion|conmiinforme|enmonedahomogenea)/.test(k)) { st.pending = []; continue; }
        if (amounts.length === 0) {
            if (statement === "ESP") {
                if (k === "activo") { st.section = { term: null, side: "ASSET" }; st.pending = []; continue; }
                if (k === "pasivo") { st.section = { term: null, side: "LIABILITY" }; st.pending = []; continue; }
                const sec = /^(activo|pasivo)(no)?corriente$/.exec(k);
                if (sec) { st.section = { side: sec[1] === "activo" ? "ASSET" : "LIABILITY", term: sec[2] ? "NON_CURRENT" : "CURRENT" }; st.pending = []; continue; }
            }
            if (n) st.pending = [...st.pending, labelText].slice(-2);
            continue;
        }
        const full = stripRefs([...st.pending, labelText].join(" "));
        st.pending = [];
        // Importe de la primera columna: el más cercano a ella (y más cerca de ella que de la segunda).
        let pick: Cell | null = null;
        if (xs.length >= 2) {
            const near = amounts.map((c) => ({ c, d0: Math.abs(c.x - xs[0]), d1: Math.abs(c.x - xs[1]) })).filter((v) => v.d0 <= v.d1).sort((a, b) => a.d0 - b.d0);
            pick = near[0]?.c ?? null;
        } else pick = amounts[0];
        const amount = pick ? parseAmount(pick.text.replace("–", "-")) : ZERO;
        if (amount === null) { issues.push({ level: "WARN", code: "AMOUNT_UNREADABLE", message: `No se pudo leer el importe de «${full}» (página ${row.page}).` }); continue; }
        const key = compact(full);
        if (statement === "ESP") {
            const total = matches(ESP_TOTALS, key);
            if (total) { lines.push({ statement, kind: "TOTAL", total, label: full, amount, page: row.page }); continue; }
            if (/^(totaldel)?patrimonioneto/.test(key)) { lines.push({ statement, kind: "EQUITY", label: full, amount, page: row.page }); continue; }
            const g = matches(ESP_GROUP_RULES, key);
            const side = st.section.side;
            const okSide = g && ((side === "ASSET" && ASSET_GROUPS.includes(g)) || (side === "LIABILITY" && LIABILITY_GROUPS.includes(g)));
            if (g && okSide && st.section.term) lines.push({ statement, kind: "ITEM", group: g, term: st.section.term, label: full, amount, page: row.page });
            else unread.push({ statement, label: full, amount, page: row.page, term: st.section.term, side });
        } else {
            const rule = matches(ER_RULES, key);
            if (rule && "total" in rule) lines.push({ statement, kind: "TOTAL", total: rule.total, label: full, amount, page: row.page });
            else if (rule) lines.push({ statement, kind: "ITEM", line: rule.line, label: full, amount, page: row.page });
            else unread.push({ statement, label: full, amount, page: row.page, term: null, side: null });
        }
    }
    return { endDate, lines, unread };
}

/**
 * Formato a dos paneles (activo a la izquierda, pasivo y patrimonio a la derecha):
 * devuelve el x donde empieza el panel derecho, o null si la página es de un panel.
 */
export function twoPanelSplit(rows: readonly PdfRow[]): number | null {
    for (const r of rows) {
        const ks = r.cells.map((c) => ({ x: c.x, k: compact(c.text) }));
        const a = ks.find((c) => c.k === "activo" || c.k === "activocorriente");
        const p = ks.find((c) => c.k === "pasivo" || c.k === "pasivocorriente");
        if (a && p && p.x > a.x) return p.x;
    }
    return null;
}

function panel(rows: readonly PdfRow[], pred: (x: number) => boolean): PdfRow[] {
    return rows.map((r) => {
        const cells = r.cells.filter((c) => pred(c.x));
        return { ...r, cells, text: cells.map((c) => c.text).join("  ") };
    }).filter((r) => r.cells.length > 0);
}

function readEsp(rows: readonly PdfRow[], issues: ReadIssue[]) {
    const split = twoPanelSplit(rows);
    if (split === null) return readPage(rows, "ESP", issues);
    const left = readPage(panel(rows, (x) => x < split - 1), "ESP", issues);
    const right = readPage(panel(rows, (x) => x >= split - 1), "ESP", issues);
    return { endDate: left.endDate ?? right.endDate, lines: [...left.lines, ...right.lines], unread: [...left.unread, ...right.unread] };
}

const fmt = (d: Dec) => d.toFixed(2);

/** Controla lo leído contra los totales impresos. */
export function readingChecks(lines: readonly ReadLine[], unread: readonly UnreadLine[]): ReadIssue[] {
    const out: ReadIssue[] = [];
    const espItems = lines.filter((l): l is Extract<ReadLine, { statement: "ESP"; kind: "ITEM" }> => l.statement === "ESP" && l.kind === "ITEM");
    const total = (k: EspTotalKey) => lines.find((l) => l.statement === "ESP" && l.kind === "TOTAL" && l.total === k)?.amount ?? null;
    const check = (label: string, read: Dec, printed: Dec | null) => {
        if (printed === null) return;
        if (!read.sub(printed).isZero()) out.push({ level: "WARN", code: "TOTAL_MISMATCH", message: `${label}: la suma de los renglones leídos (${fmt(read)}) no da el total impreso (${fmt(printed)}). Revisá los renglones sin asignar.` });
    };
    const part = (side: "ASSET" | "LIABILITY", term: Term) => sum(espItems.filter((l) => (side === "ASSET" ? ASSET_GROUPS : LIABILITY_GROUPS).includes(l.group) && l.term === term).map((l) => l.amount));
    check("Activo corriente", part("ASSET", "CURRENT"), total("ASSET_CURRENT"));
    check("Activo no corriente", part("ASSET", "NON_CURRENT"), total("ASSET_NON_CURRENT"));
    check("Total del activo", part("ASSET", "CURRENT").add(part("ASSET", "NON_CURRENT")), total("ASSETS"));
    check("Pasivo corriente", part("LIABILITY", "CURRENT"), total("LIAB_CURRENT"));
    check("Pasivo no corriente", part("LIABILITY", "NON_CURRENT"), total("LIAB_NON_CURRENT"));
    const liab = part("LIABILITY", "CURRENT").add(part("LIABILITY", "NON_CURRENT"));
    check("Total del pasivo", liab, total("LIABILITIES"));
    const equity = lines.find((l) => l.statement === "ESP" && l.kind === "EQUITY")?.amount ?? null;
    if (equity === null) out.push({ level: "WARN", code: "NO_EQUITY", message: "No se encontró el renglón de patrimonio neto: cargalo a mano." });
    else check("Total del pasivo y patrimonio neto", liab.add(equity), total("LIAB_EQUITY"));
    const erItems = lines.filter((l): l is Extract<ReadLine, { statement: "ER"; kind: "ITEM" }> => l.statement === "ER" && l.kind === "ITEM");
    const erTotal = (k: ErTotalKey) => lines.find((l) => l.statement === "ER" && l.kind === "TOTAL" && l.total === k)?.amount ?? null;
    const er = (ls: ErLine[]) => sum(erItems.filter((l) => ls.includes(l.line)).map((l) => l.amount));
    check("Resultado bruto", er(["SALES", "COST"]), erTotal("GROSS"));
    check("Resultado antes del impuesto", er(["SALES", "COST", "SELLING", "ADMIN", "OTHER_INCOME_EXPENSE", "FIN_HOLDING"]), erTotal("PRE_TAX"));
    check("Resultado del ejercicio", er(["SALES", "COST", "SELLING", "ADMIN", "OTHER_INCOME_EXPENSE", "FIN_HOLDING", "INCOME_TAX"]), erTotal("RESULT"));
    if (unread.length) out.push({ level: "WARN", code: "UNREAD_LINES", message: `${unread.length} renglón(es) con importe no se reconocieron: asignalos a mano.` });
    return out;
}

/** Lee el ESP y el ER del PDF del EECC anterior. */
export function readComparativePdf(rows: readonly PdfRow[]): ComparativeReading {
    const issues: ReadIssue[] = [];
    const espPage = pageWithTitle(rows, /^estado de situacion patrimonial$|^estado de situacion patrimonial\b/);
    const erPage = pageWithTitle(rows, /^estado de resultados$|^estado de resultados\b/);
    if (espPage === null) issues.push({ level: "ERROR", code: "NO_ESP_PAGE", message: "No se encontró la página del estado de situación patrimonial con importes. ¿Es un PDF con texto (no escaneado)?" });
    if (erPage === null) issues.push({ level: "ERROR", code: "NO_ER_PAGE", message: "No se encontró la página del estado de resultados con importes." });
    const esp = espPage === null ? null : readEsp(rows.filter((r) => r.page === espPage), issues);
    const er = erPage === null ? null : readPage(rows.filter((r) => r.page === erPage), "ER", issues);
    const lines = [...(esp?.lines ?? []), ...(er?.lines ?? [])];
    const unread = [...(esp?.unread ?? []), ...(er?.unread ?? [])];
    const endDate = esp?.endDate ?? er?.endDate ?? null;
    if (esp && er && esp.endDate && er.endDate && esp.endDate !== er.endDate) issues.push({ level: "WARN", code: "DATE_MISMATCH", message: `Las fechas de cierre del ESP (${esp.endDate}) y del ER (${er.endDate}) no coinciden.` });
    if (!endDate && (esp || er)) issues.push({ level: "WARN", code: "NO_DATE", message: "No se encontró la fecha de cierre en el encabezado: se toma la primera columna de importes." });
    return { endDate, lines, unread, issues: [...issues, ...readingChecks(lines, unread)] };
}

/** Para pruebas y diagnósticos: cantidad de renglones leídos por estado. */
export const readingCounts = (r: ComparativeReading) => ({
    esp: r.lines.filter((l) => l.statement === "ESP").length,
    er: r.lines.filter((l) => l.statement === "ER").length,
    unread: r.unread.length,
});
