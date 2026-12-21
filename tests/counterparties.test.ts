import { describe, expect, it } from "vitest";
import { parseCounterpartyInput, provinceFromArcaName } from "@/lib/counterparty-input";
import { listCounterparties, type CounterpartyFilters } from "@/lib/counterparties";
import { cuit } from "./helpers/libro-iva-synth";

const PROV = cuit("3071111111").replace(/-/g, "");

// Datos SINTÉTICOS (módulo Comprobantes: proveedores y clientes).
const base = { category: "PURCHASES", docType: 80, docNumber: "30711111119", name: "  Proveedor   Uno SA ", vatConditionCode: 1 };

describe("ficha de proveedor o cliente — validación", () => {
    it("normaliza el nombre y acepta condición de la tabla oficial o sin informar", () => {
        expect(parseCounterpartyInput(base)).toMatchObject({ ok: true, data: { name: "Proveedor Uno SA", vatConditionCode: 1, applyToInvoices: false, expectedUpdatedAt: null } });
        expect(parseCounterpartyInput({ ...base, vatConditionCode: null, applyToInvoices: true })).toMatchObject({ ok: true, data: { vatConditionCode: null, applyToInvoices: true } });
    });
    it("ficha completa: contacto, provincia, vencimiento, cuentas, IIBB y datos de retenciones", () => {
        const ok = parseCounterpartyInput({
            ...base, address: " San Martín  158 ", province: "904", locality: "Córdoba", email: "pagos@proveedor.test", dueDays: 30,
            contraAccountCode: "2.01.01.01", purchaseAccount: "Gastos bancarios", iibb: { activityCode: "", mode: "SINGLE" },
            withholdings: { gananciasRetention: "Régimen 116", sussRetention: "  " },
        });
        expect(ok).toMatchObject({ ok: true, data: { address: "San Martín 158", province: "904", dueDays: 30, purchaseAccount: "Gastos bancarios", withholdings: { gananciasRetention: "Régimen 116" } } });
        expect(parseCounterpartyInput({ ...base, province: "925" })).toMatchObject({ ok: false, field: "province" });
        expect(parseCounterpartyInput({ ...base, email: "no-es-mail" })).toMatchObject({ ok: false, field: "email" });
        expect(parseCounterpartyInput({ ...base, dueDays: 400 })).toMatchObject({ ok: false, field: "dueDays" });
        expect(parseCounterpartyInput({ ...base, category: "SALES", purchaseAccount: "x" })).toMatchObject({ ok: false, field: "purchaseAccount" });
        expect(parseCounterpartyInput({ ...base, iibb: { activityCode: "1", mode: "BY_VAT_RATE" } })).toMatchObject({ ok: false, field: "iibb" });
    });
    it("provincia de la constancia de ARCA", () => {
        expect([provinceFromArcaName("CORDOBA"), provinceFromArcaName("CAPITAL FEDERAL"), provinceFromArcaName("TIERRA DEL FUEGO"), provinceFromArcaName("OTRA")]).toEqual(["904", "901", "923", null]);
    });
    it("rechaza condición fuera de la tabla, documento inválido, nombre vacío y campos de más", () => {
        expect(parseCounterpartyInput({ ...base, vatConditionCode: 2 })).toMatchObject({ ok: false, field: "vatConditionCode" });
        expect(parseCounterpartyInput({ ...base, docNumber: "30-71111111-9" })).toMatchObject({ ok: false, field: "docNumber" });
        expect(parseCounterpartyInput({ ...base, name: "  " })).toMatchObject({ ok: false, field: "name" });
        expect(parseCounterpartyInput({ ...base, cuit: "x" })).toMatchObject({ ok: false, field: "cuit" });
    });
});

describe("listado de proveedores", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const db = {
        invoice: {
            groupBy: async ({ by }: { by: string[] }) => by.includes("counterpartyName")
                ? [
                    { counterpartyDocType: 80, counterpartyDocNumber: PROV, counterpartyName: "PROVEEDOR UNO", _max: { voucherDate: d("2026-09-01") } },
                    { counterpartyDocType: 80, counterpartyDocNumber: PROV, counterpartyName: "Proveedor Uno SA", _max: { voucherDate: d("2026-10-20") } },
                    { counterpartyDocType: 80, counterpartyDocNumber: "20222222223", counterpartyName: "Zeta", _max: { voucherDate: d("2026-10-02") } },
                ]
                : [
                    { counterpartyDocType: 80, counterpartyDocNumber: PROV, _count: { _all: 5 }, _max: { voucherDate: d("2026-10-20") } },
                    { counterpartyDocType: 80, counterpartyDocNumber: "20222222223", _count: { _all: 1 }, _max: { voucherDate: d("2026-10-02") } },
                ],
        },
        clientCounterparty: { findMany: async () => [{ docType: 80, docNumber: "20222222223", name: "Alfa (ficha)", vatConditionCode: 6, updatedAt: d("2026-11-01"), category: "PURCHASES", arcaActivities: [{ code: "462131", description: "CEREALES", order: 1 }, { code: "651220", description: "SEGUROS PATRIMONIALES", order: 2 }] }, { docType: 80, docNumber: "20333333334", name: "Nuevo sin comprobantes", vatConditionCode: null, updatedAt: d("2026-11-02"), category: "PURCHASES" }, { docType: 80, docNumber: "20444444445", name: "Cliente sin comprobantes", vatConditionCode: null, updatedAt: d("2026-11-02"), category: "SALES" }] },
        supplierPurchaseAccount: { findMany: async () => [{ supplierCuit: PROV, account: "Gastos bancarios" }] },
        chartAccount: { findMany: async () => [
            { code: "1.03.01.01", name: "Deudores por ventas", role: "CUSTOMERS" }, { code: "1.05.01.01", name: "Materiales e insumos", role: "PURCHASES" },
            { code: "5.03.01.06", name: "Seguros", role: null },
        ] },
        clientAccountRule: { findMany: async () => [] },
        clientIibbProvider: { findMany: async () => [] },
    };
    it("nombre de la ficha o del comprobante más reciente; avisa nombres distintos; cuenta de compras", async () => {
        const r = await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "", 1);
        expect(r.rows.map((x) => [x.name, x.hasRecord, x.invoices, x.namesInInvoices, x.purchaseAccount, x.vatConditionCode])).toEqual([
            ["Alfa (ficha)", true, 1, 1, null, 6],
            ["Nuevo sin comprobantes", true, 0, 0, null, null],
            ["Proveedor Uno SA", false, 5, 2, "Gastos bancarios", null],
        ]);
        expect((await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "3071", 1)).rows).toHaveLength(1);
    });
    it("muestra la cuenta que usa el libro: aseguradora por actividad aunque sea secundaria, general si no hay regla; clientes, la deudora", async () => {
        const p = await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "", 1);
        expect(p.rows.map((x) => x.bookAccount)).toEqual([
            { text: "5.03.01.06 Seguros", source: "ACTIVITY_RULE" },
            { text: "1.05.01.01 Materiales e insumos", source: "ROLE" },
            { text: "1.05.01.01 Materiales e insumos", source: "ROLE" },
        ]);
        // Por revisar: los que van a la cuenta general sin regla.
        const review = await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "", 1, true);
        expect([p.reviewCount, review.total, review.rows.map((x) => x.name)]).toEqual([2, 2, ["Nuevo sin comprobantes", "Proveedor Uno SA"]]);
        const s = await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "SALES", "Cliente sin", 1);
        expect(s.rows.map((x) => x.bookAccount)).toEqual([{ text: "1.03.01.01 Deudores por ventas", source: "ROLE" }]);
    });
    it("filtros de las columnas: condición IVA y cuenta, con las opciones de toda la lista", async () => {
        const list = (f: CounterpartyFilters) => listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "", 1, false, f);
        const all = await list({});
        expect(all.filterOptions).toMatchObject({ conditions: ["6", "none"], accounts: ["1.05.01.01 Materiales e insumos", "5.03.01.06 Seguros"] });
        expect((await list({ condition: "6" })).rows.map((x) => x.name)).toEqual(["Alfa (ficha)"]);
        expect((await list({ condition: "none", account: "1.05.01.01 Materiales e insumos" })).total).toBe(2);
        expect((await list({ account: "none" })).total).toBe(0);
        expect((await list({ name: "alfa" })).rows.map((x) => x.name)).toEqual(["Alfa (ficha)"]);
        expect((await list({ invoices: "none" })).rows.map((x) => x.name)).toEqual(["Nuevo sin comprobantes"]);
        expect((await list({ sort: "invoices", desc: true })).rows.map((x) => x.invoices)).toEqual([5, 1, 0]);
        const last = (await list({})).filterOptions.lasts;
        expect(last[last.length - 1]).toBe("none");
        expect((await list({ last: "none" })).total).toBe(1);
    });
});

describe("ficha de clientes: condición deducida y cuenta del libro ya elegida", () => {
    it("DNI o sin identificar: Consumidor Final; con CUIT o en compras, sin deducir", async () => {
        const { inferredVatCondition } = await import("@/lib/counterparty-profile");
        expect([inferredVatCondition("SALES", 96), inferredVatCondition("SALES", 99), inferredVatCondition("SALES", 80), inferredVatCondition("SALES", 94), inferredVatCondition("PURCHASES", 96)]).toEqual([5, 5, null, null, null]);
    });
    it("sin ficha guardada: condición deducida y la contrapartida del libro", async () => {
        const { loadCounterpartyProfile } = await import("@/lib/counterparty-profile");
        const none = async () => null;
        const db = {
            clientCounterparty: { findFirst: none }, invoice: { count: async () => 1, findFirst: async () => ({ counterpartyName: "CLIENTE SINTETICO", counterpartyVatConditionCode: null }) },
            supplierPurchaseAccount: { findFirst: none }, clientIibbProvider: { findFirst: none }, clientActivity: { findMany: async () => [] },
            chartAccount: { findMany: async () => [{ code: "1.03.01.01", name: "Deudores por ventas", role: "CUSTOMERS" }, { code: "2.01.01.01", name: "Proveedores", role: "SUPPLIERS" }] },
        };
        const { view } = await loadCounterpartyProfile(db as never, { organizationId: "o", clientId: "c" }, "SALES", 96, "30000001");
        expect([view.vatConditionCode, view.contraAccountCode]).toEqual([5, "1.03.01.01"]);
    });
});
