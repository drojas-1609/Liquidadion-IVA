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

/** Filas de todas las páginas de un PDF, en orden de lectura. Lanza si no es un PDF legible. */
export async function pdfRows(bytes: Uint8Array): Promise<PdfRow[]> {
    const { getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const out: PdfRow[] = [];
    for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        const items: PdfTextItem[] = [];
        for (const it of content.items as { str?: string; transform?: number[] }[]) {
            if (typeof it.str !== "string" || !it.transform) continue;
            items.push({ x: it.transform[4], y: it.transform[5], text: it.str });
        }
        out.push(...groupRows(p, items));
    }
    return out;
}
