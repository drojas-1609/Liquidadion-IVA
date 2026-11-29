/**
 * Filas de texto de un extracto en PDF conservando la posición horizontal de
 * cada celda: los formatos de banco distinguen débito, crédito y saldo por
 * columna, y el texto plano las mezcla.
 *
 * `groupRows` es pura (se prueba con datos sintéticos); `pdfRows` usa unpdf y
 * sólo corre en el servidor (o en el navegador, si hiciera falta por tiempo).
 */

export interface PdfCell {
    x: number;
    text: string;
}

export interface PdfRow {
    page: number;
    y: number;
    cells: PdfCell[];
    /** Texto de la fila, celdas separadas por dos espacios. */
    text: string;
}

export interface PdfTextItem {
    x: number;
    y: number;
    text: string;
}

/** Tolerancia vertical (puntos PDF) para considerar dos textos en la misma fila. */
const Y_TOLERANCE = 2;

/**
 * Agrupa los textos de UNA página en filas (de arriba hacia abajo) y ordena
 * las celdas de izquierda a derecha.
 */
export function groupRows(page: number, items: readonly PdfTextItem[]): PdfRow[] {
    const sorted = items.filter((i) => i.text.trim() !== "").sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: { y: number; items: PdfTextItem[] }[] = [];
    for (const it of sorted) {
        const row = rows.find((r) => Math.abs(r.y - it.y) <= Y_TOLERANCE);
        if (row) row.items.push(it);
        else rows.push({ y: it.y, items: [it] });
    }
    return rows
        .sort((a, b) => b.y - a.y)
        .map((r) => {
            const cells: PdfCell[] = r.items
                .sort((a, b) => a.x - b.x)
                .map((it) => ({ x: Math.round(it.x * 10) / 10, text: it.text.replace(/\s+/g, " ").trim() }));
            return { page, y: Math.round(r.y), cells, text: cells.map((c) => c.text).join("  ") };
        });
}

/** Límites de lectura: un extracto mensual real ronda 120 páginas y ~20.000 textos. */
export const PDF_LIMITS = { maxPages: 250, maxItems: 400_000, maxMs: 15_000 } as const;

export class PdfLimitError extends Error {}

/** ¿Empieza como un PDF? (`%PDF-` en los primeros bytes). */
export function looksLikePdf(bytes: Uint8Array): boolean {
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
    return head.includes("%PDF-");
}

/**
 * Filas de todas las páginas de un PDF, en orden de lectura. Lanza si no es un
 * PDF legible o si supera los límites de páginas, textos o tiempo (PdfLimitError).
 */
export async function pdfRows(bytes: Uint8Array): Promise<PdfRow[]> {
    if (!looksLikePdf(bytes)) throw new Error("no es un PDF");
    const { getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const started = Date.now();
    try {
        if (pdf.numPages > PDF_LIMITS.maxPages) throw new PdfLimitError(`El PDF tiene ${pdf.numPages} páginas (máximo ${PDF_LIMITS.maxPages}).`);
        const out: PdfRow[] = [];
        let total = 0;
        for (let p = 1; p <= pdf.numPages; p++) {
            if (Date.now() - started > PDF_LIMITS.maxMs) throw new PdfLimitError("El PDF tarda demasiado en leerse.");
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            const items: PdfTextItem[] = [];
            for (const it of content.items as { str?: string; transform?: number[] }[]) {
                if (typeof it.str !== "string" || !it.transform) continue;
                items.push({ x: it.transform[4], y: it.transform[5], text: it.str });
            }
            total += items.length;
            if (total > PDF_LIMITS.maxItems) throw new PdfLimitError("El PDF tiene demasiado texto para ser un extracto.");
            out.push(...groupRows(p, items));
        }
        return out;
    } finally {
        await pdf.cleanup().catch(() => undefined);
    }
}
