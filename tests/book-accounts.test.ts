import { describe, it, expect } from "vitest";
import { leadingCode, resolvePurchaseAccount } from "@/lib/accounting/book-accounts";
import { chartModelAccounts, isImputableCode } from "@/lib/accounting/chart-models";

const accounts = chartModelAccounts("SERVICES").filter((a) => isImputableCode(a.code)).map((a) => ({ code: a.code, name: a.name, role: a.role ?? null }));
const base = { invoiceText: null, supplierText: null, activities: [], clientRules: [], accounts };

describe("resolvePurchaseAccount", () => {
    it("toma el código del comprobante si es una cuenta del plan", () => {
        expect(leadingCode("5.03.01.04 Alquileres")).toBe("5.03.01.04");
        expect(resolvePurchaseAccount({ ...base, invoiceText: "5.03.01.04 Alquileres" })).toEqual({ code: "5.03.01.04", source: "INVOICE", reason: null });
    });
    it("si la del comprobante no existe, usa la del proveedor y avisa por qué", () => {
        const r = resolvePurchaseAccount({ ...base, invoiceText: "9.99.99 Inexistente", supplierText: "5.03.01.06 Seguros" });
        expect([r.code, r.source]).toEqual(["5.03.01.06", "SUPPLIER"]);
        expect(r.reason).toMatch(/9\.99\.99/);
    });
    it("sin cuentas guardadas usa la regla por actividad de ARCA", () => {
        const r = resolvePurchaseAccount({ ...base, activities: [{ code: "641930", description: "SERVICIOS FINANCIEROS" }] });
        expect([r.code, r.source]).toEqual(["5.04.01.01", "ACTIVITY_RULE"]);
    });
    it("sin nada usa el rol Compras y, si tampoco existe, la cuenta transitoria", () => {
        expect(resolvePurchaseAccount(base)).toMatchObject({ code: "1.05.01.01", source: "ROLE" });
        expect(resolvePurchaseAccount({ ...base, accounts: accounts.filter((a) => a.role !== "PURCHASES") })).toMatchObject({ code: null, source: "SUSPENSE" });
    });
});
