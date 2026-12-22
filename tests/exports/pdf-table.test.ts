import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { extractText, getDocumentProxy } from "unpdf";
import { money, renderTablePdf, type PdfRow } from "@/lib/exports/pdf-table";

const D = (v: string) => new Prisma.Decimal(v);

describe("money", () => {
    it("formato argentino", () => {
        expect([money(D("1234567.8")), money(D("0")), money(D("-15.5")), money(D("999"))]).toEqual(["1.234.567,80", "0,00", "-15,50", "999,00"]);
    });
});

describe("renderTablePdf", () => {
    it("libro diario sintético: varias hojas con transporte y totales que cierran", async () => {
        const rows: PdfRow[] = [];
        for (let n = 1; n <= 120; n++) {
            rows.push({ cells: [`N° ${n}`, `31/10/2026 · Asiento sintético ${n} con ñandú y acentuación`, "", ""], bold: true, rule: true });
            rows.push({ cells: ["1.01.01.01", "Caja", money(D("100.25")), ""], debit: D("100.25"), credit: D("0") });
            rows.push({ cells: ["4.01.01.01", "Ventas", "", money(D("100.25"))], debit: D("0"), credit: D("100.25"), indent: 16 });
        }
        const bytes = await renderTablePdf({ title: "Libro diario", subtitle: "CLIENTE SINTÉTICO · CUIT 20700000010 · Ejercicio 2026", columns: [{ header: "Código", width: 62 }, { header: "Asiento · Cuenta", width: 300 }, { header: "Debe", width: 80, align: "right" }, { header: "Haber", width: 80, align: "right" }], rows, transport: { debitCol: 2, creditCol: 3 }, footer: "Prueba" });
        if (process.env.PDF_SAMPLE_OUT) writeFileSync(process.env.PDF_SAMPLE_OUT, bytes);
        const pdf = await getDocumentProxy(new Uint8Array(bytes));
        expect(pdf.numPages).toBeGreaterThan(3);
        const { text } = await extractText(pdf, { mergePages: false });
        const pages = text as string[];
        expect(pages[0]).toContain(`Hoja 1 de ${pdf.numPages}`);
        expect(pages[0]).toContain("A transportar");
        expect(pages[1]).toContain("Transporte");
        expect(pages[0]).toContain("ñandú");
        expect(pages.at(-1)).toContain("Totales");
        expect(pages.at(-1)).toContain("12.030,00"); // 120 × 100,25
    });
});
