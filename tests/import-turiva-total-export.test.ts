import { describe, expect, it } from "vitest";
import { D } from "@/lib/decimal";
import { applySelectionChange, restorePreferred } from "@/lib/invoice-form-client";
import type { InvoiceFormState } from "@/lib/invoice-form-client";
import { buildImportPreview, totalDifferenceNeedsReview, totalDifferenceObservation } from "@/lib/libro-iva-import/build";
import { parseLidFile } from "@/lib/libro-iva-import/format";
import { ansiFile, cuit, salesAliquotLine, salesVoucherLine } from "./helpers/libro-iva-synth";
import { importWriteData, type ConfirmPlan } from "@/lib/libro-iva-import/service";
import { exportWaitMs } from "@/lib/arca-sync/browser";

/**
 * Importador (18/12/2026): diferencia de total con observación guardada, alta
 * manual que conserva lo precargado y espera de exportación de ARCA. Datos sintéticos.
 */

describe("diferencia entre el total informado y la suma de componentes", () => {
    it("redacta la observación con ambos importes y la diferencia con signo", () => {
        expect(totalDifferenceObservation(D("8017282.56"), D("8017282.53"))).toBe(
            "Importado con diferencia: el total informado por ARCA es 8017282.56 y la suma de sus componentes 8017282.53 (diferencia 0.03); se guardó la suma de componentes.",
        );
        expect(totalDifferenceObservation(D("100.00"), D("100.05"))).toMatch(/\(diferencia -0\.05\)/);
    });

    it("la fila entra y la observación se guarda como nota del comprobante; sin diferencia no se escribe nota", () => {
        const doc = cuit("2070000003");
        const v = (number: number, total: string) => ({ date: "20261015", code: 1, pos: 3, number, doc, name: "CLIENTE SINTETICO SA", total, aliquotCount: 1 });
        const a = (number: number) => ({ code: 1, pos: 3, number, net: "1000.00", rate: 5, vat: "210.00" });
        const pv = buildImportPreview(
            { category: "SALES", period: { month: 10, year: 2026 }, settings: { creditProrationMode: "NONE", globalCoefficient: null, turivaIncluded: false }, existingKeys: new Set() },
            parseLidFile(ansiFile([salesVoucherLine(v(101, "1210.03")), salesVoucherLine(v(102, "1210.00"))]), "SALES", "VOUCHERS"),
            parseLidFile(ansiFile([salesAliquotLine(a(101)), salesAliquotLine(a(102))]), "SALES", "ALIQUOTS"),
        );
        expect(pv.rows.map((r) => r.status)).toEqual(["OK", "OK"]);
        const plan = { rows: pv.rows.map((r) => ({ key: r.key!, model: r.model!, reimportsDeleted: false, observation: r.observation })) } as unknown as ConfirmPlan;
        const { invoices } = importWriteData(plan, { organizationId: "o", periodId: "p", clientId: "c" }, "u");
        expect(invoices[0].workNote).toBe("Importado con diferencia: el total informado por ARCA es 1210.03 y la suma de sus componentes 1210.00 (diferencia 0.03); se guardó la suma de componentes.");
        expect(String(invoices[0].voucherTotalAmount)).toBe("1210");
        expect("workNote" in invoices[1]).toBe(false);
    });
});

describe("tope de la diferencia de total según el origen", () => {
    it("TXT del Libro IVA Digital y TurIVA: nunca queda pendiente; Mis Comprobantes: hasta $ 1; Portal IVA: sólo si es evidente", () => {
        expect(totalDifferenceNeedsReview("LID_TXT", D("1000000"), D("1"))).toBe(false);
        expect(totalDifferenceNeedsReview(undefined, D("1000000"), D("1"))).toBe(false);
        expect(totalDifferenceNeedsReview("MIS_COMPROBANTES", D("101.00"), D("100.00"))).toBe(false);
        expect(totalDifferenceNeedsReview("MIS_COMPROBANTES", D("101.01"), D("100.00"))).toBe(true);
        // Portal IVA: más de $ 100 y más del 1 % del total.
        expect(totalDifferenceNeedsReview("PORTAL_CSV", D("50100.00"), D("50000.00"))).toBe(false);
        expect(totalDifferenceNeedsReview("PORTAL_CSV", D("500.00"), D("300.00"))).toBe(true);
        expect(totalDifferenceNeedsReview("PORTAL_CSV", D("100000.00"), D("99800.00"))).toBe(false);
        expect(totalDifferenceNeedsReview("PORTAL_CSV", D("100000.00"), D("98000.00"))).toBe(true);
    });
});

describe("alta manual desde una fila pendiente", () => {
    const ctx = { direction: "SALES" as const, clientConditionCode: 1, turivaIncluded: true, period: { month: 11, year: 2026 } };
    const pre: InvoiceFormState = {
        selection: { date: "2026-11-10", counterpartyCondition: null, voucherCode: 195, voucherVariant: null, docType: 99, turivaRelationCode: null, vatRate: "21" },
        fields: { counterpartyName: "Turista", docNumber: "0", pointOfSale: "7", number: "130", netAmount: "320000.00" },
    };

    it("al cambiar de comprobante y volver, recupera la alícuota precargada", () => {
        const step = (state: InvoiceFormState, key: "counterpartyCondition" | "voucherCode", raw: string) =>
            restorePreferred(ctx, applySelectionChange(ctx, state, key, raw).state, pre, key);
        let s = step(pre, "counterpartyCondition", "9");
        expect([s.selection.voucherCode, s.selection.vatRate]).toEqual([195, "21"]);
        s = step(s, "voucherCode", "");
        expect(s.selection.vatRate).toBeNull();
        s = step(s, "voucherCode", "195");
        expect([s.selection.voucherCode, s.selection.vatRate]).toEqual([195, "21"]);
        expect([s.fields.pointOfSale, s.fields.number, s.fields.netAmount]).toEqual(["7", "130", "320000.00"]);
    });

    it("no repone un documento que el comprobante no admite (99 en clase T) ni el valor que el usuario acaba de vaciar", () => {
        const s = restorePreferred(ctx, applySelectionChange(ctx, pre, "counterpartyCondition", "9").state, pre, "counterpartyCondition");
        expect(s.selection.docType).toBeNull();
        expect(s.fields.docNumber).toBe("");
        const cleared = restorePreferred(ctx, applySelectionChange(ctx, s, "vatRate", "").state, pre, "vatRate");
        expect(cleared.selection.vatRate).toBeNull();
    });
});

describe("espera de exportación de ARCA", () => {
    it("espera hasta 3 minutos, sin pasar el plazo de la tarea y nunca menos de 45 s", () => {
        expect(exportWaitMs(0)).toBe(180_000);
        expect(exportWaitMs(0, 10 * 60_000)).toBe(180_000);
        expect(exportWaitMs(0, 115_000)).toBe(100_000);
        expect(exportWaitMs(0, 30_000)).toBe(45_000);
    });
});
