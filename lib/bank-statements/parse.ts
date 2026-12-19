/**
 * Lectura de extractos bancarios y de billeteras a partir de las filas del PDF
 * (lib/bank-statements/pdf-rows.ts). Funciones puras: se prueban con texto
 * sintético; nunca se versionan extractos reales.
 *
 * Método común a todos los formatos: cada movimiento es una fila que empieza
 * con fecha y termina con «importe  saldo». El signo y la validez de cada
 * movimiento salen de la CADENA DE SALDOS: saldo anterior ± importe = saldo de
 * la fila. Si algún eslabón no cierra, el extracto no se puede confirmar (no se
 * imputa nada a ciegas). Las líneas sin fecha completan la descripción.
 */
import { Prisma } from "@prisma/client";
import type { PdfRow } from "./pdf-rows";

const D = (v: string | number) => new Prisma.Decimal(v);
const ZERO = D(0);

export type StatementFormat = "SANTA_CRUZ" | "HIPOTECARIO" | "BNA" | "GALICIA" | "SANTANDER" | "MERCADOPAGO" | "PATAGONIA";
export type FinancialKind = "BANK" | "WALLET";

export interface ParsedMovement {
    /** Orden dentro del extracto (desde 1). */
    seq: number;
    /** aaaa-mm-dd */
    date: string;
    description: string;
    /** Comprobante / id de operación, si el formato lo trae. */
    reference: string | null;
    /** Con signo: positivo = entrada, negativo = salida. */
    amount: Prisma.Decimal;
    balance: Prisma.Decimal;
    page: number;
}

export interface ParseIssue {
    seq: number | null;
    page: number | null;
    message: string;
}

export interface ParsedStatement {
    format: StatementFormat;
    kind: FinancialKind;
    institution: string;
    /** CBU/CVU o número de cuenta tal como figura, para reconocer la cuenta. */
    accountRef: string | null;
    holderCuit: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    opening: Prisma.Decimal;
    closing: Prisma.Decimal;
    inflows: Prisma.Decimal;
    outflows: Prisma.Decimal;
    movements: ParsedMovement[];
    /** Problemas que impiden confirmar (cadena de saldos, totales que no coinciden). */
    errors: ParseIssue[];
    /** Avisos que no impiden confirmar. */
    warnings: string[];
}

export class UnknownStatementFormatError extends Error {
    constructor() {
        super("No se reconoce el formato del extracto. Formatos admitidos: Banco Nación, Galicia, Santander (cuenta), Patagonia (movimientos de cuenta) y Mercado Pago.");
    }
}

// ── Importes ────────────────────────────────────────────────────────────────

const MONEY_RE = /^(-)?\s*(?:\$|U\$S)?\s*(-)?\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(-)?$/;

/** «1.234,56», «-1.234,56», «$ -1.234,56», «-$ 1.234,56», «1.234,56-» → Decimal; si no es importe, null. */
export function parseMoney(text: string): Prisma.Decimal | null {
    const t = text.replace(/\s+/g, " ").trim();
    const m = MONEY_RE.exec(t);
    if (!m) return null;
    const negative = !!(m[1] || m[2] || m[5]);
    const value = D(`${m[3].replace(/\./g, "")}.${m[4]}`);
    return negative ? value.neg() : value;
}

const isMoney = (t: string) => parseMoney(t) !== null;

// ── Fechas ──────────────────────────────────────────────────────────────────

function isoDate(d: string, m: string, y: string): string | null {
    const year = y.length === 2 ? 2000 + Number(y) : Number(y);
    const month = Number(m);
    const day = Number(d);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Fecha al comienzo del texto (dd/mm/aa, dd/mm/aaaa o dd-mm-aaaa) y el resto del texto. */
function leadingDate(text: string): { date: string; rest: string } | null {
    const m = /^(\d{2})[/-](\d{2})[/-](\d{4}|\d{2})(?=\s|$)\s*(.*)$/.exec(text);
    if (!m) return null;
    const date = isoDate(m[1], m[2], m[3]);
    return date ? { date, rest: m[4] } : null;
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// ── Especificación de cada formato ─────────────────────────────────────────

interface HeaderData {
    opening?: Prisma.Decimal;
    closing?: Prisma.Decimal;
    inflows?: Prisma.Decimal;
    outflows?: Prisma.Decimal;
    accountRef?: string;
    holderCuit?: string;
    dateFrom?: string;
    dateTo?: string;
}

interface FormatSpec {
    format: StatementFormat;
    kind: FinancialKind;
    institution: string;
    detect: (head: string) => boolean;
    /** Filas que abren y cierran la sección de movimientos (opcional). */
    sectionStart?: RegExp;
    sectionEnd?: RegExp;
    /** Filas sin fecha que no son descripción (transportes, totales, encabezados repetidos). */
    skip: RegExp;
    /** Columna del comprobante / id de operación (x mínima y máxima). */
    refX?: [number, number];
    /** Fila con fecha que no es movimiento (p. ej. «Saldo Inicial»). */
    openingRow?: RegExp;
    /** Línea sin fecha que empieza la descripción del PRÓXIMO movimiento (Mercado Pago). */
    nextDescription?: RegExp;
    /**
     * Descripción centrada en la fila de la fecha (Patagonia): las líneas sin
     * fecha a no más de `band` puntos —arriba o abajo— son del mismo movimiento.
     * `splitX` separa la columna de descripción de la de referencia.
     */
    band?: { points: number; splitX: number };
    /** Movimientos del más nuevo al más viejo: se invierten antes de la cadena de saldos. */
    newestFirst?: boolean;
    /** Importes que empiezan antes de esta x están en la columna Débito (salen con signo negativo). */
    debitX?: number;
    header: (rows: PdfRow[]) => HeaderData;
}

const moneysOf = (row: PdfRow) => row.cells.map((c) => parseMoney(c.text)).filter((v): v is Prisma.Decimal => v !== null);
const findRow = (rows: PdfRow[], re: RegExp) => rows.find((r) => re.test(r.text));
const firstMatch = (rows: PdfRow[], re: RegExp) => {
    for (const r of rows) {
        const m = re.exec(r.text);
        if (m) return m;
    }
    return null;
};
const digits = (v: string | undefined) => v?.replace(/\D/g, "") || undefined;

const SPECS: FormatSpec[] = [
    {
        format: "MERCADOPAGO",
        kind: "WALLET",
        institution: "Mercado Pago",
        detect: (h) => /RESUMEN DE CUENTA EN PESOS/.test(h) && /CVU/.test(h),
        sectionStart: /^Fecha\s+Descripción\s+Valor\s+Saldo/,
        skip: /^(\d+\/\d+$|ID de la|operación|Fecha\s+Descripción|DETALLE DE MOVIMIENTOS|Fecha de generación|Mercado Pago|Ayuda)/,
        refX: [180, 270],
        nextDescription: /^(Transferencia|Liquidación|Rendimientos|Pago|Cobro|Retiro|Ingreso|Devolución|Reintegro|Compra|Venta|Débito|Recarga|Dinero|Extracción|Inversión|Rescate|Movimiento|Cancelación|Anulación|Contracargo)\b/,
        header: (rows) => {
            const sal = findRow(rows, /Saldo inicial:/);
            const m = sal ? moneysOf(sal) : [];
            const ent = findRow(rows, /^Entradas:/);
            const sali = findRow(rows, /Salidas:/);
            const per = firstMatch(rows, /Del (\d{1,2}) al (\d{1,2}) de (\p{L}+) de (\d{4})/u);
            const mi = per ? MONTHS.indexOf(per[3].toLowerCase()) + 1 : 0;
            const mm = String(mi).padStart(2, "0");
            return {
                opening: m[0],
                closing: m[1],
                inflows: ent ? moneysOf(ent)[0] : undefined,
                outflows: sali ? moneysOf(sali).at(-1) : undefined,
                accountRef: firstMatch(rows, /CVU:\s*(\d{22})/)?.[1],
                holderCuit: digits(firstMatch(rows, /CUIT\/ ?CUIL:\s*(\d{11})/)?.[1]),
                dateFrom: per && mi > 0 ? isoDate(per[1].padStart(2, "0"), mm, per[4]) ?? undefined : undefined,
                dateTo: per && mi > 0 ? isoDate(per[2].padStart(2, "0"), mm, per[4]) ?? undefined : undefined,
            };
        },
    },
    {
        format: "BNA",
        kind: "BANK",
        institution: "Banco de la Nación Argentina",
        detect: (h) => /NACION ARGENTINA/.test(h) && /RESUMEN DE CUENTA/.test(h) && /FECHA\s+MOVIMIENTOS/.test(h),
        sectionStart: /^FECHA\s+MOVIMIENTOS\s+COMPROB/,
        sectionEnd: /^SALDO\s+FINAL/,
        skip: /^(TRANSPORTE|FECHA\s+MOVIMIENTOS|HOJA|PAGINA|SALDO\s+ANTERIOR|CUIT|RESUMEN|BANCO DE LA|NACION ARGENTINA)/,
        refX: [240, 300],
        header: (rows) => {
            const ant = findRow(rows, /^SALDO\s+ANTERIOR/);
            const fin = findRow(rows, /^SALDO\s+FINAL/);
            const per = firstMatch(rows, /PERIODO:\s*(\d{2})\/(\d{2})\/(\d{4})\s+AL\s+(\d{2})\/(\d{2})\/(\d{4})/);
            return {
                opening: ant ? moneysOf(ant).at(-1) : undefined,
                closing: fin ? moneysOf(fin).at(-1) : undefined,
                // CBU (22 dígitos) en la fila de abajo de «CLAVE BANCARIA UNIFORME (CBU)».
                accountRef: firstMatch(rows, /\b(\d{22})\b/)?.[1],
                holderCuit: firstMatch(rows, /CUIT:\s+(\d{11})/)?.[1],
                dateFrom: per ? isoDate(per[1], per[2], per[3]) ?? undefined : undefined,
                dateTo: per ? isoDate(per[4], per[5], per[6]) ?? undefined : undefined,
            };
        },
    },
    {
        format: "GALICIA",
        kind: "BANK",
        institution: "Banco Galicia",
        detect: (h) => /esumen de (Caja de Ahorro|Cuenta Corriente)/.test(h) && /Fecha\s+Descripción\s+Origen/.test(h),
        sectionStart: /^Fecha\s+Descripción\s+Origen/,
        sectionEnd: /^Total\b/,
        skip: /^(Fecha\s+Descripción|Página|PERIODO COMPRENDIDO|Resumen de|Saldo)/,
        refX: [215, 300],
        header: (rows) => {
            const i = Math.max(rows.findIndex((r) => /Datos de la cuenta/.test(r.text)), 0);
            const single = rows.slice(i, i + 14).filter((r) => r.cells.length === 1 && isMoney(r.cells[0].text));
            const per = firstMatch(rows, /(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2})\/(\d{2})\/(\d{4})/);
            return {
                opening: single[0] ? parseMoney(single[0].cells[0].text) ?? undefined : undefined,
                closing: single[1] ? parseMoney(single[1].cells[0].text) ?? undefined : undefined,
                accountRef: firstMatch(rows, /\b(\d{22})\b/)?.[1] ?? digits(firstMatch(rows, /N°\s*([\d-]+\s[\d-]+)/)?.[1]),
                holderCuit: digits(firstMatch(rows, /Responsable Impositivo\s*:\s*(\d{2}-?\d{8}-?\d)/)?.[1]),
                dateFrom: per ? isoDate(per[1], per[2], per[3]) ?? undefined : undefined,
                dateTo: per ? isoDate(per[4], per[5], per[6]) ?? undefined : undefined,
            };
        },
    },
    {
        format: "SANTANDER",
        kind: "BANK",
        institution: "Banco Santander",
        detect: (h) => /Mi resumen de cuenta/.test(h) && /CBU:\s*072/.test(h),
        sectionStart: /^Movimientos en pesos/,
        sectionEnd: /^(Saldo total|Movimientos en dólares)/,
        skip: /^(Fecha\s+Comprobante|Movimientos en pesos|Página|\d+ de \d+$)/,
        refX: [55, 112],
        openingRow: /^Saldo Inicial/,
        header: (rows) => {
            const ini = findRow(rows, /^\d{2}\/\d{2}\/\d{2}\s+Saldo Inicial/);
            const start = rows.findIndex((x) => /^Movimientos en pesos/.test(x.text));
            const fin = rows.find((r, i) => i > start && /^Saldo total/.test(r.text));
            const desde = firstMatch(rows, /Desde:\s*(\d{2})\/(\d{2})\/(\d{2})/);
            const hasta = firstMatch(rows, /Hasta:\s*(\d{2})\/(\d{2})\/(\d{2})/);
            return {
                opening: ini ? moneysOf(ini).at(-1) : undefined,
                closing: fin ? moneysOf(fin).at(-1) : undefined,
                accountRef: firstMatch(rows, /CBU:\s*(\d{22})/)?.[1],
                holderCuit: digits(firstMatch(rows, /CUIT:\s*(\d{2}-?\d{8}-?\d)/)?.[1]),
                dateFrom: desde ? isoDate(desde[1], desde[2], desde[3]) ?? undefined : undefined,
                dateTo: hasta ? isoDate(hasta[1], hasta[2], hasta[3]) ?? undefined : undefined,
            };
        },
    },
    {
        // «Movimientos de Cuenta» de la banca electrónica: sin CBU ni saldos de
        // encabezado, del movimiento más nuevo al más viejo y con la
        // descripción en dos líneas centradas sobre la fila de la fecha.
        format: "PATAGONIA",
        kind: "BANK",
        institution: "Banco Patagonia",
        detect: (h) => /Movimientos de Cuenta/.test(h) && /Titularidad:/.test(h) && /Fecha\s+Descripción\s+Referencia\s+Débito\s+Crédito\s+Saldo/.test(h),
        sectionStart: /^Fecha\s+Descripción\s+Referencia\s+Débito\s+Crédito\s+Saldo/,
        skip: /^(P\S{0,2}gina\s+\d+|Movimientos de Cuenta|Cuenta:|Titularidad:)/,
        refX: [240, 380],
        band: { points: 6, splitX: 240 },
        newestFirst: true,
        debitX: 430,
        header: (rows) => ({
            accountRef: digits(firstMatch(rows, /^Cuenta:\s+\S+\s+(\d[\d-]{5,})/)?.[1]),
        }),
    },
];

/** Formato del extracto según el texto de las primeras filas, o null. */
export function detectFormat(rows: readonly PdfRow[]): StatementFormat | null {
    const head = rows.slice(0, 80).map((r) => r.text).join("\n");
    return SPECS.find((s) => s.detect(head))?.format ?? null;
}

// ── Motor común ─────────────────────────────────────────────────────────────

/** Celdas que son trazos o marcas de margen (guiones bajos, líneas, caracteres de reemplazo). */
const NOISE_CELL = /^[_─\-=|�\s]+$/;

function cleanRow(row: PdfRow): PdfRow | null {
    const cells = row.cells.filter((c) => c.text !== "" && !NOISE_CELL.test(c.text));
    if (cells.length === 0) return null;
    return { ...row, cells, text: cells.map((c) => c.text).join("  ") };
}

/**
 * Une a cada fila con fecha e importes las líneas sin fecha de la misma página
 * que están a no más de `band.points` (arriba o abajo). La descripción queda
 * ordenada por columna (descripción y luego referencia) y de arriba hacia abajo.
 */
function mergeBands(rows: readonly PdfRow[], band: { points: number; splitX: number }): PdfRow[] {
    const isAnchor = (r: PdfRow) => !!leadingDate(r.text) && moneysOf(r).length >= 2;
    const extra = new Map<PdfRow, PdfRow[]>();
    const merged = new Set<PdfRow>();
    for (const r of rows) {
        if (isAnchor(r) || leadingDate(r.text) || moneysOf(r).length > 0) continue;
        let best: PdfRow | null = null;
        for (const a of rows) {
            if (a.page !== r.page || !isAnchor(a) || Math.abs(a.y - r.y) > band.points) continue;
            if (!best || Math.abs(a.y - r.y) < Math.abs(best.y - r.y)) best = a;
        }
        if (!best) continue;
        extra.set(best, [...(extra.get(best) ?? []), r]);
        merged.add(r);
    }
    return rows.filter((r) => !merged.has(r)).map((r) => {
        const lines = extra.get(r);
        if (!lines) return r;
        const [date, ...rest] = r.cells;
        const text = [r, ...lines].flatMap((l) => (l === r ? rest : l.cells).filter((c) => !isMoney(c.text)).map((c) => ({ ...c, y: l.y })));
        text.sort((a, b) => Number(a.x >= band.splitX) - Number(b.x >= band.splitX) || b.y - a.y || a.x - b.x);
        const cells = [date, ...text.map(({ x, text: t }) => ({ x, text: t })), ...rest.filter((c) => isMoney(c.text))];
        return { ...r, cells, text: cells.map((c) => c.text).join("  ") };
    });
}

/** Distancia vertical máxima (pt) entre líneas de una misma descripción: los pies de página quedan más lejos. */
const MAX_LINE_GAP = 14;

interface Draft {
    lastY: number;
    seq: number;
    date: string;
    parts: string[];
    reference: string | null;
    amount: Prisma.Decimal;
    balance: Prisma.Decimal;
    page: number;
}

/** Lee un extracto. Lanza UnknownStatementFormatError si no se reconoce el formato. */
export function parseStatement(input: readonly PdfRow[]): ParsedStatement {
    const clean = input.map(cleanRow).filter((r): r is PdfRow => r !== null);
    const format = detectFormat(clean);
    const spec = SPECS.find((s) => s.format === format);
    if (!spec) throw new UnknownStatementFormatError();
    const head = spec.header(clean);
    const all = spec.band ? mergeBands(clean, spec.band) : clean;

    const drafts: Draft[] = [];
    let pending: { parts: string[]; page: number; y: number } | null = null; // descripción del próximo movimiento (Mercado Pago)
    let inSection = !spec.sectionStart;
    let sectionsSeen = 0;
    for (const row of all) {
        if (spec.sectionStart && spec.sectionStart.test(row.text)) { inSection = true; sectionsSeen++; continue; }
        if (!inSection) continue;
        if (spec.sectionEnd && spec.sectionEnd.test(row.text)) { inSection = false; continue; }

        const lead = leadingDate(row.text);
        const moneys = moneysOf(row);
        if (lead && moneys.length >= 2 && !(spec.openingRow && spec.openingRow.test(lead.rest))) {
            const amountCell = row.cells.filter((c) => isMoney(c.text)).at(-2);
            const amount = spec.debitX !== undefined && amountCell && amountCell.x < spec.debitX ? moneys[moneys.length - 2].abs().neg() : moneys[moneys.length - 2];
            const ref = spec.refX ? row.cells.find((c) => c.x >= spec.refX![0] && c.x <= spec.refX![1] && /^\d{4,}$/.test(c.text))?.text ?? null : null;
            const desc = row.cells
                .filter((c) => !isMoney(c.text) && c.text !== ref)
                .map((c) => c.text)
                .join(" ")
                .replace(/^(\d{2})[/-](\d{2})[/-](\d{4}|\d{2})\s*/, "")
                .trim();
            drafts.push({
                seq: drafts.length + 1,
                date: lead.date,
                parts: [...(pending && pending.page === row.page && pending.y - row.y <= MAX_LINE_GAP ? pending.parts : []), ...(desc ? [desc] : [])],
                lastY: row.y,
                reference: ref,
                amount,
                balance: moneys[moneys.length - 1],
                page: row.page,
            });
            pending = null;
            continue;
        }
        if (lead || moneys.length > 0 || spec.skip.test(row.text)) continue;
        if (spec.nextDescription && spec.nextDescription.test(row.text)) { pending = { parts: [row.text], page: row.page, y: row.y }; continue; }
        if (pending && pending.page === row.page && pending.y - row.y <= MAX_LINE_GAP) { pending.parts.push(row.text); pending.y = row.y; continue; }
        pending = null;
        const last = drafts[drafts.length - 1];
        if (last && last.page === row.page && last.lastY - row.y <= MAX_LINE_GAP) { last.parts.push(row.text); last.lastY = row.y; }
    }

    if (spec.newestFirst) {
        drafts.reverse();
        drafts.forEach((d, i) => { d.seq = i + 1; });
    }

    const errors: ParseIssue[] = [];
    const warnings: string[] = [];
    if (spec.sectionStart && sectionsSeen === 0) errors.push({ seq: null, page: null, message: "No se encontró la sección de movimientos del extracto." });
    if (drafts.length === 0) errors.push({ seq: null, page: null, message: "El extracto no tiene movimientos legibles." });

    // Saldo inicial: el del encabezado o, si falta, el que deja cerrar el primer movimiento (importes con signo).
    let opening = head.opening ?? null;
    if (!opening && drafts[0]) {
        opening = drafts[0].balance.minus(drafts[0].amount);
        warnings.push("El extracto no informa el saldo inicial: se tomó el que surge del primer movimiento.");
    }
    opening ??= ZERO;

    // Cadena de saldos: define el signo y valida cada fila.
    const movements: ParsedMovement[] = [];
    let prev = opening;
    for (const d of drafts) {
        const delta = d.balance.minus(prev);
        const abs = d.amount.abs();
        const closes = delta.abs().equals(abs);
        if (!closes) {
            errors.push({ seq: d.seq, page: d.page, message: `Movimiento ${d.seq} (${d.date}): el saldo no cierra (${prev.toFixed(2)} → ${d.balance.toFixed(2)} con importe ${d.amount.toFixed(2)}).` });
        } else if (d.amount.isNegative() && delta.isPositive()) {
            errors.push({ seq: d.seq, page: d.page, message: `Movimiento ${d.seq} (${d.date}): el importe es negativo pero el saldo aumenta.` });
        }
        const amount = closes ? (delta.isNegative() ? abs.neg() : abs) : d.amount;
        movements.push({ seq: d.seq, date: d.date, description: d.parts.join(" ").replace(/\s+/g, " ").trim(), reference: d.reference, amount, balance: d.balance, page: d.page });
        prev = d.balance;
    }

    const closing = movements.length > 0 ? movements[movements.length - 1].balance : opening;
    if (head.closing && !head.closing.equals(closing)) errors.push({ seq: null, page: null, message: `El saldo final del extracto (${head.closing.toFixed(2)}) no coincide con el del último movimiento (${closing.toFixed(2)}).` });
    const inflows = movements.filter((m) => m.amount.isPositive()).reduce((s, m) => s.plus(m.amount), ZERO);
    const outflows = movements.filter((m) => m.amount.isNegative()).reduce((s, m) => s.plus(m.amount), ZERO);
    if (head.inflows && !head.inflows.equals(inflows)) errors.push({ seq: null, page: null, message: `Las entradas suman ${inflows.toFixed(2)} y el extracto informa ${head.inflows.toFixed(2)}.` });
    if (head.outflows && !head.outflows.abs().equals(outflows.abs())) errors.push({ seq: null, page: null, message: `Las salidas suman ${outflows.abs().toFixed(2)} y el extracto informa ${head.outflows.abs().toFixed(2)}.` });

    const dates = movements.map((m) => m.date).sort();
    return {
        format: spec.format,
        kind: spec.kind,
        institution: spec.institution,
        accountRef: head.accountRef ?? null,
        holderCuit: head.holderCuit ?? null,
        dateFrom: head.dateFrom ?? dates[0] ?? null,
        dateTo: head.dateTo ?? dates[dates.length - 1] ?? null,
        opening,
        closing,
        inflows,
        outflows,
        movements,
        errors,
        warnings,
    };
}
