import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { Prisma } from "@prisma/client";
import { ZERO } from "../decimal";

/**
 * Tabla paginada en PDF (A4) para exportaciones contables: encabezado en cada
 * hoja (título, razón social y CUIT, período, «Hoja N de M»), columnas con
 * ancho fijo y, si se pide, TRANSPORTE de los totales de Debe y Haber entre
 * hojas (libros rubricados). Fuente Helvetica (WinAnsi: castellano completo).
 */
type Dec = Prisma.Decimal;
export interface PdfColumn { header: string; width: number; align?: "left" | "right" }
export interface PdfRow {
    cells: string[];
    bold?: boolean;
    /** Importes que suman al transporte (en las columnas de Debe y Haber). */
    debit?: Dec | null;
    credit?: Dec | null;
    /** Línea de separación arriba de la fila (p. ej. al empezar un asiento). */
    rule?: boolean;
    indent?: number;
    /** Columnas a las que se aplica `indent` (por defecto, código y nombre: 0 y 1). */
    indentCols?: readonly number[];
}
export interface PdfTableInput {
    title: string;
    subtitle: string;
    columns: PdfColumn[];
    rows: PdfRow[];
    landscape?: boolean;
    /** Índices de las columnas de Debe y Haber: activa «Transporte» al pie y al inicio de cada hoja. */
    transport?: { debitCol: number; creditCol: number };
    footer?: string;
}

/** «1234567.8» → «1.234.567,80» (formato argentino). */
export function money(d: Dec): string {
    const [int, frac] = d.abs().toFixed(2).split(".");
    return `${d.isNegative() ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${frac}`;
}
export const fmtMoney = (d: Dec | null | undefined) => (!d || d.isZero() ? "" : money(d));

/** Texto que la fuente puede codificar (los caracteres fuera de WinAnsi se reemplazan). */
function safe(font: PDFFont, text: string): string {
    let out = "";
    for (const ch of text.normalize("NFC")) {
        try { font.encodeText(ch); out += ch; } catch { out += ch === "≠" ? "<>" : "?"; }
    }
    return out;
}

function fit(font: PDFFont, text: string, size: number, width: number): string {
    if (font.widthOfTextAtSize(text, size) <= width) return text;
    let t = text;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > width) t = t.slice(0, -1);
    return `${t}…`;
}

export async function renderTablePdf(input: PdfTableInput): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.setTitle(input.title);
    doc.setCreator("Dero Company Gestión");
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const [W, H] = input.landscape ? [842, 595] : [595, 842];
    const margin = 36, size = 7.5, lineH = 11, headerH = 58, footerH = 30;
    const totalWidth = input.columns.reduce((s, c) => s + c.width, 0);
    const scale = (W - 2 * margin) / totalWidth;
    const cols = input.columns.map((c) => ({ ...c, width: c.width * scale }));
    const xs = cols.reduce<number[]>((acc, c, i) => [...acc, i === 0 ? margin : acc[i - 1] + cols[i - 1].width], []);
    const pages: PDFPage[] = [];
    let page!: PDFPage;
    let y = 0;
    let tDebit: Dec | null = null, tCredit: Dec | null = null;

    const text = (p: PDFPage, s: string, x: number, yy: number, f: PDFFont, sz: number, width: number, align: "left" | "right" = "left") => {
        const t = fit(f, safe(f, s), sz, width - 4);
        const tx = align === "right" ? x + width - 2 - f.widthOfTextAtSize(t, sz) : x + 2;
        p.drawText(t, { x: tx, y: yy, size: sz, font: f, color: rgb(0, 0, 0) });
    };
    const drawCells = (cells: string[], f: PDFFont, indent = 0, indentCols: readonly number[] = [0, 1]) => {
        cells.forEach((c, i) => {
            const dx = indentCols.includes(i) ? indent : 0;
            text(page, c, xs[i] + dx, y, f, size, cols[i].width - dx, cols[i].align ?? "left");
        });
    };
    const transportRow = (label: string) => {
        if (!input.transport || tDebit === null || tCredit === null) return;
        const cells = cols.map(() => "");
        cells[0] = label;
        cells[input.transport.debitCol] = money(tDebit);
        cells[input.transport.creditCol] = money(tCredit);
        drawCells(cells, bold);
        y -= lineH;
    };
    const newPage = () => {
        if (page) { transportRow("A transportar"); }
        page = doc.addPage([W, H]);
        pages.push(page);
        y = H - margin;
        page.drawText(safe(bold, input.title), { x: margin, y, size: 11, font: bold });
        y -= 14;
        page.drawText(fit(font, safe(font, input.subtitle), 8.5, W - 2 * margin), { x: margin, y, size: 8.5, font });
        y = H - margin - headerH + 16;
        drawCells(cols.map((c) => c.header), bold);
        y -= 4;
        page.drawLine({ start: { x: margin, y }, end: { x: W - margin, y }, thickness: 0.6 });
        y -= lineH - 2;
        if (pages.length > 1) transportRow("Transporte");
    };
    if (input.transport) { tDebit = ZERO; tCredit = ZERO; }
    newPage();
    for (const r of input.rows) {
        if (y < margin + footerH + lineH * (input.transport ? 2 : 1)) newPage();
        if (r.rule) { page.drawLine({ start: { x: margin, y: y + lineH - 2 }, end: { x: W - margin, y: y + lineH - 2 }, thickness: 0.3, color: rgb(0.6, 0.6, 0.6) }); }
        drawCells(r.cells, r.bold ? bold : font, r.indent ?? 0, r.indentCols);
        if (input.transport && tDebit && tCredit) {
            if (r.debit) tDebit = tDebit.plus(r.debit);
            if (r.credit) tCredit = tCredit.plus(r.credit);
        }
        y -= lineH;
    }
    if (input.transport) { y -= 2; transportRow("Totales"); }
    pages.forEach((p, i) => {
        const label = `Hoja ${i + 1} de ${pages.length}`;
        p.drawText(label, { x: W - margin - font.widthOfTextAtSize(label, 8), y: margin - 14, size: 8, font });
        if (input.footer) p.drawText(fit(font, safe(font, input.footer), 8, W - 2 * margin - 80), { x: margin, y: margin - 14, size: 8, font });
    });
    return doc.save();
}
