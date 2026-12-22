import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { buildCardEntry, CardEntryError, pesosOf, type CardEntryMovement } from "@/lib/card-statements/entry";

const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const accounts = { card: "card", installments: "inst", suspense: "susp" };
const m = (over: Partial<CardEntryMovement>): CardEntryMovement => ({ ars: Z, usd: Z, exchangeRate: null, kind: "PURCHASE", installment: null, imputation: { accountId: "gasto", counterpartyId: null }, ...over });
const build = (movements: CardEntryMovement[]) => buildCardEntry({ year: 2026, month: 10, label: "Visa", movements, accounts, describe: (a, c) => a + (c ? `:${c}` : "") });
const lines = (e: ReturnType<typeof build>) => e!.lines.map((l) => [l.accountId, l.counterpartyId ?? null, l.debit.toFixed(2), l.credit.toFixed(2)]);

describe("buildCardEntry", () => {
    it("consumo en un pago, impuesto y devolución contra Tarjeta a pagar; dólares al TC del resumen", () => {
        const e = build([
            m({ ars: D("1000") }),
            m({ usd: D("10"), exchangeRate: D("1500"), imputation: { accountId: "servicios", counterpartyId: null } }),
            m({ kind: "TAX", ars: D("300"), imputation: { accountId: "percep", counterpartyId: null } }),
            m({ kind: "CREDIT", ars: D("-200") }),
        ]);
        expect(e!.kind).toBe("CARD_STATEMENT");
        expect(e!.date).toBe("2026-10-31");
        expect(lines(e)).toEqual([
            ["gasto", null, "800.00", "0.00"],
            ["percep", null, "300.00", "0.00"],
            ["servicios", null, "15000.00", "0.00"],
            ["card", null, "0.00", "16100.00"],
        ]);
    });

    it("cuotas: total al inicio (k=3 de 6 → 4 cuotas), después contra Cuotas a vencer", () => {
        const first = build([m({ kind: "INSTALLMENT", ars: D("100"), installment: { n: 3, of: 6 }, plan: { first: true, residual: null }, imputation: { accountId: "proveedores", counterpartyId: "cp1" } })]);
        expect(lines(first)).toEqual([
            ["proveedores", "cp1", "400.00", "0.00"],
            ["inst", null, "0.00", "300.00"],
            ["card", null, "0.00", "100.00"],
        ]);
        const later = build([m({ kind: "INSTALLMENT", ars: D("100"), installment: { n: 4, of: 6 }, plan: { first: false, residual: null } })]);
        expect(lines(later)).toEqual([["inst", null, "100.00", "0.00"], ["card", null, "0.00", "100.00"]]);
    });

    it("última cuota: la diferencia de redondeo del plan se ajusta contra la imputación", () => {
        // Reconocido 400,00; cuotas cobradas 100 + 100 + 100 + 100,04 → residual −0,04.
        const last = build([m({ kind: "INSTALLMENT", ars: D("100.04"), installment: { n: 6, of: 6 }, plan: { first: false, residual: D("-0.04") } })]);
        expect(lines(last)).toEqual([
            ["gasto", null, "0.04", "0.00"],
            ["inst", null, "100.00", "0.00"],
            ["card", null, "0.00", "100.04"],
        ]);
    });

    it("el ajuste va a la imputación de la primera cuota aunque la última esté imputada a otra cuenta", () => {
        const last = build([m({ kind: "INSTALLMENT", ars: D("100.04"), installment: { n: 6, of: 6 }, plan: { first: false, residual: D("-0.04"), residualImputation: { accountId: "proveedores", counterpartyId: "cp1" } }, imputation: { accountId: "otra", counterpartyId: null } })]);
        expect(lines(last)).toEqual([
            ["proveedores", "cp1", "0.04", "0.00"],
            ["inst", null, "100.00", "0.00"],
            ["card", null, "0.00", "100.04"],
        ]);
    });

    it("sin imputar va a partidas pendientes y lo dice la descripción", () => {
        const e = build([m({ ars: D("50"), imputation: null })]);
        expect(lines(e)).toEqual([["susp", null, "50.00", "0.00"], ["card", null, "0.00", "50.00"]]);
        expect(e!.description).toContain("1 pendientes");
    });

    it("dólares sin tipo de cambio: error claro", () => {
        expect(() => pesosOf({ ars: Z, usd: D("1"), exchangeRate: null })).toThrow(CardEntryError);
    });
});
