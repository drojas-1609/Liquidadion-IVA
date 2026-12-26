import { describe, it, expect } from "vitest";
import { D } from "@/lib/decimal";
import { accumulatedAfter, computeFixedAssets, fiscalYearsBetween, parseAssetFields, type FaAccount, type FaAsset, type FaInput } from "@/lib/eecc/fixed-assets";

// Datos sintéticos (sin datos reales): ejercicio 01/07/2024 – 30/06/2025.
const acc = (id: string, code: string, espGroup: FaAccount["espGroup"], expenseNature: FaAccount["expenseNature"] = null): FaAccount => ({ id, code, name: id, imputable: true, espGroup, expenseNature });
const ACCOUNTS: FaAccount[] = [
    acc("rod", "1.02.01.01", "FIXED_ASSETS"), acc("mue", "1.02.01.02", "FIXED_ASSETS"), acc("ter", "1.02.01.03", "FIXED_ASSETS"),
    acc("amI", "1.02.01.09", "FIXED_ASSETS"), acc("sof", "1.02.02.01", "INTANGIBLES"), acc("amII", "1.02.02.09", "INTANGIBLES"),
    acc("gas", "5.01.01.01", "RESULT", "DEPRECIATION"), acc("baj", "5.02.01.01", "RESULT"),
];
const asset = (p: Partial<FaAsset> & Pick<FaAsset, "id" | "acquisitionDate" | "cost" | "usefulLifeYears" | "assetAccountId">): FaAsset => ({
    annex: "I", category: "Rodados", description: p.id, accumulatedAccountId: "amI", expenseAccountId: "gas", disposalDate: null, disposalAccountId: null, ...p,
});
const ASSETS: FaAsset[] = [
    asset({ id: "A", acquisitionDate: "2022-08-15", cost: D("1000"), usefulLifeYears: 3, assetAccountId: "rod" }),
    asset({ id: "B", category: "Muebles y útiles", acquisitionDate: "2025-03-10", cost: D("1200"), usefulLifeYears: 10, assetAccountId: "mue" }),
    asset({ id: "C", acquisitionDate: "2023-01-20", cost: D("900"), usefulLifeYears: 5, assetAccountId: "rod", disposalDate: "2025-02-01", disposalAccountId: "baj" }),
    asset({ id: "D", category: "Terrenos", acquisitionDate: "2020-05-01", cost: D("5000"), usefulLifeYears: 0, assetAccountId: "ter", accumulatedAccountId: null, expenseAccountId: null }),
    asset({ id: "E", acquisitionDate: "2019-01-01", cost: D("777"), usefulLifeYears: 5, assetAccountId: "rod", disposalDate: "2024-06-30", disposalAccountId: "baj" }),
    asset({ id: "F", annex: "II", category: "Software", acquisitionDate: "2024-07-01", cost: D("300"), usefulLifeYears: 3, assetAccountId: "sof", accumulatedAccountId: "amII" }),
    asset({ id: "G", acquisitionDate: "2025-07-01", cost: D("999"), usefulLifeYears: 5, assetAccountId: "rod" }),
];
const INDICES = new Map([["2025-06", D("200")], ["2022-08", D("50")], ["2025-03", D("160")], ["2023-01", D("80")], ["2020-05", D("20")], ["2024-07", D("100")]]);
// Mayor histórico al cierre antes del asiento: A + C en rodados; amortizaciones acumuladas al inicio.
const LEDGER = new Map([["rod", D("1900")], ["mue", D("1200")], ["ter", D("5000")], ["sof", D("300")], ["amI", D("-1026.67")], ["amII", D("0")]]);
const input = (over: Partial<FaInput> = {}): FaInput => ({ fiscalYear: { startDate: "2024-07-01", endDate: "2025-06-30" }, assets: ASSETS, accounts: ACCOUNTS, indices: INDICES, ledgerBalances: LEDGER, ...over });
const txt = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, (v as { toFixed: (n: number) => string }).toFixed(2)]));

describe("bienes de uso · ejercicios y amortización acumulada", () => {
    it("cuenta ejercicios de 12 meses con el día de inicio del ejercicio", () => {
        expect(fiscalYearsBetween("2022-08-15", "2024-07-01")).toBe(2);
        expect(fiscalYearsBetween("2024-06-30", "2024-07-01")).toBe(1);
        expect(fiscalYearsBetween("2024-07-01", "2024-07-01")).toBe(0);
        expect(fiscalYearsBetween("2023-12-31", "2024-01-01")).toBe(1);
    });
    it("lineal con año completo; el último año absorbe el redondeo", () => {
        expect(accumulatedAfter(D("1000"), 3, 1).toFixed(2)).toBe("333.33");
        expect(accumulatedAfter(D("1000"), 3, 2).toFixed(2)).toBe("666.67");
        expect(accumulatedAfter(D("1000"), 3, 3).toFixed(2)).toBe("1000.00");
        expect(accumulatedAfter(D("1000"), 3, 7).toFixed(2)).toBe("1000.00");
        expect(accumulatedAfter(D("5000"), 0, 4).toFixed(2)).toBe("0.00");
    });
});

describe("bienes de uso · anexos, asiento y control", () => {
    const r = computeFixedAssets(input());

    it("incluye sólo los bienes vigentes en el ejercicio y su situación", () => {
        expect(r.details.map((d) => [d.assetId, d.status, d.yearsBefore])).toEqual([
            ["D", "ACTIVE", 5], ["A", "ACTIVE", 2], ["C", "DISPOSED", 2], ["F", "ADDED", 0], ["B", "ADDED", 0],
        ]);
    });

    it("columnas del Anexo I por rubro (histórico)", () => {
        const rod = r.rows.find((x) => x.annex === "I" && x.category === "Rodados")!;
        expect(txt(rod.historic)).toEqual({
            costStart: "1900.00", additions: "0.00", disposals: "900.00", costEnd: "1000.00",
            accumStart: "1026.67", accumDisposals: "360.00", depreciation: "333.33", accumEnd: "1000.00",
            netEnd: "0.00", netStart: "873.33",
        });
        expect(txt(r.totals.I.historic)).toMatchObject({ costEnd: "7200.00", depreciation: "453.33", accumEnd: "1120.00", netEnd: "6080.00" });
        expect(txt(r.totals.II.historic)).toMatchObject({ additions: "300.00", depreciation: "100.00", netEnd: "200.00" });
    });

    it("en moneda de cierre: cada bien desde su mes de alta", () => {
        const a = r.details.find((d) => d.assetId === "A")!;
        expect(a.coefficient?.toFixed(4)).toBe("4.0000");
        expect(txt(a.restated!)).toMatchObject({ costEnd: "4000.00", accumStart: "2666.67", depreciation: "1333.33", netEnd: "0.00" });
        const b = r.details.find((d) => d.assetId === "B")!;
        expect(txt(b.restated!)).toMatchObject({ additions: "1500.00", depreciation: "150.00" });
        // D 5000×10 + A 4000 + B 1500 (C dado de baja).
        expect(txt(r.totals.I.restated!)).toMatchObject({ costEnd: "55500.00" });
    });

    it("asiento: amortización del ejercicio y baja con su resultado, balanceado", () => {
        const lines = r.entryLines.map((l) => [l.accountId, l.debit.toFixed(2), l.credit.toFixed(2), l.memo]);
        expect(lines).toEqual([
            ["amI", "360.00", "0.00", "Baja de bienes"],
            ["gas", "553.33", "0.00", "Amortización del ejercicio"],
            ["baj", "540.00", "0.00", "Baja de bienes"],
            ["rod", "0.00", "900.00", "Baja de bienes"],
            ["amI", "0.00", "453.33", "Amortización del ejercicio"],
            ["amII", "0.00", "100.00", "Amortización del ejercicio"],
        ]);
        const d = r.entryLines.reduce((s, l) => s.add(l.debit), D(0));
        const c = r.entryLines.reduce((s, l) => s.add(l.credit), D(0));
        expect(d.toFixed(2)).toBe(c.toFixed(2));
    });

    it("partidas del asiento por mes de origen (para el AXI)", () => {
        expect(r.originLines.filter((l) => l.accountId === "gas").map((l) => [l.originMonth, l.amount.toFixed(2)])).toEqual([["2022-08", "333.33"], ["2024-07", "100.00"], ["2025-03", "120.00"]]);
        expect(r.originLines.filter((l) => l.accountId === "baj").map((l) => [l.originMonth, l.amount.toFixed(2)])).toEqual([["2023-01", "540.00"]]);
    });

    it("el mayor con el asiento coincide con el anexo; sin bloqueos", () => {
        expect(r.ledger.every((l) => l.difference.isZero())).toBe(true);
        expect(r.blocked).toBe(false);
        expect(r.issues).toEqual([]);
    });

    it("avisa diferencias con el mayor, índices faltantes y bajas sin cuenta de resultado", () => {
        const assets = ASSETS.map((a) => (a.id === "C" ? { ...a, disposalAccountId: null } : a));
        const x = computeFixedAssets(input({ assets, indices: new Map([...INDICES].filter(([m]) => m !== "2025-03")) }));
        expect(x.issues.map((i) => i.code).sort()).toEqual(["DISPOSAL_NOT_POSTED", "INDEX_MISSING", "LEDGER_DIFFERENCE", "LEDGER_DIFFERENCE"]);
        expect(x.totals.I.restated).toBeNull();
        expect(x.entryLines.some((l) => l.memo === "Baja de bienes")).toBe(false);
        expect(x.blocked).toBe(false);
    });

    it("bloquea cuentas fuera del plan o no imputables", () => {
        const x = computeFixedAssets(input({ accounts: ACCOUNTS.map((a) => (a.id === "gas" ? { ...a, imputable: false } : a)).filter((a) => a.id !== "amII") }));
        expect(x.blocked).toBe(true);
        expect(x.issues.filter((i) => i.level === "BLOCK").map((i) => i.code).sort()).toEqual(["ACCOUNT_NOT_IMPUTABLE", "ACCOUNT_NOT_IMPUTABLE", "ACCOUNT_NOT_IMPUTABLE", "ACCOUNT_NOT_IMPUTABLE", "ACCOUNT_UNKNOWN"]);
    });
});

describe("bienes de uso · ficha del bien", () => {
    const ok = { annex: "I", category: " Rodados ", description: "Utilitario", acquisitionDate: "2024-02-29", cost: "1500.5", usefulLifeYears: "5", assetAccountId: "rod", accumulatedAccountId: "amI", expenseAccountId: "gas" };
    it("normaliza los campos válidos", () => {
        const p = parseAssetFields(ok);
        expect(p.ok && { ...p.value, cost: p.value.cost.toFixed(2) }).toEqual({ annex: "I", category: "Rodados", description: "Utilitario", acquisitionDate: "2024-02-29", cost: "1500.50", usefulLifeYears: 5, assetAccountId: "rod", accumulatedAccountId: "amI", expenseAccountId: "gas", disposalDate: null, disposalAccountId: null, disposalPrice: null, carCap: null, invoices: [] });
    });
    it.each([
        [{ annex: "III" }, "annex"], [{ category: "" }, "category"], [{ acquisitionDate: "2023-02-29" }, "acquisitionDate"],
        [{ cost: "0" }, "cost"], [{ cost: "1.234" }, "cost"], [{ usefulLifeYears: 101 }, "usefulLifeYears"],
        [{ accumulatedAccountId: "" }, "accumulatedAccountId"], [{ disposalDate: "2024-01-01" }, "disposalDate"],
    ])("rechaza %j", (patch, field) => {
        const p = parseAssetFields({ ...ok, ...patch });
        expect(p.ok ? null : p.field).toBe(field);
    });
    it("vida útil 0 no exige cuentas de amortización", () => {
        const p = parseAssetFields({ ...ok, usefulLifeYears: 0, accumulatedAccountId: null, expenseAccountId: null });
        expect(p.ok).toBe(true);
    });
});
