import { describe, expect, it } from "vitest";
import { parseCounterpartyInput } from "@/lib/counterparty-input";
import { listCounterparties } from "@/lib/counterparties";
import { cuit } from "./helpers/libro-iva-synth";

const PROV = cuit("3071111111").replace(/-/g, "");

// Datos SINTÉTICOS (módulo Comprobantes: proveedores y clientes).
const base = { category: "PURCHASES", docType: 80, docNumber: "30711111119", name: "  Proveedor   Uno SA ", vatConditionCode: 1 };

describe("ficha de proveedor o cliente — validación", () => {
    it("normaliza el nombre y acepta condición de la tabla oficial o sin informar", () => {
        expect(parseCounterpartyInput(base)).toMatchObject({ ok: true, data: { name: "Proveedor Uno SA", vatConditionCode: 1, applyToInvoices: false, expectedUpdatedAt: null } });
        expect(parseCounterpartyInput({ ...base, vatConditionCode: null, applyToInvoices: true })).toMatchObject({ ok: true, data: { vatConditionCode: null, applyToInvoices: true } });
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
        clientCounterparty: { findMany: async () => [{ docType: 80, docNumber: "20222222223", name: "Alfa (ficha)", vatConditionCode: 6, updatedAt: d("2026-11-01") }] },
        supplierPurchaseAccount: { findMany: async () => [{ supplierCuit: PROV, account: "Gastos bancarios" }] },
    };
    it("nombre de la ficha o del comprobante más reciente; avisa nombres distintos; cuenta de compras", async () => {
        const r = await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "", 1);
        expect(r.rows.map((x) => [x.name, x.hasRecord, x.invoices, x.namesInInvoices, x.purchaseAccount, x.vatConditionCode])).toEqual([
            ["Alfa (ficha)", true, 1, 1, null, 6],
            ["Proveedor Uno SA", false, 5, 2, "Gastos bancarios", null],
        ]);
        expect((await listCounterparties(db as never, { organizationId: "o", clientId: "c" }, "PURCHASES", "3071", 1)).rows).toHaveLength(1);
    });
});
