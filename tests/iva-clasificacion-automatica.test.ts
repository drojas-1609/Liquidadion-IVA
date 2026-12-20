import { describe, it, expect } from "vitest";
import { autoSaleClassification, type AutoContext, type SaleToClassify } from "@/lib/vat-export/auto-classification";

// Datos sintéticos: ninguna contraparte ni actividad corresponde a un cliente real.
const sale = (over: Partial<SaleToClassify> = {}): SaleToClassify => ({
    id: "i1", pointOfSale: 10, voucherCode: 1, counterpartyDocType: 80, counterpartyDocNumber: "30000000007",
    counterpartyVatConditionCode: null, activityCode: null, saleOperationType: null, buyerType: null, ...over,
});
const ctx = (over: Partial<AutoContext> = {}): AutoContext => ({
    arcaActivities: ["602000"], posActivity: new Map(), principal: null, byCounterparty: new Map(),
    opTypeByActivity: new Map(), fichaCondition: new Map(), ...over,
});

describe("clasificación automática de ventas", () => {
    it("una sola actividad ARCA: se asigna; tipo de operación de la actividad; sujeto de la ficha", () => {
        const c = ctx({ opTypeByActivity: new Map([["602000", "GOODS_SERVICES"]]), fichaCondition: new Map([["80:30000000007", 1]]) });
        expect(autoSaleClassification(sale(), c)).toEqual({ activityCode: "602000", saleOperationType: "GOODS_SERVICES", buyerType: "RESPONSABLE_INSCRIPTO" });
    });

    it("varias actividades: punto de venta, después la contraparte, después la principal; nunca un código fuera del nomenclador ARCA", () => {
        const two = { arcaActivities: ["602000", "620100"] };
        expect(autoSaleClassification(sale(), ctx({ ...two, posActivity: new Map([[10, "620100"]]) })).activityCode).toBe("620100");
        expect(autoSaleClassification(sale(), ctx({ ...two, byCounterparty: new Map([["80:30000000007", { activityCode: "602000" }]]) })).activityCode).toBe("602000");
        expect(autoSaleClassification(sale(), ctx({ ...two, principal: "620100" })).activityCode).toBe("620100");
        expect(autoSaleClassification(sale(), ctx({ ...two, posActivity: new Map([[10, "9999"]]) })).activityCode).toBeUndefined();
    });

    it("la clasificación anterior de la contraparte manda sobre la de la actividad", () => {
        const c = ctx({ opTypeByActivity: new Map([["602000", "GOODS_SERVICES"]]), byCounterparty: new Map([["80:30000000007", { saleOperationType: "CAPITAL_GOODS", buyerType: "MONOTRIBUTO" }]]) });
        expect(autoSaleClassification(sale(), c)).toEqual({ activityCode: "602000", saleOperationType: "CAPITAL_GOODS", buyerType: "MONOTRIBUTO" });
    });

    it("lo clasificado a mano no se toca", () => {
        const s = sale({ activityCode: "620100", saleOperationType: "CAPITAL_GOODS", buyerType: "MONOTRIBUTO" });
        expect(autoSaleClassification(s, ctx({ fichaCondition: new Map([["80:30000000007", 1]]) }))).toEqual({});
    });

    it("sujeto: si la condición del comprobante ya lo deriva, queda derivado; DNI o sin identificar es consumidor final", () => {
        expect(autoSaleClassification(sale({ counterpartyVatConditionCode: 6 }), ctx()).buyerType).toBeUndefined();
        expect(autoSaleClassification(sale({ counterpartyDocType: 96, counterpartyDocNumber: "20000000" }), ctx()).buyerType).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
        expect(autoSaleClassification(sale({ counterpartyDocType: 99, counterpartyDocNumber: "0" }), ctx()).buyerType).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
        expect(autoSaleClassification(sale(), ctx()).buyerType).toBeUndefined();
    });

    it("exportaciones y comprobantes del modelo anterior no se clasifican", () => {
        expect(autoSaleClassification(sale({ voucherCode: 19 }), ctx())).toEqual({});
        expect(autoSaleClassification(sale({ voucherCode: null }), ctx())).toEqual({});
    });
});
