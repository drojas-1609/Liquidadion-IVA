import { describe, it, expect } from "vitest";
import { parsePortalDownload } from "@/lib/libro-iva-import/portal-csv";
import { buildImportPreview, type PreviewContext } from "@/lib/libro-iva-import/build";
import { loadRecord, parsePendingEdits, pendingRowsOf, rebuildPendingRow, storeRecord } from "@/lib/libro-iva-import/pending";
import { parsePendingRequest } from "@/lib/libro-iva-import/pending-request";
import { cuit, portalCsv, type SynthPortalRow } from "./helpers/libro-iva-synth";

// Datos SINTÉTICOS (módulo Comprobantes, A2: pendientes de importación).
const SELLER = cuit("3072222222");
const row = (over: Partial<SynthPortalRow>): SynthPortalRow => ({
    date: "2026-10-15", code: 1, pos: 7, number: 100, doc: SELLER, name: "PROVEEDOR SINTETICO SA", total: "1210.00", computableCredit: "210.00", rates: { "21": ["1000.00", "210.00"] }, ...over,
});
const ctx: PreviewContext = {
    category: "PURCHASES", period: { month: 10, year: 2026 }, settings: { creditProrationMode: "NONE", globalCoefficient: null, turivaIncluded: false },
    existingKeys: new Set(), source: "PORTAL_CSV",
};
const preview = (rows: SynthPortalRow[]) => {
    const p = parsePortalDownload(portalCsv("PURCHASES", rows), "PURCHASES");
    return buildImportPreview(ctx, p.vouchers, p.aliquots, { fileErrors: p.fileErrors });
};

describe("pendientes de importación: qué se guarda", () => {
    it("sólo las filas ERROR/REVIEW con registro y clave, con sus importes exactos", () => {
        const p = preview([row({}), row({ number: 101, rates: { "21": ["1000.00", "215.00"] }, total: "1215.00", computableCredit: "215.00" })]);
        expect(p.rows.map((r) => r.status)).toEqual(["OK", "REVIEW"]);
        const pending = pendingRowsOf(p.rows, "PURCHASES", "PORTAL_CSV", false);
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({ status: "REVIEW", number: 101, source: "PORTAL_CSV" });
        expect(JSON.parse(JSON.stringify(pending[0].aliquotRecords))[0].values.vat).toEqual({ $d: "215" });
        // Ida y vuelta sin perder precisión.
        const back = loadRecord(JSON.parse(JSON.stringify(storeRecord(p.rows[1].raw!.voucher))));
        expect(String(back.values.total)).toBe("1215");
    });
});

describe("pendientes de importación: corregir en la fila", () => {
    const bad = row({ number: 101, rates: { "21": ["1000.00", "215.00"] }, total: "1215.00", computableCredit: "215.00" });
    const stored = () => {
        const [p] = pendingRowsOf(preview([bad]).rows, "PURCHASES", "PORTAL_CSV", false);
        return JSON.parse(JSON.stringify(p));
    };
    it("con el IVA corregido queda OK y con el mismo motor de la importación", () => {
        const s = stored();
        expect(rebuildPendingRow(ctx, s, {}).status).toBe("REVIEW");
        const fixed = rebuildPendingRow(ctx, s, { aliquots: { "0": { vat: "210.00" } }, voucher: { total: "1210.00", computableCredit: "210.00" } });
        expect(fixed.status).toBe("OK");
        expect(fixed.model!.totalVatAmount.toFixed(2)).toBe("210.00");
    });
    it("si el comprobante ya se cargó por otra vía, queda como ya cargado", () => {
        const s = stored();
        const fixed = rebuildPendingRow(ctx, s, { aliquots: { "0": { vat: "210.00" } }, voucher: { total: "1210.00", computableCredit: "210.00" } });
        const again = rebuildPendingRow({ ...ctx, existingKeys: new Set([fixed.key!]) }, s, { aliquots: { "0": { vat: "210.00" } }, voucher: { total: "1210.00", computableCredit: "210.00" } });
        expect(again.status).toBe("DUPLICATE");
    });
});

describe("pendientes de importación: validación del pedido", () => {
    it("ediciones: sólo campos conocidos, importes con punto y fecha real", () => {
        expect(parsePendingEdits({ voucher: { total: "1.234,50" } }, 1)).toMatchObject({ ok: false, field: "edits.voucher.total" });
        expect(parsePendingEdits({ voucher: { date: "20260231" } }, 1)).toMatchObject({ ok: false, field: "edits.voucher.date" });
        expect(parsePendingEdits({ voucher: { cuit: "1" } }, 1)).toMatchObject({ ok: false });
        expect(parsePendingEdits({ aliquots: { "1": { net: "10" } } }, 1)).toMatchObject({ ok: false, field: "edits.aliquots.1" });
        expect(parsePendingEdits({ voucher: { date: "20261015", total: "-12.5" }, aliquots: { "0": { rateCode: "5" } } }, 1)).toMatchObject({ ok: true });
    });
    it("descartar exige motivo; confirmar exige el token de la fila", () => {
        expect(parsePendingRequest({ action: "discard", reason: " ", expectedUpdatedAt: "x" }, 0)).toMatchObject({ ok: false, field: "reason" });
        expect(parsePendingRequest({ action: "confirm" }, 0)).toMatchObject({ ok: false, field: "expectedUpdatedAt" });
        expect(parsePendingRequest({ action: "check" }, 0)).toMatchObject({ ok: true });
        expect(parsePendingRequest({ action: "check", corrections: { lineAmounts: { "1": { total: "1.00" } } } }, 0)).toMatchObject({ ok: false });
    });
});
