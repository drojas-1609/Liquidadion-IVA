import { describe, it, expect } from "vitest";
import { parseMisRetencionesText } from "@/lib/tax-import/mis-retenciones-text";
import { cuit } from "./helpers/libro-iva-synth";

// Datos FICTICIOS con la forma de «Exportar a Texto» de Mis Retenciones (tabulado, 15 columnas).
const HEADER = ["CUIT Agente Ret./Perc.", "Denominación o Razón Social", "Impuesto", "Descripción Impuesto", "Rgimen", "Descripción Régimen",
    "Fec. Ret./Perc.", "Nro. Certificado", "Desc. Operación", "Imp. Ret./Perc.", "Nro. Comprobante", "Fec. Comprobante", "Desc. Comprobante",
    "Fec. Registración DJ Ag.Ret.", ""].join("\t");
const AGENT = cuit("3071111111");
const line = (desc: string, amount = "1.234,56") => [AGENT, "AGENTE FICTICIO SA", "767", "SICORE", "493", "REG.PER.", "14/10/2026", "123",
    "PERCEPCION", amount, "0000000000000001", "14/10/2026", desc, "11/11/2026", ""].join("\t");
const file = (...ls: string[]) => new TextEncoder().encode([HEADER, ...ls].join("\n") + "\n");

describe("Mis Retenciones – Exportar a Texto: tipo de comprobante y líneas vacías", () => {
    it("FACTURA → 1, ORDEN DE PAGO → 6, OTRO COMPROBANTE → 5 (como el CSV de ARCA); otra descripción queda para revisar", () => {
        const r = parseMisRetencionesText(file(line("FACTURA"), line("ORDEN DE PAGO"), line("OTRO COMPROBANTE"), line("RECIBO")), "PERCEPTIONS")!;
        expect(r.rows.map((x) => [x.status, x.voucherTypeCode])).toEqual([["OK", 1], ["OK", 6], ["OK", 5], ["REVIEW", null]]);
    });
    it("una línea vacía en el medio no se pierde en silencio: queda como error con el motivo", () => {
        const r = parseMisRetencionesText(file(line("FACTURA"), "", line("FACTURA")), "PERCEPTIONS")!;
        expect(r.rows.map((x) => x.status)).toEqual(["OK", "ERROR", "OK"]);
        expect(r.rows[1].messages[0]).toMatch(/Línea vacía/);
    });
});
