import { describe, it, expect } from "vitest";
import { suggestByRules, type RulesInput } from "@/lib/account-rules";
import { DEFAULT_PURCHASE_RULES, resolveCandidate } from "@/lib/account-rules-defaults";
import { CHART_MODELS, chartModelAccounts, isImputableCode } from "@/lib/accounting/chart-models";
import { parseAccountRuleInput } from "@/lib/account-rule-input";
import { parseCounterpartyInput } from "@/lib/counterparty-input";

// Datos sintéticos: plan modelo B (servicios) reducido.
const accounts = [
  { code: "1.03.01.01", name: "Deudores por ventas" },
  { code: "1.05.01.01", name: "Materiales e insumos" },
  { code: "2.01.01.01", name: "Proveedores" },
  { code: "2.01.01.03", name: "Tarjeta de crédito a pagar" },
  { code: "5.01.01.05", name: "Combustibles y lubricantes" },
  { code: "5.03.01.05", name: "Servicios públicos (luz, gas, agua, telefonía, internet)" },
  { code: "5.03.01.11", name: "Gastos varios" },
  { code: "5.04.01.01", name: "Gastos y comisiones bancarias y de billeteras" },
];
const base: RulesInput = { category: "PURCHASES", activities: [], accounts, clientRules: [], history: [] };
const fuel = { code: "473000", description: "VENTA AL POR MENOR DE COMBUSTIBLE PARA VEHÍCULOS AUTOMOTORES Y MOTOCICLETAS" };
const bank = { code: "641930", description: "SERVICIOS DE INTERMEDIACIÓN FINANCIERA REALIZADA POR CAJAS DE CRÉDITO" };

describe("suggestByRules", () => {
  it("tabla predeterminada: prefijo más largo y primera cuenta que existe en el plan", () => {
    const s = suggestByRules({ ...base, activities: [fuel] });
    expect(s.imputation).toMatchObject({ code: "5.01.01.05", source: "DEFAULT_TABLE", confidence: "MEDIA", text: "5.01.01.05 Combustibles y lubricantes" });
    expect(s.counterpart).toMatchObject({ code: "2.01.01.01", source: "DEFAULT_TABLE" });
  });

  it("actividad principal de producción de bienes: insumos, aunque la secundaria sea de expendio de comidas", () => {
    const helados = [{ code: "105030", description: "ELABORACIÓN INDUSTRIAL DE HELADOS" }, { code: "561030", description: "SERVICIO DE EXPENDIO DE HELADOS" }];
    const s = suggestByRules({ ...base, activities: helados, accounts: [...accounts, { code: "5.01.01.06", name: "Viáticos y movilidad" }] });
    expect(s.imputation).toMatchObject({ code: "1.05.01.01", source: "DEFAULT_TABLE" });
  });

  it("si la primera candidata no está en el plan usa la siguiente (modelo A sin combustibles)", () => {
    const s = suggestByRules({ ...base, activities: [fuel], accounts: accounts.filter((a) => a.code !== "5.01.01.05") });
    expect(s.imputation?.code).toBe("5.03.01.11");
  });

  it("la regla del cliente gana a la tabla y al historial", () => {
    const s = suggestByRules({
      ...base, activities: [bank],
      clientRules: [{ category: "PURCHASES", activityPrefix: "6419", field: "IMPUTATION", accountCode: "5.03.01.11" }, { category: "PURCHASES", activityPrefix: "64", field: "COUNTERPART", accountCode: "2.01.01.03" }],
      history: [{ activities: ["641930"], contraAccountCode: "2.01.01.01", purchaseAccount: "5.04.01.01 Gastos y comisiones bancarias y de billeteras" }],
    });
    expect(s.imputation).toMatchObject({ code: "5.03.01.11", source: "CLIENT_RULE", confidence: "ALTA" });
    expect(s.counterpart).toMatchObject({ code: "2.01.01.03", source: "CLIENT_RULE" });
  });

  it("una regla con una cuenta que ya no está en el plan se ignora", () => {
    const s = suggestByRules({ ...base, activities: [bank], clientRules: [{ category: "PURCHASES", activityPrefix: "64", field: "IMPUTATION", accountCode: "9.99" }] });
    expect(s.imputation).toMatchObject({ code: "5.04.01.01", source: "DEFAULT_TABLE" });
  });

  it("historial: misma actividad gana a la tabla; ALTA con dos o más fichas", () => {
    const h = { activities: ["473000"], contraAccountCode: "2.01.01.01", purchaseAccount: "5.03.01.11 Gastos varios" };
    const one = suggestByRules({ ...base, activities: [fuel], history: [h] });
    expect(one.imputation).toMatchObject({ text: "5.03.01.11 Gastos varios", code: "5.03.01.11", source: "HISTORY", confidence: "MEDIA" });
    const two = suggestByRules({ ...base, activities: [fuel], history: [h, h] });
    expect(two.imputation?.confidence).toBe("ALTA");
    expect(two.counterpart).toMatchObject({ code: "2.01.01.01", source: "HISTORY", confidence: "ALTA" });
  });

  it("historial con texto libre (no es código del plan): se propone el texto, sin código", () => {
    const s = suggestByRules({ ...base, activities: [fuel], history: [{ activities: ["473000"], contraAccountCode: null, purchaseAccount: "Combustible" }] });
    expect(s.imputation).toMatchObject({ text: "Combustible", code: null, source: "HISTORY" });
  });

  it("palabras: último recurso, confianza baja", () => {
    const s = suggestByRules({ ...base, activities: [{ code: "999999", description: "Venta de insumos y materiales para obras" }] });
    expect(s.imputation).toMatchObject({ code: "1.05.01.01", source: "KEYWORDS", confidence: "BAJA" });
  });

  it("sin actividades: sólo contrapartida; clientes nunca reciben cuenta de compras", () => {
    expect(suggestByRules(base)).toMatchObject({ imputation: null, counterpart: { code: "2.01.01.01" } });
    const sales = suggestByRules({ ...base, category: "SALES", activities: [fuel] });
    expect(sales.imputation).toBeNull();
    expect(sales.counterpart?.code).toBe("1.03.01.01");
  });

  it("candidatas por nombre, no por código: en el modelo B 5.01.01.02 es cargas sociales y no se usa para fletes", () => {
    const b = [...accounts, { code: "5.01.01.02", name: "Cargas sociales (personal operativo)" }];
    const s = suggestByRules({ ...base, accounts: b, activities: [{ code: "492110", description: "SERVICIO DE TRANSPORTE DE CARGA" }] });
    expect(s.imputation?.code).toBe("5.03.01.11");
    const a = [...accounts, { code: "5.01.01.02", name: "Fletes y acarreos sobre compras" }];
    expect(suggestByRules({ ...base, accounts: a, activities: [{ code: "492110", description: "x" }] }).imputation?.code).toBe("5.01.01.02");
  });

  it("servicios: ninguna división queda sin regla ni cae en mercaderías o insumos", () => {
    const divisions = ["33", "37", "38", "39", "49", "50", "51", "52", "53", "55", "56", "58", "59", "60", "61", "62", "63", "64", "65", "66", "68", "69", "70", "71", "72", "73", "74", "75", "77", "78", "79", "80", "81", "82", "84", "85", "86", "87", "88", "90", "91", "92", "93", "94", "95", "96"];
    for (const model of CHART_MODELS) {
      const plan = chartModelAccounts(model).filter((a) => isImputableCode(a.code));
      for (const d of divisions) {
        const pick = suggestByRules({ ...base, accounts: plan, activities: [{ code: `${d}0000`, description: "" }] }).imputation;
        expect(pick?.source, `${model} · ${d}`).toBe("DEFAULT_TABLE");
        expect(pick?.code, `${model} · ${d}`).toMatch(/^5\./);
      }
    }
    const services = chartModelAccounts("SERVICES").filter((a) => isImputableCode(a.code));
    expect(suggestByRules({ ...base, accounts: services, activities: [{ code: "501100", description: "SERVICIO DE TRANSPORTE MARÍTIMO DE PASAJEROS" }] }).imputation?.code).toBe("5.01.01.04");
  });

  it("prestador: subcontratación aunque la actividad diga otra cosa; la regla del cliente gana; sin la cuenta en el plan sigue la tabla", () => {
    const plan = chartModelAccounts("SERVICES").filter((a) => isImputableCode(a.code));
    const hotel = { code: "551022", description: "SERVICIOS DE ALOJAMIENTO EN HOTELES" };
    expect(suggestByRules({ ...base, accounts: plan, activities: [hotel], provider: true }).imputation).toMatchObject({ code: "5.01.01.04", source: "PROVIDER", confidence: "ALTA" });
    expect(suggestByRules({ ...base, accounts: plan, activities: [hotel] }).imputation?.code).toBe("5.01.01.06");
    expect(suggestByRules({ ...base, accounts: plan, activities: [hotel], provider: true, clientRules: [{ category: "PURCHASES", activityPrefix: "55", field: "IMPUTATION", accountCode: "5.03.01.11" }] }).imputation).toMatchObject({ code: "5.03.01.11", source: "CLIENT_RULE" });
    expect(suggestByRules({ ...base, activities: [fuel], provider: true }).imputation).toMatchObject({ code: "5.01.01.05", source: "DEFAULT_TABLE" });
  });

  it("tabla predeterminada: prefijos únicos de 2 a 6 dígitos", () => {
    const prefixes = DEFAULT_PURCHASE_RULES.map((r) => r.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const p of prefixes) expect(p).toMatch(/^\d{2,6}$/);
  });
});

describe("parseAccountRuleInput", () => {
  it("valida libro, campo, prefijo y cuenta", () => {
    expect(parseAccountRuleInput({ category: "PURCHASES", field: "IMPUTATION", activityPrefix: "64", accountCode: "5.04.01.01" }).ok).toBe(true);
    expect(parseAccountRuleInput({ category: "SALES", field: "IMPUTATION", activityPrefix: "64", accountCode: "x" })).toMatchObject({ ok: false, field: "field" });
    expect(parseAccountRuleInput({ category: "PURCHASES", field: "COUNTERPART", activityPrefix: "6", accountCode: "x" })).toMatchObject({ ok: false, field: "activityPrefix" });
    expect(parseAccountRuleInput({ category: "PURCHASES", field: "COUNTERPART", activityPrefix: "64", accountCode: "" })).toMatchObject({ ok: false, field: "accountCode" });
  });
});

describe("parseCounterpartyInput: actividades de ARCA", () => {
  const ok = { category: "PURCHASES", docType: 80, docNumber: "20111111112", name: "Proveedor" };
  it("acepta, recorta y quita duplicados", () => {
    const r = parseCounterpartyInput({ ...ok, arcaActivities: [{ code: " 473000 ", description: "  VENTA   DE COMBUSTIBLE " }, { code: "473000", description: "x" }] });
    expect(r.ok && r.data.arcaActivities).toEqual([{ code: "473000", description: "VENTA DE COMBUSTIBLE" }]);
  });
  it("sin el campo no se tocan; formas inválidas dan 422", () => {
    const r = parseCounterpartyInput(ok);
    expect(r.ok && "arcaActivities" in r.data).toBe(false);
    expect(parseCounterpartyInput({ ...ok, arcaActivities: [{ code: "abc", description: "x" }] })).toMatchObject({ ok: false, field: "arcaActivities" });
    expect(parseCounterpartyInput({ ...ok, arcaActivities: "x" })).toMatchObject({ ok: false, field: "arcaActivities" });
  });
});

describe("resolveCandidate: nombre exacto antes que comienzo del nombre", () => {
    it("«Tasas municipales» resuelve al gasto, no al pasivo «… a pagar» de código menor", () => {
        const plan = [
            { code: "2.04.04.01", name: "Tasas municipales a pagar" },
            { code: "5.03.01.09", name: "Tasas municipales" },
        ];
        expect(resolveCandidate(["Tasas municipales"], plan)?.code).toBe("5.03.01.09");
    });

    it("sin nombre exacto usa el comienzo del nombre (la de código menor) y respeta el orden de candidatas", () => {
        const plan = [
            { code: "5.04.01.01", name: "Gastos y comisiones bancarias y de billeteras" },
            { code: "5.03.01.11", name: "Gastos varios" },
        ];
        expect(resolveCandidate(["Gastos y comisiones bancarias"], plan)?.code).toBe("5.04.01.01");
        expect(resolveCandidate(["Comisiones de tarjetas", "Gastos varios"], plan)?.code).toBe("5.03.01.11");
        expect(resolveCandidate(["Inexistente"], plan)).toBeNull();
    });

    it("con los planes modelo reales, ninguna fila de la tabla cae en pasivo, patrimonio o ingresos; la 84 va a 5.03.01.09", () => {
        for (const model of CHART_MODELS) {
            const plan = chartModelAccounts(model).filter((a) => isImputableCode(a.code));
            for (const rule of DEFAULT_PURCHASE_RULES) {
                const acc = resolveCandidate(rule.accounts, plan);
                expect(acc, `${model} · ${rule.prefix}`).not.toBeNull();
                expect(acc!.code[0], `${model} · ${rule.prefix} → ${acc!.code} ${acc!.name}`).toMatch(/^[15]$/);
            }
            const r84 = DEFAULT_PURCHASE_RULES.find((r) => r.prefix === "84")!;
            expect(resolveCandidate(r84.accounts, plan)).toMatchObject({ code: "5.03.01.09", name: "Tasas municipales" });
        }
    });
});
