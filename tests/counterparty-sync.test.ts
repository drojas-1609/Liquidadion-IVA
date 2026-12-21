import { describe, it, expect } from "vitest";
import { importCandidates, sameActivities } from "@/lib/counterparty-sync";
import { vatConditionFromArca } from "@/lib/counterparty-input";
import { activityResultOf } from "@/lib/arca-padron/activity-lookup";

describe("importCandidates", () => {
    it("sólo CUIT válidos, uno por documento, con el primer nombre no vacío", () => {
        const out = importCandidates([
            { counterpartyDocType: 80, counterpartyDocNumber: "30711111111", counterpartyName: "", counterpartyVatConditionCode: 1 },
            { counterpartyDocType: 80, counterpartyDocNumber: "30711111111", counterpartyName: " PROVEEDOR SINTETICO SA ", counterpartyVatConditionCode: 1 },
            { counterpartyDocType: 80, counterpartyDocNumber: "30711111112", counterpartyName: "CUIT INVALIDO", counterpartyVatConditionCode: 1 },
            { counterpartyDocType: 96, counterpartyDocNumber: "12345678", counterpartyName: "DNI", counterpartyVatConditionCode: 5 },
            { counterpartyDocType: 99, counterpartyDocNumber: "0", counterpartyName: "CONSUMIDOR FINAL", counterpartyVatConditionCode: 5 },
            { counterpartyDocType: 80, counterpartyDocNumber: "20111111112", counterpartyName: "CLIENTE SINTETICO", counterpartyVatConditionCode: null },
        ]);
        expect(out).toEqual([
            { docNumber: "30711111111", name: "PROVEEDOR SINTETICO SA", vatConditionCode: 1 },
            { docNumber: "20111111112", name: "CLIENTE SINTETICO", vatConditionCode: null },
        ]);
    });
});

describe("sameActivities", () => {
    it("compara códigos sin importar orden ni descripción", () => {
        expect(sameActivities([{ code: "1", description: "a" }, { code: "2", description: "b" }], [{ code: "2", description: "x" }, { code: "1", description: "y" }])).toBe(true);
        expect(sameActivities([{ code: "1", description: "a" }], [{ code: "3", description: "a" }])).toBe(false);
    });
});

describe("activityResultOf", () => {
    it("traduce la respuesta del padrón", () => {
        const person = { name: "HOTEL SINTETICO SA", fiscalAddress: { street: "CALLE 1", locality: "RIO GALLEGOS", provinceName: "SANTA CRUZ" }, taxes: [{ id: "30", description: "IVA", status: "AC" }], monotributoCategory: null, activities: [{ code: "551021", description: "HOTELES", nomenclator: "883", order: 1, period: "201311" }] };
        expect(activityResultOf({ status: "FOUND", cuit: "30-71111111-1", source: "x", consultedAt: "2026-11-30T00:00:00Z", person } as never)).toEqual({ kind: "FOUND", activities: [{ code: "551021", description: "HOTELES", order: 1 }], data: { name: "HOTEL SINTETICO SA", vatConditionCode: 1, address: "CALLE 1", locality: "RIO GALLEGOS", province: "920" } });
        expect(activityResultOf({ status: "NOT_FOUND", cuit: "30-71111111-1" })).toEqual({ kind: "NOT_FOUND" });
        expect(activityResultOf({ status: "NOT_CONFIGURED" })).toEqual({ kind: "STOP", reason: "NOT_CONFIGURED" });
        expect(activityResultOf({ status: "RETRY_LATER", retryAfterSeconds: 5 })).toEqual({ kind: "STOP", reason: "UNAVAILABLE" });
        expect(activityResultOf({ status: "ERROR", code: "AUTH" })).toEqual({ kind: "STOP", reason: "UNAVAILABLE" });
        expect(activityResultOf({ status: "ERROR", code: "TIMEOUT" })).toEqual({ kind: "ERROR" });
    });
});

describe("vatConditionFromArca", () => {
    const of = (taxes: [string, string | null][], monotributoCategory: string | null = null) => vatConditionFromArca({ taxes: taxes.map(([id, status]) => ({ id, status })), monotributoCategory });
    it("casos inequívocos", () => {
        expect(of([["11", "AC"], ["30", "AC"]])).toBe(1);
        expect(of([["32", "AC"]])).toBe(4);
        expect(of([["30", "EX"]])).toBe(4);
        expect(of([["20", "AC"]], "B LOCACIONES DE SERVICIO")).toBe(6);
        expect(of([["20", "AC"]], "A MONOTRIBUTO SOCIAL VENTAS")).toBe(13);
        expect(of([["20", "AC"]], "B TRABAJADOR PROMOVIDO")).toBe(16);
    });
    it("no decide si falta o se contradice la información", () => {
        expect(of([])).toBeNull();
        expect(of([["30", null]])).toBeNull();
        expect(of([["30", "NA"]])).toBeNull();
        expect(of([["20", "AC"]])).toBeNull();
        expect(of([["20", "AC"], ["30", "AC"]], "B")).toBeNull();
    });
});
