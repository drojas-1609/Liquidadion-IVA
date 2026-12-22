import { describe, it, expect } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import { inventoryBookSheets, sumAmounts, type InventoryBookInput } from "@/lib/eecc/inventory-book";
import { renderStatementsPdf, type Sheet, type StatementsPdfMeta } from "@/lib/eecc/statements-pdf";

/** EECC E7b: libro Inventarios y Balances con datos SINTÉTICOS. */
const meta: StatementsPdfMeta = {
    entity: {
        name: "EMPRESA SINTÉTICA S.A.S.", cuit: "30-00000000-0", legalFormLabel: "Sociedad por acciones simplificada",
        address: "Calle Ficticia 123", locality: "Ciudad de Prueba", province: "Santa Cruz", mainActivity: "Servicios de prueba",
        duration: "99 años", statuteRegisteredOn: "2024-01-15", noAmendments: true, lastAmendmentOn: null, lastAmendmentReference: null,
        registryReference: "Tomo X, Folio Y", registryCorrelative: null, controlBody: "Registro de prueba",
        entitySizeLabel: "Entidad pequeña (EP)", standard: "Resolución Técnica N° 54 de la FACPCE", adoptionResolution: "Resolución de prueba N° 1/2024",
    },
    fiscalYear: { number: 2, startDate: "2026-01-01", endDate: "2026-12-31" },
    comparative: null,
    officer: { fullName: "Administradora Sintética", position: "Administradora titular", cuit: "27-11111111-1" },
    auditor: null, reportDate: null, capitalEvents: [],
};
const book: InventoryBookInput = {
    accounts: [
        { code: "1.01.01.01", name: "Caja", amount: "1500.00" },
        { code: "1.01.03.01", name: "Deudores por ventas", amount: "800.50" },
        { code: "2.01.01.01", name: "Proveedores", amount: "-300.50" },
        { code: "3.01.01.01", name: "Capital social", amount: "-2000.00" },
    ],
    counterparties: [
        { account: "1.01.03.01 Deudores por ventas", counterparty: "CLIENTE SINTÉTICO UNO (20700000053)", amount: "700.50" },
        { account: "1.01.03.01 Deudores por ventas", counterparty: "Sin ficha de contraparte", amount: "100.00" },
    ],
    fixedAssets: [{ category: "Rodados", description: "Utilitario sintético", acquisitionDate: "2025-03-01", cost: "900000.00", usefulLifeYears: 5, disposalDate: null }],
    inventory: [],
    investments: [{ kind: "Plazo fijo", description: "Depósito sintético", currency: "ARS", quantity: "1", unitPrice: "1000", exchangeRate: null, total: "1000.00" }],
};
const stmt: Sheet[] = [
    { key: "cover", indexLabel: null, title: "CARÁTULA DE LOS ESTADOS", subtitle: null, landscape: false, footer: "NONE", legend: null, blocks: [] },
    { key: "index", indexLabel: null, title: "ÍNDICE DE LOS ESTADOS", subtitle: null, landscape: false, footer: "NONE", legend: null, blocks: [] },
    { key: "esp", indexLabel: "Estado de situación patrimonial", title: "ESTADO DE SITUACIÓN PATRIMONIAL", subtitle: null, landscape: false, footer: "EECC", legend: null, blocks: [{ kind: "paragraph", text: "Cifras sintéticas" }] },
];

describe("EECC E7b · libro Inventarios y Balances", () => {
    it("suma exacta de importes con signo", () => {
        expect(sumAmounts(["0.10", "0.20", "-0.05"])).toBe("0.25");
        expect(sumAmounts([])).toBe("0.00");
    });

    it("inventario detallado primero y luego los estados, sin su carátula ni su índice", () => {
        const sheets = inventoryBookSheets(book, meta, stmt);
        expect(sheets.map((s) => s.key)).toEqual(["cover", "book-accounts", "book-counterparties", "book-fixed-assets", "book-inventory", "book-investments", "esp"]);
        const accounts = sheets[1].blocks[0];
        if (accounts.kind !== "table") throw new Error("tabla");
        expect(accounts.rows.at(-1)!.cells).toEqual(["", "Totales", "2.300,50", "2.300,50"]);
        expect(accounts.rows[2].cells).toEqual(["2.01.01.01", "Proveedores", "", "300,50"]);
        expect(sheets[4].blocks).toEqual([{ kind: "paragraph", text: "No hay bienes de cambio inventariados al cierre del ejercicio." }]);
        expect(sheets[5].footer).toBe("ADMIN_END");
    });

    it("PDF: folios correlativos desde el indicado, borrador marcado y emitido sin marca", async () => {
        const text = async (bytes: Uint8Array) => (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: false })).text as string[];
        const draft = await text(await renderStatementsPdf(inventoryBookSheets(book, meta, stmt), meta, { draft: true, folioFrom: 41, title: "Libro" }));
        expect(draft.length).toBe(7);
        draft.forEach((t, i) => expect(t).toContain(`Folio ${41 + i}`));
        expect(draft.every((t) => t.includes("BORRADOR"))).toBe(true);
        expect(draft[0]).toContain("LIBRO INVENTARIOS Y BALANCES");
        expect(draft[2]).toContain("Sin ficha de contraparte");
        const final = await text(await renderStatementsPdf(inventoryBookSheets(book, meta, stmt), meta, { draft: false, folioFrom: 1 }));
        expect(final.some((t) => t.includes("BORRADOR"))).toBe(false);
        expect(final[0]).toContain("Folio 1");
    });
});
