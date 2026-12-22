import { describe, expect, it } from "vitest";
import { clientInvoiceQuery, parseClientInvoiceFilters, parseMonth } from "@/lib/client-invoice-filters";

describe("módulo Comprobantes — filtros de la URL", () => {
    it("por defecto: ventas, sin filtros", () => {
        expect(parseClientInvoiceFilters(undefined)).toEqual({ category: "SALES", from: null, to: null, voucherCode: null, source: null, query: "" });
    });
    it("lee libro, meses, tipo, origen y búsqueda; invierte un rango al revés", () => {
        const f = parseClientInvoiceFilters({ libro: "compras", desde: "2026-10", hasta: "2026-01", tipo: "81", origen: "importado", q: "  banco  " });
        expect(f).toEqual({ category: "PURCHASES", from: 202601, to: 202610, voucherCode: 81, source: "IMPORT", query: "banco" });
        expect(clientInvoiceQuery(f, { page: "2" })).toBe("libro=compras&desde=2026-01&hasta=2026-10&tipo=81&origen=importado&q=banco&page=2");
    });
    it("valores inválidos: sin filtro (no se adivina)", () => {
        expect(parseMonth("2026-13")).toBeNull();
        expect(parseMonth("10/2026")).toBeNull();
        const f = parseClientInvoiceFilters({ libro: "otro", tipo: "0", origen: "x", desde: ["2026-02", "2026-03"] });
        expect(f).toMatchObject({ category: "SALES", voucherCode: null, source: null, from: 202602 });
    });
});
