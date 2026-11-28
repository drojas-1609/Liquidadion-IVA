import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { Prisma } from "@prisma/client";
import { LIQUIDATION_RATE_NOTE } from "@/lib/legacy-iibb-rate";
import { generateLiquidationExcel, toXlsxNumber } from "@/lib/excel";
import { roundMoney } from "@/lib/decimal";

const sampleData = {
  period: "01/2026",
  client: "X SA",
  cuit: "30-11111111-8",
  sales: { net: "150000.00", vat: "26250.00", total: "176250.00" },
  purchases: { net: "80000.00", vat: "16800.00", total: "96800.00" },
  iva: {
    debit: "26250.00",
    credit: "16800.00",
    creditPurchases: "16800.00",
    creditDirect: "16800.00",
    creditProrated: "0.00",
    globalProrationVat: "0.00",
    creditSocialSecurityAnnexI: "0.00",
    creditSocialSecurityArt91Declared: "0.00",
    creditTurIva: "0.00",
    globalProrationVatCreditNotes: "0.00",
    creditSocialSecurityArt91: "0.00",
    previousTechnicalBalance: "0.00",
    balance: "9450.00",
    technicalBalanceArca: "9450.00",
    technicalBalanceInFavor: "0.00",
    retentions: "1234.56",
    withholdings: "1000.00",
    perceptions: "234.56",
    customsPerceptions: "0.00",
    previousFreeBalance: "0.00",
    payable: "8215.44",
    balanceToPay: "8215.44",
    freeBalanceInFavor: "0.00",
  },
  // Base IIBB DISTINTA de las ventas netas: el test no puede pasar por igualdad
  // accidental. tax = HALF_UP(120000 × 3.523456 / 100) = 4228.15.
  iibb: {
    rate: "3.523456", base: "120000.00", tax: "4228.15", retentions: "750.00", payable: "3478.15",
    withholdings: "500.00", perceptions: "250.00", customsPerceptions: "0.00", bankCollections: "0.00",
    previousBalance: "0.00", paymentsOnAccount: "0.00", otherCredits: "0.00", otherDebits: "0.00",
    totalDeductions: "750.00", excludedOtherJurisdictions: "0.00", balanceDgr: "3478.15", balanceTaxpayer: "0.00",
  },
};

describe("lib/excel", () => {
  it("caso 15: las celdas monetarias del XLSX quedan tipadas como número", () => {
    const buf = generateLiquidationExcel(sampleData);
    const wb = XLSX.read(buf, { type: "buffer" });
    const ws = wb.Sheets["Liquidacion"];

    // "Débito Fiscal (Ventas)" está en la fila 8 (index 7) -> celda B8
    const b8 = ws["B8"];
    expect(b8.t).toBe("n"); // numérica, no string
    expect(b8.v).toBe(26250);

    // "Base Imponible IIBB" -> B24 (tras las filas de la determinación del F.2051)
    const b24 = ws["B24"];
    expect(b24.t).toBe("n");
    expect(b24.v).toBe(120000);
  });

  it("bloque IIBB: B24 es la base imponible IIBB (no las ventas netas) y siguen los renglones de la DDJJ (F.5680) en orden", () => {
    // Guardas del fixture: base ≠ ventas netas, e impuesto y saldo consistentes con la base.
    expect(sampleData.iibb.base).not.toBe(sampleData.sales.net);
    const base = new Prisma.Decimal(sampleData.iibb.base);
    expect(roundMoney(base.times(sampleData.iibb.rate).div(100)).toFixed(2)).toBe(sampleData.iibb.tax);
    expect(new Prisma.Decimal(sampleData.iibb.tax).minus(sampleData.iibb.retentions).toFixed(2)).toBe(sampleData.iibb.payable);

    const ws = XLSX.read(generateLiquidationExcel(sampleData), { type: "buffer" }).Sheets["Liquidacion"];
    const row = (r: number) => [ws[`A${r}`]?.v, ws[`B${r}`]?.v, ws[`B${r}`]?.t];

    // La columna C sólo lleva la aclaración de alcance junto a la alícuota (texto); fórmulas y valores no cambian.
    expect(ws["!ref"]).toBe("A1:C37");
    expect(ws["C25"].v).toBe(LIQUIDATION_RATE_NOTE);
    expect(Object.keys(ws).filter((k) => /^C\d+$/.test(k))).toEqual(["C25", "C27", "C30", "C37"]);
    expect(ws["A22"].v).toBe("RESUMEN IIBB (estructura de la DDJJ)");
    expect(row(23)).toEqual(["Concepto", "Importe", "s"]);
    expect(row(24)).toEqual(["Base Imponible IIBB", 120000, "n"]);
    expect(row(25)).toEqual(["Impuesto Determinado (3.523456%)", 4228.15, "n"]);
    expect([26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37].map(row)).toEqual([
      ["Saldo a favor de períodos anteriores", 0, "n"],
      ["Total de retenciones", 500, "n"],
      ["Total de percepciones aduaneras", 0, "n"],
      ["Total de percepciones", 250, "n"],
      ["Total de recaudaciones bancarias", 0, "n"],
      ["Total de pagos a cuenta", 0, "n"],
      ["Otros créditos", 0, "n"],
      ["Otros débitos", 0, "n"],
      ["Total Deducciones", 750, "n"],
      ["Saldo a Favor de DGR", 3478.15, "n"],
      ["Saldo a Favor del Contribuyente", 0, "n"],
      ["Retenciones/Percepciones IIBB (todas las jurisdicciones)", 750, "n"],
    ]);

    // Las ventas netas no se exportan en ninguna celda, ni el rótulo anterior.
    const cells = Object.keys(ws).filter((k) => !k.startsWith("!")).map((k) => ws[k]);
    expect(cells.map((c) => c.v)).not.toContain(150000);
    expect(cells.map((c) => String(c.v))).not.toContain("Base Imponible (Ventas Netas)");
  });

  it("bloque IVA: renglones de la determinación del impuesto (F.2051) en orden, con los ajustes por contribuciones", () => {
    const data = {
      ...sampleData,
      iva: {
        ...sampleData.iva,
        credit: "17400.00",
        creditSocialSecurityAnnexI: "600.00",
        previousTechnicalBalance: "9500.00",
        balance: "-650.00",
        technicalBalanceArca: "0.00",
        technicalBalanceInFavor: "650.00",
        payable: "-1234.56",
        balanceToPay: "0.00",
        freeBalanceInFavor: "1234.56",
      },
    };
    const ws = XLSX.read(generateLiquidationExcel(data), { type: "buffer" }).Sheets["Liquidacion"];
    const rows = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map((r) => [ws[`A${r}`]?.v, ws[`B${r}`]?.v]);
    expect(rows).toEqual([
      ["Total del débito fiscal del período", 26250],
      ["Crédito fiscal por compras", 16800],
      ["Crédito Fiscal por Contribuciones a la Seguridad Social - Anexo I Ley 27.541", 600],
      ["Crédito Fiscal por Contribuciones a la Seguridad Social - Art. 91 Ley 27.467", 0],
      ["Total del crédito fiscal del período", 17400],
      ["Saldo técnico a favor del contribuyente del período anterior", 9500],
      ["Saldo técnico a favor de ARCA", 0],
      ["Saldo técnico a favor del contribuyente", 650],
      ["Saldo a favor de libre disponibilidad del período anterior", 0],
      ["Retenciones IVA", 1000],
      ["Percepciones IVA", 234.56],
      ["Percepciones aduaneras IVA", 0],
      ["Saldo a Pagar / (A Favor, libre disponibilidad) IVA", -1234.56],
    ]);
  });

  it("caso 16: conversión XLSX fuera del rango seguro FALLA explícitamente (no trunca)", () => {
    // |v| * 100 exactamente = Number.MAX_SAFE_INTEGER (9007199254740991) -> OK
    expect(() => toXlsxNumber("90071992547409.91")).not.toThrow();
    expect(toXlsxNumber("90071992547409.91")).toBe(90071992547409.91);

    // un centavo más -> |v|*100 = 9007199254740992 > MAX_SAFE -> lanza
    expect(() => toXlsxNumber("90071992547409.92")).toThrow(/rango seguro/i);
    expect(() => toXlsxNumber("999999999999999999.99")).toThrow(/rango seguro/i);

    // valor no numérico -> lanza, no devuelve NaN
    expect(() => toXlsxNumber("abc")).toThrow();
  });

  it("caso 16b: generateLiquidationExcel propaga el fallo si un importe excede el rango", () => {
    expect(() =>
      generateLiquidationExcel({ ...sampleData, iva: { ...sampleData.iva, payable: "1000000000000000000.00" } }),
    ).toThrow(/rango seguro/i);
  });
});
