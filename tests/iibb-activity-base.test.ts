import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { iibbByActivity, resolveActivity, type IibbActivityConfig } from "@/lib/iibb/activity-base";
import { buildActivityAssignmentInput, buildActivityConfigInput } from "@/lib/iibb/activity-input";
import { computeLiquidation, type PeriodForCalc } from "@/lib/liquidation-calc";

const D = (v: string) => new Prisma.Decimal(v);

// Datos ficticios: códigos y alícuotas de ejemplo, no de un cliente real.
const cfg: IibbActivityConfig = {
  jurisdictionCode: "920",
  principalCode: "471190",
  posMap: { 3: "492110" },
  activities: [
    { code: "471190", description: "Venta minorista", rate: D("3"), exempt: false },
    { code: "492110", description: "Transporte", rate: D("1.5"), exempt: false },
    { code: "620100", description: "Servicios informáticos", rate: null, exempt: false },
    { code: "851010", description: "Enseñanza", rate: null, exempt: true },
  ],
};

describe("resolveActivity: manual → punto de venta → principal", () => {
  it("la corrección manual manda", () => {
    expect(resolveActivity({ pointOfSale: 3, manualCode: "620100" }, cfg)).toEqual({ code: "620100", source: "MANUAL" });
  });
  it("sin manual, el punto de venta asignado", () => {
    expect(resolveActivity({ pointOfSale: 3, manualCode: null }, cfg)).toEqual({ code: "492110", source: "POS" });
  });
  it("sin manual ni PDV asignado, la principal", () => {
    expect(resolveActivity({ pointOfSale: 1, manualCode: null }, cfg)).toEqual({ code: "471190", source: "PRINCIPAL" });
  });
  it("un código que ya no está en la ficha se ignora", () => {
    expect(resolveActivity({ pointOfSale: 1, manualCode: "999999" }, cfg)).toEqual({ code: "471190", source: "PRINCIPAL" });
  });
  it("sin principal ni PDV: sin actividad", () => {
    expect(resolveActivity({ pointOfSale: 1, manualCode: null }, { ...cfg, principalCode: null })).toEqual({ code: null, source: "NONE" });
  });
});

describe("iibbByActivity", () => {
  it("suma por actividad con su alícuota y redondea por actividad", () => {
    const r = iibbByActivity(
      [
        { pointOfSale: 1, manualCode: null, base: D("1000.00") },
        { pointOfSale: 3, manualCode: null, base: D("333.33") },
        { pointOfSale: 1, manualCode: null, base: D("-100.00") }, // nota de crédito
      ],
      cfg,
      D("3.5"),
    );
    expect(r.lines.map((l) => [l.code, l.base.toFixed(2), l.rate.toString(), l.tax.toFixed(2), l.rateSource])).toEqual([
      ["471190", "900.00", "3", "27.00", "ACTIVITY"],
      ["492110", "333.33", "1.5", "5.00", "ACTIVITY"],
    ]);
    expect(r.base.toFixed(2)).toBe("1233.33");
    expect(r.tax.toFixed(2)).toBe("32.00");
    expect(r.warnings).toEqual([]);
  });

  it("actividad exenta: alícuota 0 sin advertencia", () => {
    const r = iibbByActivity([{ pointOfSale: 1, manualCode: "851010", base: D("500") }], cfg, D("3.5"));
    expect(r.lines[0]).toMatchObject({ code: "851010", rateSource: "EXEMPT" });
    expect(r.tax.toFixed(2)).toBe("0.00");
    expect(r.warnings).toEqual([]);
  });

  it("actividad sin alícuota: usa la de respaldo y lo advierte", () => {
    const r = iibbByActivity([{ pointOfSale: 1, manualCode: "620100", base: D("200") }], cfg, D("3.5"));
    expect(r.lines[0]).toMatchObject({ code: "620100", rateSource: "FALLBACK" });
    expect(r.tax.toFixed(2)).toBe("7.00");
    expect(r.warnings[0]).toContain("620100");
  });

  it("sin actividad principal: ventas sin actividad a la alícuota de respaldo, con dos advertencias", () => {
    const r = iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("100") }], { ...cfg, principalCode: null }, D("3.5"));
    expect(r.lines[0]).toMatchObject({ code: null, rateSource: "FALLBACK", sources: ["NONE"] });
    expect(r.warnings).toHaveLength(2);
  });

  it("alícuota efectiva = impuesto / base", () => {
    const r = iibbByActivity(
      [
        { pointOfSale: 1, manualCode: null, base: D("100") },
        { pointOfSale: 3, manualCode: null, base: D("100") },
      ],
      cfg,
      D("3.5"),
    );
    expect(r.effectiveRate.toString()).toBe("2.25");
  });
});

describe("computeLiquidation con IIBB por actividad", () => {
  const base: PeriodForCalc = {
    client: { defaultIibbRate: D("3.5") },
    invoices: [{ category: "SALES", netAmount: D("1100.00"), vatAmount: D("231.00"), totalAmount: D("1331.00") }],
    taxRecords: [],
  };

  it("usa el detalle por actividad cuando cuadra con la base del período", () => {
    const r = computeLiquidation({
      ...base,
      iibbActivities: {
        config: cfg,
        slices: [
          { pointOfSale: 1, manualCode: null, base: D("1000.00") },
          { pointOfSale: 3, manualCode: null, base: D("100.00") },
        ],
      },
    });
    expect(r.iibb.byActivity).toHaveLength(2);
    expect(r.iibb.tax.toFixed(2)).toBe("31.50");
  });

  it.each([["200", "900", "27"], ["1200", "0", "0"]])(
    "concilia ventas antes de descontar costos de %s y conserva el IVA",
    (cost, taxable, tax) => {
      const result = computeLiquidation({
        ...base,
        iibbActivities: {
          config: { ...cfg, costs: { "471190": { providers: D(cost), adjustment: D("0") } } },
          slices: [{ pointOfSale: 1, manualCode: null, base: D("1100") }],
        },
      });
      expect(result.iibb.base.toString()).toBe(taxable);
      expect(result.iibb.tax.toString()).toBe(tax);
      expect(result.iva.debit.toString()).toBe("231");
    },
  );

  it("sin detalle por actividad sigue la alícuota única", () => {
    const r = computeLiquidation(base);
    expect(r.iibb.byActivity).toBeNull();
    expect(r.iibb.tax.toFixed(2)).toBe("38.50");
  });

  it("si la base por actividad no cuadra, falla cerrado", () => {
    expect(() =>
      computeLiquidation({ ...base, iibbActivities: { config: cfg, slices: [{ pointOfSale: 1, manualCode: null, base: D("999.99") }] } }),
    ).toThrow();
  });
});

describe("validación de entradas", () => {
  const codes = ["471190", "492110"];
  it("config: principal y PDV válidos", () => {
    expect(buildActivityConfigInput({ principalCode: "471190", pos: [{ pointOfSale: 3, activityCode: "492110" }] }, codes)).toEqual({
      ok: true,
      value: { principalCode: "471190", pos: [{ pointOfSale: 3, activityCode: "492110" }] },
    });
  });
  it("config: rechaza actividad ajena, PDV repetido y campos extra", () => {
    expect(buildActivityConfigInput({ principalCode: "999999", pos: [] }, codes).ok).toBe(false);
    expect(buildActivityConfigInput({ principalCode: null, pos: [{ pointOfSale: 3, activityCode: "471190" }, { pointOfSale: 3, activityCode: "492110" }] }, codes).ok).toBe(false);
    expect(buildActivityConfigInput({ principalCode: null, pos: [], extra: 1 }, codes).ok).toBe(false);
    expect(buildActivityConfigInput({ principalCode: null, pos: [{ pointOfSale: 0, activityCode: "471190" }] }, codes).ok).toBe(false);
  });
  it("asignación: acepta null (quitar corrección) y rechaza códigos ajenos", () => {
    expect(buildActivityAssignmentInput({ assignments: [{ invoiceId: "cabcdefghij123", code: null }] }, codes).ok).toBe(true);
    expect(buildActivityAssignmentInput({ assignments: [{ invoiceId: "cabcdefghij123", code: "999999" }] }, codes).ok).toBe(false);
    expect(buildActivityAssignmentInput({ assignments: [] }, codes).ok).toBe(false);
  });
});

describe("mínimo mensual (F2): mayor mínimo contra el impuesto total", () => {
    // Datos ficticios.
    const withMin: IibbActivityConfig = {
        ...cfg,
        activities: [
            { code: "471190", description: "Venta minorista", rate: D("3"), exempt: false, minimum: D("200") },
            { code: "492110", description: "Transporte", rate: D("1.5"), exempt: false, minimum: D("500") },
        ],
    };
    it("si el impuesto calculado no llega, rige el mayor mínimo", () => {
        const r = iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("1000") }], withMin, D("3.5"));
        expect(r.minimum?.code).toBe("492110");
        expect(r.minimum?.amount.toString()).toBe("500");
        expect(r.minimum?.calculatedTax.toString()).toBe("30");
        expect(r.minimum?.applied).toBe(true);
        expect(r.tax.toString()).toBe("500");
        expect(r.warnings.some((w) => /mínimo/i.test(w))).toBe(true);
    });
    it("si el impuesto calculado supera el mínimo, queda el calculado", () => {
        const r = iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("100000") }], withMin, D("3.5"));
        expect(r.minimum?.applied).toBe(false);
        expect(r.tax.toString()).toBe("3000");
    });
    it("sin mínimos cargados: minimum null y sin cambios", () => {
        const r = iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("1000") }], cfg, D("3.5"));
        expect(r.minimum).toBeNull();
        expect(r.tax.toString()).toBe("30");
    });
});

describe("ARBA art. 163 Ley 15558: sólo advertencia", () => {
    it("avisa si el cliente tiene en ARBA un código de terminales portuarias, sin cambiar el impuesto", () => {
        const arba: IibbActivityConfig = { jurisdictionCode: "902", principalCode: "523011", posMap: {}, activities: [{ code: "523011", description: "Servicios portuarios (ficticio)", rate: D("3"), exempt: false }] };
        const r = iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("1000") }], arba, D("3.5"));
        expect(r.tax.toString()).toBe("30");
        expect(r.warnings.some((w) => w.includes("art. 163") && w.includes("523011"))).toBe(true);
    });
    it("no avisa en otra jurisdicción ni con otros códigos", () => {
        const otra: IibbActivityConfig = { jurisdictionCode: "901", principalCode: "523011", posMap: {}, activities: [{ code: "523011", description: "x", rate: D("3"), exempt: false }] };
        expect(iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("1000") }], otra, D("3.5")).warnings.some((w) => w.includes("art. 163"))).toBe(false);
        expect(iibbByActivity([{ pointOfSale: 1, manualCode: null, base: D("1000") }], cfg, D("3.5")).warnings.some((w) => w.includes("art. 163"))).toBe(false);
    });
});

// Datos ficticios. Caso real que lo motivó (sin datos del cliente): agencia que
// factura su comisión como gravada y lo de los prestadores como no gravado;
// la base por diferencia restaba además las compras y daba 0.
describe("base sólo con lo gravado (TAXED_ONLY)", () => {
  const agency: IibbActivityConfig = {
    jurisdictionCode: "920",
    principalCode: "960999",
    posMap: { 7: "960999", 5: "492120" },
    activities: [
      { code: "960999", description: "Intermediación", rate: D("3"), exempt: false },
      { code: "492120", description: "Transporte", rate: D("2"), exempt: false },
    ],
    baseModes: {
      "960999": { mode: "TAXED_ONLY", basis: "CF Santa Cruz arts. 181 y 186 inc. 3" },
      "492120": { mode: "TAXED_ONLY", basis: "Criterio del estudio: remis local" },
    },
  };
  const slices = [
    { pointOfSale: 7, manualCode: null, base: D("1000"), taxedBase: D("100") },
    { pointOfSale: 5, manualCode: null, base: D("500"), taxedBase: D("400") },
  ];

  it("la base es lo gravado, excluye el no gravado y el exento y muestra el fundamento", () => {
    const r = iibbByActivity(slices, agency, D("3.5"));
    const ag = r.lines.find((l) => l.code === "960999")!;
    expect(ag.base.toString()).toBe("100");
    expect(ag.taxedOnly?.sales.toString()).toBe("1000");
    expect(ag.taxedOnly?.excluded.toString()).toBe("900");
    expect(ag.tax.toString()).toBe("3");
    expect(r.lines.find((l) => l.code === "492120")!.base.toString()).toBe("400");
    expect(r.base.toString()).toBe("500");
    expect(r.warnings.some((w) => w.includes("Fundamento: CF Santa Cruz arts. 181"))).toBe(true);
  });

  it("no resta prestadores en una actividad con base sólo gravada, y lo advierte", () => {
    const r = iibbByActivity(slices, { ...agency, costs: { "960999": { providers: D("5000"), adjustment: D("0") } } }, D("3.5"));
    const ag = r.lines.find((l) => l.code === "960999")!;
    expect(ag.base.toString()).toBe("100");
    expect(ag.difference).toBeUndefined();
    expect(r.warnings.some((w) => w.includes("no se restaron $ 5000.00 de prestadores"))).toBe(true);
  });

  it("las notas de crédito restan con su parte gravada", () => {
    const r = iibbByActivity([...slices, { pointOfSale: 7, manualCode: null, base: D("-200"), taxedBase: D("-20") }], agency, D("3.5"));
    expect(r.lines.find((l) => l.code === "960999")!.base.toString()).toBe("80");
  });

  it("sin modo cargado la base sigue siendo el total", () => {
    const r = iibbByActivity(slices, { ...agency, baseModes: undefined }, D("3.5"));
    expect(r.base.toString()).toBe("1500");
  });

  it("ventas sin detalle de gravado entran completas, con advertencia", () => {
    const r = iibbByActivity([{ pointOfSale: 7, manualCode: null, base: D("300") }], agency, D("3.5"));
    expect(r.base.toString()).toBe("300");
    expect(r.warnings.some((w) => w.includes("sin el detalle de gravado"))).toBe(true);
  });

  it("un modo de una actividad que ya no está en la ficha no se aplica", () => {
    const r = iibbByActivity(slices, { ...agency, baseModes: { "999999": { mode: "TAXED_ONLY", basis: "x" } } }, D("3.5"));
    expect(r.base.toString()).toBe("1500");
    expect(r.warnings.some((w) => w.includes("999999"))).toBe(true);
  });

  it("la liquidación concilia las ventas antes de la exclusión", () => {
    const base: PeriodForCalc = {
      client: { defaultIibbRate: D("3.5") },
      invoices: [{ category: "SALES", netAmount: D("1100.00"), vatAmount: D("231.00"), totalAmount: D("1331.00") }],
      taxRecords: [],
    };
    const r = computeLiquidation({ ...base, iibbActivities: { config: { ...cfg, baseModes: { "471190": { mode: "TAXED_ONLY", basis: "criterio" } } }, slices: [{ pointOfSale: 1, manualCode: null, base: D("1100"), taxedBase: D("1000") }] } });
    expect(r.iibb.base.toString()).toBe("1000");
    expect(r.iva.debit.toString()).toBe("231");
  });
});

describe("buildActivityConfigInput: modos de base", () => {
  const codes = ["960999", "492120"];
  it("acepta el modo con fundamento", () => {
    const r = buildActivityConfigInput({ principalCode: "960999", pos: [], baseModes: [{ activityCode: "960999", mode: "TAXED_ONLY", basis: "  CF art. 181 " }] }, codes);
    expect(r).toEqual({ ok: true, value: { principalCode: "960999", pos: [], baseModes: [{ activityCode: "960999", mode: "TAXED_ONLY", basis: "CF art. 181" }] } });
  });
  it.each([
    [{ activityCode: "960999", mode: "TAXED_ONLY", basis: " " }, "baseModes.0.basis"],
    [{ activityCode: "111111", mode: "TAXED_ONLY", basis: "x" }, "baseModes.0.activityCode"],
    [{ activityCode: "960999", mode: "TOTAL", basis: "x" }, "baseModes.0.mode"],
  ])("rechaza %o", (row, field) => {
    const r = buildActivityConfigInput({ principalCode: null, pos: [], baseModes: [row] }, codes);
    expect(r.ok ? null : r.field).toBe(field);
  });
  it("rechaza actividades repetidas", () => {
    const row = { activityCode: "960999", mode: "TAXED_ONLY", basis: "x" };
    const r = buildActivityConfigInput({ principalCode: null, pos: [], baseModes: [row, row] }, codes);
    expect(r.ok ? null : r.field).toBe("baseModes.1.activityCode");
  });
  it("sin baseModes no los toca", () => {
    const r = buildActivityConfigInput({ principalCode: null, pos: [] }, codes);
    expect(r.ok && "baseModes" in r.value).toBe(false);
  });
});
