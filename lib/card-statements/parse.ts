/**
 * Lector de resúmenes de TARJETAS DE CRÉDITO (Pagos y conciliación, fase 3).
 *
 * Formatos (octubre 2026): Santander (American Express y Visa), Galicia (Visa y
 * Mastercard) y Banco Nación (Mastercard/Nativa y Visa). Cada resumen se valida
 * como una cadena: saldo anterior + pagos (negativos) + consumos, cuotas,
 * impuestos y devoluciones = total a pagar, en pesos y en dólares por separado.
 * Las columnas de pesos y dólares se distinguen por la posición horizontal.
 */
import { isMpCard, mpCard } from "./mercado-pago";
import { Prisma } from "@prisma/client";
import type { PdfRow } from "../bank-statements/pdf-rows";
import { parseMoney, type ParseIssue } from "../bank-statements/parse";

type Dec = Prisma.Decimal;
const D = (v: string | number) => new Prisma.Decimal(v);
const ZERO = D(0);

export type CardFormat = "CARD_MP" | "CARD_BH_VISA" | "CARD_SANTANDER" | "CARD_GALICIA" | "CARD_BNA_MC" | "CARD_BNA_VISA";
export const CARD_FORMATS: readonly CardFormat[] = ["CARD_MP", "CARD_BH_VISA", "CARD_SANTANDER", "CARD_GALICIA", "CARD_BNA_MC", "CARD_BNA_VISA"];
/** PURCHASE consumo en un pago · INSTALLMENT cuota k/N · TAX impuestos, intereses y cargos · CREDIT devolución o bonificación. */
export type CardItemKind = "PURCHASE" | "INSTALLMENT" | "TAX" | "CREDIT";

export interface CardItem {
    seq: number;
    date: string;
    description: string;
    coupon: string | null;
    installment: { n: number; of: number } | null;
    /** Aumento de la deuda (positivo) o devolución (negativo), en pesos y en dólares. */
    ars: Dec;
    usd: Dec;
    kind: CardItemKind;
    page: number;
}

export interface Pair { ars: Dec; usd: Dec }

export interface ParsedCardStatement {
    format: CardFormat;
    institution: string;
    brand: string;
    /** Número de cuenta o de socio. Mercado Pago usa CUIT del titular dentro del formato CARD_MP. */
    accountRef: string | null;
    closeDate: string | null;
    dueDate: string | null;
    previous: Pair;
    /** Pagos del resumen anterior (negativos). Sólo validan el saldo: el pago se registra desde el extracto bancario. */
    payments: Pair;
    total: Pair;
    /** Último tipo de cambio que informa el resumen (p. ej. el del pago en dólares), para prellenar el del asiento. */
    exchangeRate: Dec | null;
    items: CardItem[];
    errors: ParseIssue[];
    warnings: ParseIssue[];
}

export class UnknownCardFormatError extends Error {
    constructor() {
        super("No se reconoce el resumen de tarjeta. Formatos admitidos: Mercado Pago, Hipotecario, Santander (American Express y Visa), Galicia (Visa y Mastercard) y Banco Nación (Mastercard/Nativa y Visa).");
    }
}

// ── Fechas ──────────────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12, dec: 12 };

/** «29/10/26», «29-10-26», «29.10.26», «29-Oct-26» o «29 Oct 26» → «2026-10-29». */
export function parseCardDate(text: string): string | null {
    const t = text.trim();
    let m = /^(\d{2})[/.-](\d{2})[/.-](\d{2}|\d{4})$/.exec(t);
    let day: number, month: number, year: number;
    if (m) {
        day = Number(m[1]); month = Number(m[2]); year = Number(m[3]);
    } else {
        m = /^(\d{2})[-\s]([A-Za-zÁÉÍÓÚáéíóú]{3})[-\s](\d{2}|\d{4})$/.exec(t);
        if (!m) return null;
        day = Number(m[1]); month = MONTHS[m[2].toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")] ?? 0; year = Number(m[3]);
    }
    if (year < 100) year += 2000;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const DATE_IN_TEXT = /\b(\d{2}[/.-]\d{2}[/.-]\d{2,4}|\d{2}[-\s][A-Za-z]{3}[-\s]\d{2,4})\b/g;
const datesIn = (text: string) => [...text.matchAll(DATE_IN_TEXT)].map((m) => parseCardDate(m[1])).filter((d): d is string => d !== null);

// ── Formatos ────────────────────────────────────────────────────────────────

interface Range { lo: number; hi: number }
interface Spec {
    format: CardFormat;
    institution: string;
    detect: (head: string) => boolean;
    brand: (head: string) => string;
    accountRef: (head: string) => string | null;
    dates: (rows: readonly PdfRow[], head: string) => { close: string | null; due: string | null };
    /** Importes: sólo celdas con x >= minAmountX; dólares si x >= usdMinX. */
    minAmountX: number;
    usdMinX: number;
    dateMaxX: number;
    desc: Range;
    cuota: Range;
    coupon: Range;
    /** Filas sin fecha con importe: toman la fecha anterior (Santander agrupa por día). */
    inheritDate: boolean;
    /** Filas sólo con un código: se agregan a la descripción anterior (Santander). */
    continuation: boolean;
    itemsStart: RegExp;
    previous: RegExp;
    payment: RegExp;
    total: RegExp;
    ignore: RegExp;
    /** Impuestos que sólo figuran en el consolidado (sin fecha), p. ej. sellos en Galicia. */
    consolidatedTax?: RegExp;
    /** Saldo anterior en el encabezado (BNA Mastercard: «Compras Anteriores: $ … U$S …»). */
    previousFromHead?: (head: string) => Pair | null;
}

const onlyDigits = (v: string | undefined | null) => (v ? v.replace(/\D/g, "") || null : null);

const SPECS: Spec[] = [
    {
        format: "CARD_BH_VISA", institution: "Banco Hipotecario",
        detect: h => /VISA SIGNATURE/.test(h) && /SIGNATURE\s+BH/.test(h),
        brand: () => "Visa",
        accountRef: h => onlyDigits(/N DE CUENTA:\s*(\d+)/.exec(h)?.[1]),
        dates: (rows, h) => {
            const i = rows.findIndex(r => /VENCIMIENTO.*SALDO/.test(r.text));
            return {
                close: parseCardDate(/CIERRE ACTUAL:\s*(\d\d \w{3} \d\d)/.exec(h)?.[1] ?? ""),
                due: i < 0 ? null : parseCardDate(rows[i + 1]?.cells[0]?.text ?? ""),
            };
        },
        minAmountX: 380, usdMinX: 470, dateMaxX: 95,
        desc: { lo: 155, hi: 380 }, cuota: { lo: 300, hi: 350 }, coupon: { lo: 100, hi: 150 },
        inheritDate: false, continuation: false, itemsStart: /DETALLE DE TRANSACCION/,
        previous: /^SALDO ANTERIOR/, payment: /^SU PAGO/, total: /^SALDO ACTUAL/,
        ignore: /Total Consumos|PAGO MINIMO/i,
    },
    {
        format: "CARD_SANTANDER", institution: "Banco Santander",
        detect: (h) => /30-50000845-4/.test(h) && /Resumen (Visa|American Express|Mastercard)/i.test(h),
        brand: (h) => /Resumen (American Express|Visa|Mastercard)/i.exec(h)?.[1] ?? "Tarjeta",
        accountRef: (h) => onlyDigits(/Cuenta N[ºo°]\s*([\d-]+)/i.exec(h)?.[1]),
        dates: (rows) => {
            const i = rows.findIndex((r) => /Cierre/.test(r.text) && /Vencimiento/.test(r.text));
            const row = rows.slice(i + 1, i + 4).find((r) => datesIn(r.text).length >= 4);
            const d = row ? datesIn(row.text) : [];
            return { close: d[2] ?? null, due: d[3] ?? null };
        },
        minAmountX: 370, usdMinX: 460, dateMaxX: 60,
        desc: { lo: 95, hi: 245 }, cuota: { lo: 245, hi: 295 }, coupon: { lo: 295, hi: 370 },
        inheritDate: true, continuation: true,
        itemsStart: /Pago anterior y devoluciones/i,
        previous: /^Saldo anterior/i, payment: /^Su pago/i, total: /^Total a pagar/i,
        ignore: /Saldo del resumen anterior|^Subtotal de|M[ií]nimo a pagar|Copia fiel|Total consumido|^Fecha\s+Descripci/i,
    },
    {
        format: "CARD_GALICIA", institution: "Banco Galicia",
        detect: (h) => /30-50000173-5/.test(h) && /Tarjeta Cr[ée]dito/i.test(h),
        brand: (h) => /Tarjeta Cr[ée]dito\s+([A-Z][A-Z ]+?)(?:\s{2,}|\n|$)/.exec(h)?.[1]?.trim() ?? "Tarjeta",
        accountRef: (h) => onlyDigits(/N° Cuenta:\s*([\d-]+)/.exec(h)?.[1] ?? /N° de Socio:\s*([\d-]+)/.exec(h)?.[1]),
        dates: (rows) => {
            const row = rows.find((r) => datesIn(r.text).length >= 6);
            const d = row ? datesIn(row.text) : [];
            return { close: d[2] ?? null, due: d[3] ?? null };
        },
        minAmountX: 430, usdMinX: 520, dateMaxX: 40,
        desc: { lo: 80, hi: 320 }, cuota: { lo: 320, hi: 355 }, coupon: { lo: 355, hi: 430 },
        inheritDate: false, continuation: false,
        itemsStart: /DETALLE DEL CONSUMO/,
        previous: /^SALDO ANTERIOR/, payment: /^SU PAGO/, total: /^TOTAL A PAGAR/,
        ignore: /SALDO PENDIENTE|TOTAL CONSUMOS|^SUBTOTAL|TARJETA \d+ Total Consumos|DEBITOS AUTOMATICOS|^FECHA\s+REFERENCIA|PAGO MINIMO/,
        consolidatedTax: /IMPUESTO|SELLOS|INTERES|\bIVA\b|PERCEP|COMISI|CARGO/,
    },
    {
        format: "CARD_BNA_MC", institution: "Banco de la Nación Argentina",
        detect: (h) => /30-50001091-2/.test(h) && /MASTERCARD|NATIVA/i.test(h),
        brand: (h) => /(MASTERCARD[ A-Z]*|NATIVA[ A-Z]*)/.exec(h)?.[1]?.trim() ?? "Mastercard",
        accountRef: (h) => onlyDigits(/N° de Socio\s+([\d-]+)/.exec(h)?.[1]),
        dates: (_rows, h) => ({
            close: parseCardDate(/Estado de cuenta al\s*:\s*(\S+)/.exec(h)?.[1] ?? ""),
            due: parseCardDate(/Vencimiento actual\s*:\s*(\S+)/.exec(h)?.[1] ?? ""),
        }),
        minAmountX: 300, usdMinX: 420, dateMaxX: 40,
        desc: { lo: 85, hi: 240 }, cuota: { lo: 240, hi: 285 }, coupon: { lo: 285, hi: 330 },
        inheritDate: false, continuation: false,
        itemsStart: /DETALLE DEL MES/,
        previous: /^SALDO ANTERIOR/, payment: /^SU PAGO/, total: /^SALDO ACTUAL/,
        ignore: /SALDO PENDIENTE|TOTAL\s+CONSUMOS|^SUBTOTAL|TOTAL\s+TITULAR|TOTAL\s+ADICIONAL|COMPRAS\s+DEL\s+MES|DEBITOS\s+AUTOMATICOS|CUOTAS\s+DEL\s+MES|PAGO\s+MINIMO/,
        previousFromHead: (h) => {
            const m = /Compras Anteriores:\s*\$?\s*([\d.]*\d,\d{2})\s*U\$S\s*([\d.]*\d,\d{2})/.exec(h);
            const ars = m ? parseMoney(m[1]) : null, usd = m ? parseMoney(m[2]) : null;
            return ars && usd ? { ars, usd } : null;
        },
    },
    {
        format: "CARD_BNA_VISA", institution: "Banco de la Nación Argentina",
        detect: (h) => /CUIT:\s*30\s+50001091\s+2/.test(h) && /VISA/.test(h),
        brand: (h) => /(VISA[ A-Z]*?)(?:\s{2,}|\n)/.exec(h)?.[1]?.trim() ?? "Visa",
        accountRef: (h) => onlyDigits(/N DE CUENTA:\s*(\d+)/.exec(h)?.[1]),
        dates: (_rows, h) => {
            const i = h.search(/CIERRE ACTUAL:/);
            const d = i >= 0 ? datesIn(h.slice(i)) : [];
            return { close: d[0] ?? null, due: d[1] ?? null };
        },
        minAmountX: 400, usdMinX: 480, dateMaxX: 90,
        desc: { lo: 160, hi: 300 }, cuota: { lo: 300, hi: 340 }, coupon: { lo: 115, hi: 160 },
        inheritDate: false, continuation: false,
        itemsStart: /DETALLE DE TRANSACCION/,
        previous: /^SALDO\s+ANTERIOR/, payment: /^SU\s+PAGO/, total: /^SALDO\s+ACTUAL/,
        ignore: /Tarjeta \d+ Total|PAGO\s+MINIMO|SALDO\s+PENDIENTE/,
    },
];

export function detectCardFormat(rows: readonly PdfRow[]): CardFormat | null {
    const head = rows.slice(0, 60).map((r) => r.text).join("\n");
    if (isMpCard(rows)) return "CARD_MP";
    return SPECS.find((s) => s.detect(head))?.format ?? null;
}

// ── Motor ───────────────────────────────────────────────────────────────────

const NOISE_CELL = /^[_─\-=|�\s]+$/;
const TAX_RE = /IMPUESTO|SELLOS|\bIVA\b|PERCEP|DB\.?\s*RG|\bRG\s*\d{4}|INTERES|COMISI[OÓ]N|CARGO\s+(?:POR|DE|GESTI)|IIBB/i;
const INSTALLMENT_RE = /^(\d{1,2})\s*(?:de|\/)\s*(\d{1,2})$/i;
const MAX_LINE_GAP = 14;
const inRange = (x: number, r: Range) => x >= r.lo && x < r.hi;

function kindOf(description: string, installment: CardItem["installment"], ars: Dec, usd: Dec): CardItemKind {
    if (TAX_RE.test(description)) return "TAX";
    if (ars.isNegative() || usd.isNegative()) return "CREDIT";
    return installment ? "INSTALLMENT" : "PURCHASE";
}

/** Lee un resumen de tarjeta. Lanza UnknownCardFormatError si no se reconoce. */
export function parseCardStatement(input: readonly PdfRow[], cardPeriod?: string): ParsedCardStatement {
    const format = detectCardFormat(input);
    if (format === "CARD_MP") return mpCard(input,cardPeriod);
    const spec = SPECS.find((s) => s.format === format);
    if (!spec || !format) throw new UnknownCardFormatError();
    const rows = input
        .map((r) => ({ ...r, cells: r.cells.filter((c) => c.text.trim() !== "" && !NOISE_CELL.test(c.text)) }))
        .filter((r) => r.cells.length > 0)
        .map((r) => ({ ...r, text: r.cells.map((c) => c.text).join("  ") }));
    const head = rows.slice(0, 60).map((r) => r.text).join("\n");
    const { close, due } = spec.dates(rows, head);
    const out: ParsedCardStatement = {
        format, institution: spec.institution, brand: spec.brand(head), accountRef: spec.accountRef(head), closeDate: close, dueDate: due,
        previous: { ars: ZERO, usd: ZERO }, payments: { ars: ZERO, usd: ZERO }, total: { ars: ZERO, usd: ZERO },
        exchangeRate: null, items: [], errors: [], warnings: [],
    };
    let havePrevious = false, haveTotal = false, inItems = false;
    let lastDate: string | null = null;
    let last: { item: CardItem; y: number; page: number } | null = null;
    const consolidated: { description: string; ars: Dec; usd: Dec }[] = [];

    const fromHead = spec.previousFromHead?.(head);
    if (fromHead) { out.previous = fromHead; havePrevious = true; }

    for (const r of rows) {
        const amounts = r.cells.filter((c) => c.x >= spec.minAmountX).map((c) => ({ x: c.x, v: parseMoney(c.text) })).filter((a): a is { x: number; v: Dec } => a.v !== null);
        const pair: Pair = { ars: ZERO, usd: ZERO };
        for (const a of amounts) {
            if (a.x >= spec.usdMinX) pair.usd = pair.usd.plus(a.v);
            else pair.ars = pair.ars.plus(a.v);
        }
        const first = r.cells[0];
        const date = first.x < spec.dateMaxX ? parseCardDate(first.text) : null;
        const labelCells = r.cells.filter((c) => c.x < spec.minAmountX && !(date && c === first));
        const label = labelCells.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim();
        if (spec.ignore.test(label)) continue;
        if (amounts.length > 0) {
            if (spec.previous.test(label)) {
                if (!havePrevious) { out.previous = pair; havePrevious = true; }
                continue;
            }
            if (spec.payment.test(label)) {
                out.payments = { ars: out.payments.ars.plus(pair.ars), usd: out.payments.usd.plus(pair.usd) };
                const tc = /\btc\s*([\d.]*\d,\d+)/i.exec(label);
                if (tc) out.exchangeRate = D(tc[1].replace(/\./g, "").replace(",", "."));
                continue;
            }
            if (spec.total.test(label)) {
                if (!haveTotal) { out.total = pair; haveTotal = true; }
                continue;
            }
        }
        if (!inItems) {
            if (spec.itemsStart.test(r.text)) { inItems = true; continue; }
            if (spec.consolidatedTax && !date && amounts.length > 0 && spec.consolidatedTax.test(label)) consolidated.push({ description: label, ...pair });
            continue;
        }
        if (amounts.length > 0 && (date || (spec.inheritDate && lastDate)) && label !== "") {
            const itemDate: string = date ?? (lastDate as string);
            lastDate = itemDate;
            let installment: CardItem["installment"] = null;
            let coupon: string | null = null;
            const descParts: string[] = [];
            for (const c of labelCells) {
                const inst = INSTALLMENT_RE.exec(c.text.trim());
                if (inst && inRange(c.x, spec.cuota)) { installment = { n: Number(inst[1]), of: Number(inst[2]) }; continue; }
                if (/^cuota$/i.test(c.text.trim()) && c.x >= spec.desc.lo) continue;
                if (inRange(c.x, spec.coupon) && /^[0-9]{3,}[A-Z*]?$/.test(c.text.trim())) { coupon = c.text.trim(); continue; }
                if (inRange(c.x, spec.desc) || c.x >= spec.desc.hi) descParts.push(c.text.trim());
            }
            if (installment && (installment.n < 1 || installment.n > installment.of)) {
                out.warnings.push({ seq: null, page: r.page, message: `Cuota inválida en «${descParts.join(" ")}»: se toma como consumo en un pago.` });
                installment = null;
            }
            const description = descParts.join(" ").replace(/\s+/g, " ").trim().slice(0, 300);
            const item: CardItem = { seq: out.items.length + 1, date: itemDate, description, coupon, installment, ars: pair.ars, usd: pair.usd, kind: kindOf(description, installment, pair.ars, pair.usd), page: r.page };
            out.items.push(item);
            last = { item, y: r.y, page: r.page };
            continue;
        }
        if (date) lastDate = date;
        // Código suelto debajo del consumo (Santander): se agrega a la descripción.
        if (spec.continuation && amounts.length === 0 && !date && last && last.page === r.page && Math.abs(r.y - last.y) <= MAX_LINE_GAP && r.cells.length === 1 && /^[\w*./-]{4,40}$/.test(r.cells[0].text.trim())) {
            last.item.description = `${last.item.description} ${r.cells[0].text.trim()}`.slice(0, 300);
            last.y = r.y;
        }
    }

    // Impuestos del consolidado que no se repiten en el detalle (p. ej. sellos en Galicia).
    for (const t of consolidated) {
        if (out.items.some((i) => i.kind === "TAX" && i.ars.equals(t.ars) && i.usd.equals(t.usd))) continue;
        out.items.push({ seq: out.items.length + 1, date: close ?? lastDate ?? "1970-01-01", description: t.description, coupon: null, installment: null, ars: t.ars, usd: t.usd, kind: "TAX", page: 1 });
    }

    if (!havePrevious) out.errors.push({ seq: null, page: 1, message: "No se encontró el saldo anterior del resumen." });
    if (!haveTotal) out.errors.push({ seq: null, page: 1, message: "No se encontró el total a pagar del resumen." });
    if (!close) out.errors.push({ seq: null, page: 1, message: "No se encontró la fecha de cierre del resumen." });
    if (havePrevious && haveTotal) {
        for (const cur of ["ars", "usd"] as const) {
            const computed = out.previous[cur].plus(out.payments[cur]).plus(out.items.reduce((s, i) => s.plus(i[cur]), ZERO));
            if (!computed.equals(out.total[cur])) {
                const label = cur === "ars" ? "pesos" : "dólares";
                out.errors.push({ seq: null, page: 1, message: `El resumen no cierra en ${label}: saldo anterior ${out.previous[cur].toFixed(2)} + pagos ${out.payments[cur].toFixed(2)} + movimientos ${out.items.reduce((s, i) => s.plus(i[cur]), ZERO).toFixed(2)} = ${computed.toFixed(2)}, pero el total a pagar es ${out.total[cur].toFixed(2)}.` });
            }
        }
    }
    return out;
}
