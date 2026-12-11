import "server-only";
import * as XLSX from "xlsx";
import { NextResponse } from "next/server";

/** Descarga de un archivo (Excel o PDF) sin caché, con nombre seguro. */
export function fileResponse(bytes: Uint8Array, filename: string, type: "xlsx" | "pdf") {
    const safeName = filename.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 120);
    return new NextResponse(new Uint8Array(bytes), {
        status: 200,
        headers: {
            "Content-Type": type === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="${safeName}"`,
            "Cache-Control": "no-store",
        },
    });
}

/** Libro de Excel de una hoja a partir de filas (los textos que empiezan con «=» van como texto, no fórmula). */
export function xlsxBytes(sheetName: string, rows: (string | number | null)[][], widths: number[]): Uint8Array {
    const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((c) => (typeof c === "string" && /^[=+\-@]/.test(c) ? `'${c}` : c))));
    ws["!cols"] = widths.map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
    return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
}
