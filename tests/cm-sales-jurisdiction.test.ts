import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { attributeSalesByJurisdiction, docKey, type SalesGroup } from "@/lib/cm-sales-jurisdiction";

const D = (v: string | number) => new Prisma.Decimal(v);
const g = (o: Partial<Omit<SalesGroup, "amount">> & { amount: string }): SalesGroup => ({
  voucherCode: 1, docType: 80, docNumber: "20111111112", name: "Comprador", count: 1, ...o, amount: D(o.amount),
});

describe("attributeSalesByJurisdiction (Convenio Multilateral, art. 2: ventas por jurisdicción del comprador)", () => {
  const fichas = new Map<string, string | null>([
    [docKey(80, "20111111112"), "904"], // Córdoba
    [docKey(80, "20222222223"), null],  // ficha sin provincia
  ]);

  it("atribuye por la provincia de la ficha y el resto al domicilio (sede)", () => {
    const r = attributeSalesByJurisdiction([
      g({ amount: "1000" }),
      g({ amount: "100", voucherCode: 3 }),                  // nota de crédito A: resta
      g({ amount: "500", docNumber: "20222222223" }),        // ficha sin provincia → domicilio
      g({ amount: "300", docNumber: "20333333334" }),        // sin ficha → domicilio
      g({ amount: "200", voucherCode: 6, docType: 99, docNumber: "0", name: null }), // consumidor final
      g({ amount: "-50", voucherCode: null, docType: null, docNumber: null }),       // heredado con signo propio
    ], fichas, "920");
    expect(r.total.toFixed(2)).toBe("1850.00");
    const cba = r.rows.find((x) => x.code === "904")!;
    expect(cba.byRecord.toFixed(2)).toBe("900.00");
    expect(cba.byDomicile.toFixed(2)).toBe("0.00");
    const sc = r.rows.find((x) => x.code === "920")!;
    expect(sc.byDomicile.toFixed(2)).toBe("950.00");
    expect(sc.name).toBe("Santa Cruz");
    expect(r.rows.map((x) => x.code)).toEqual(["920", "904"]);
    expect(sc.share!.plus(cba.share!).toFixed(6)).toBe("1.000000");
    expect(cba.share!.toFixed(6)).toBe("0.486486");
    const reasons = Object.fromEntries(r.domicileBuyers.map((b) => [b.docNumber ?? "-", b.reason]));
    expect(reasons).toEqual({ "20222222223": "NO_PROVINCE", "20333333334": "NO_RECORD", "-": "NO_DOCUMENT" });
    expect(r.domicileBuyers.find((b) => b.reason === "NO_DOCUMENT")!.amount.toFixed(2)).toBe("150.00");
    expect(r.recordBuyers).toHaveLength(1);
    expect(r.recordBuyers[0]).toMatchObject({ docNumber: "20111111112", code: "904", count: 2 });
    expect(r.recordBuyers[0].amount.toFixed(2)).toBe("900.00");
  });

  it("sin jurisdicción sede: lo no atribuible queda en «Sin jurisdicción»", () => {
    const r = attributeSalesByJurisdiction([g({ amount: "1000" }), g({ amount: "250", docNumber: "20333333334" })], fichas, null);
    const none = r.rows.find((x) => x.code === null)!;
    expect(none.total.toFixed(2)).toBe("250.00");
    expect(none.name).toContain("Sin jurisdicción");
  });

  it("año sin ventas: sin filas ni participación", () => {
    const r = attributeSalesByJurisdiction([], fichas, "920");
    expect(r.rows).toEqual([]);
    expect(r.total.toFixed(2)).toBe("0.00");
  });
});
