import { describe, it, expect } from "vitest";
import { accountConcept, activityConcept, autoPurchaseConcept, autoSaleClassification, type AutoContext, type PurchaseAutoContext, type PurchaseToClassify, type SaleToClassify } from "@/lib/vat-export/auto-classification";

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
        expect(autoSaleClassification(sale({ voucherCode: 6, counterpartyDocType: 96, counterpartyDocNumber: "20000000" }), ctx()).buyerType).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
        expect(autoSaleClassification(sale({ voucherCode: 6, counterpartyDocType: 99, counterpartyDocNumber: "0" }), ctx()).buyerType).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
        expect(autoSaleClassification(sale(), ctx()).buyerType).toBeUndefined();
    });

    it("exportaciones y comprobantes del modelo anterior no se clasifican", () => {
        expect(autoSaleClassification(sale({ voucherCode: 19 }), ctx())).toEqual({});
        expect(autoSaleClassification(sale({ voucherCode: null }), ctx())).toEqual({});
    });
});

describe("concepto del crédito fiscal automático (compras)", () => {
    // Datos sintéticos: CUIT de ejemplo y cuentas inventadas.
    const buy = (over: Partial<PurchaseToClassify> = {}): PurchaseToClassify => ({
        voucherCode: 1, counterpartyDocType: 80, counterpartyDocNumber: "30000000007", purchaseCreditConcept: null, purchaseAccount: null, ...over,
    });
    const pctx = (over: Partial<PurchaseAutoContext> = {}): PurchaseAutoContext => ({
        conceptByCounterparty: new Map(), supplierAccount: new Map(), conceptByAccountCode: new Map([["5.1", "LEASES"], ["1.4", "CAPITAL_GOODS"]]), activitiesByCounterparty: new Map(), ...over,
    });

    it("el concepto anterior del proveedor manda sobre la cuenta", () => {
        const c = pctx({ conceptByCounterparty: new Map([["80:30000000007", "SERVICES"]]) });
        expect(autoPurchaseConcept(buy({ purchaseAccount: "5.1 Alquileres" }), c)).toBe("SERVICES");
    });

    it("sin historial: la cuenta del comprobante y, si no tiene, la de la ficha del proveedor", () => {
        expect(autoPurchaseConcept(buy({ purchaseAccount: "1.4 Rodados" }), pctx())).toBe("CAPITAL_GOODS");
        expect(autoPurchaseConcept(buy(), pctx({ supplierAccount: new Map([["30000000007", "5.1 Alquileres"]]) }))).toBe("LEASES");
        expect(autoPurchaseConcept(buy({ purchaseAccount: "9.9 Gastos generales" }), pctx())).toBeUndefined();
    });

    it("lo clasificado a mano y los comprobantes del modelo anterior no se tocan", () => {
        const c = pctx({ conceptByCounterparty: new Map([["80:30000000007", "SERVICES"]]) });
        expect(autoPurchaseConcept(buy({ purchaseCreditConcept: "GOODS" }), c)).toBeUndefined();
        expect(autoPurchaseConcept(buy({ voucherCode: null }), c)).toBeUndefined();
    });

    it("actividades de ARCA del proveedor: manda la principal, después del historial y la cuenta", () => {
        expect(activityConcept(["791100", "492120"])).toBe("SERVICES");
        expect(activityConcept(["471110"])).toBe("GOODS");
        expect(activityConcept(["681098", "773090"])).toBe("LEASES");
        expect(activityConcept(["452990"])).toBe("SERVICES");
        expect(activityConcept(["471110", "791100"])).toBe("GOODS"); // mixto: la principal
        expect(activityConcept(["105030", "561030", "472190"])).toBe("GOODS"); // fabrica y expende helados
        expect(activityConcept(["451110", "452990"])).toBeUndefined(); // principal sin concepto: queda para el estudio
        for (const c of ["451110", "465100", "410011", "461099", "774000"]) expect(activityConcept([c])).toBeUndefined();
        expect(activityConcept([])).toBeUndefined();
        const acts = new Map([["80:30000000007", ["791100"]]]);
        expect(autoPurchaseConcept(buy(), pctx({ activitiesByCounterparty: acts }))).toBe("SERVICES");
        expect(autoPurchaseConcept(buy({ purchaseAccount: "5.1 Alquileres" }), pctx({ activitiesByCounterparty: acts }))).toBe("LEASES");
    });

    it("la exposición de la cuenta: bienes de uso, bienes de cambio y sólo naturalezas inequívocas", () => {
        expect(accountConcept({ eeccEspGroup: "FIXED_ASSETS", eeccExpenseNature: null })).toBe("CAPITAL_GOODS");
        expect(accountConcept({ eeccEspGroup: "INVENTORIES", eeccExpenseNature: null })).toBe("GOODS");
        expect(accountConcept({ eeccEspGroup: null, eeccExpenseNature: "RENT" })).toBe("LEASES");
        expect(accountConcept({ eeccEspGroup: null, eeccExpenseNature: "FEES" })).toBe("SERVICES");
        expect(accountConcept({ eeccEspGroup: null, eeccExpenseNature: "GENERAL" })).toBeUndefined();
    });
});

describe("la letra del comprobante manda sobre el tipo de sujeto (rechazo de ARCA del 21/12/2026)", () => {
    it("Factura A: nunca toma consumidor final del historial; se corrige con la ficha; sin datos queda para el estudio", () => {
        const cf = new Map([["80:30000000007", { buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" as const }]]);
        expect(autoSaleClassification(sale(), ctx({ byCounterparty: cf })).buyerType).toBeUndefined();
        const done = { activityCode: "602000", saleOperationType: "GOODS_SERVICES" as const, buyerType: "CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO" as const };
        expect(autoSaleClassification(sale(done), ctx({ fichaCondition: new Map([["80:30000000007", 6]]) }))).toEqual({ buyerType: "MONOTRIBUTO" });
        expect(autoSaleClassification(sale(done), ctx())).toEqual({});
        expect(autoSaleClassification(sale({ voucherCode: 6, counterpartyDocType: 96, counterpartyDocNumber: "20000000" }), ctx({ byCounterparty: cf })).buyerType).toBe("CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO");
    });
});
