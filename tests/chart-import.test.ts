import { describe, it, expect } from "vitest";
import { buildHierarchy, mapToAppStructure, parseChartSheet, planChartImport, suggestRoles, type ExistingAccount } from "@/lib/accounting/chart-import";
import { isAccountCode, isImputableCode } from "@/lib/accounting/chart-models";
import { translateLegacyCodes } from "@/lib/accounting/opening";

// Plan ficticio de «otro sistema» (códigos por segmentos con dígito único).
const SHEET: unknown[][] = [
    ["Plan de cuentas exportado"],
    [],
    ["Código", "Descripción", "Imputable"],
    ["1", "ACTIVO", "N"],
    ["1.1", "Caja y bancos", "N"],
    ["1.1.01", "Caja", "S"],
    ["1.1.02", "Banco Nación cta. cte.", "S"],
    ["1.2", "Créditos por ventas", "N"],
    ["1.2.01", "Deudores por ventas", "S"],
    ["1.2.02", "Créditos fiscales", "N"],
    ["1.2.02.01", "IVA crédito fiscal", "S"],
    ["1.2.02.02", "IVA percepciones sufridas", "S"],
    ["2", "PASIVO", "N"],
    ["2.1", "Deudas comerciales", "N"],
    ["2.1.01", "Proveedores", "S"],
    ["2.2", "Deudas fiscales", "N"],
    ["2.2.01", "IVA débito fiscal", "S"],
    ["3", "PATRIMONIO NETO", "N"],
    ["3.1", "Capital", "N"],
    ["3.1.01", "Capital social", "S"],
    ["4", "INGRESOS", "N"],
    ["4.1", "Ventas", "N"],
    ["4.1.01", "Ventas gravadas", "S"],
    ["5", "EGRESOS", "N"],
    ["5.1", "Gastos de administración", "N"],
    ["5.1.01", "Honorarios profesionales", "S"],
    ["5.1.02", "Alquileres", "S"],
];

describe("parseChartSheet", () => {
    it("encuentra el encabezado y lee códigos, nombres e imputable", () => {
        const r = parseChartSheet(SHEET);
        expect(r.issues).toEqual([]);
        expect(r.accounts).toHaveLength(24);
        expect(r.accounts[0]).toEqual({ legacyCode: "1", name: "ACTIVO", imputable: false, row: 4 });
        expect(r.accounts[2]).toMatchObject({ legacyCode: "1.1.01", imputable: true });
    });
    it("informa códigos repetidos, inválidos y cuentas sin nombre, y sigue", () => {
        const r = parseChartSheet([["Cod.", "Cuenta"], ["1", "Activo"], ["1", "Otra"], ["=SUM(A1)", "x"], ["11", ""]]);
        expect(r.accounts).toHaveLength(1);
        expect(r.issues.map((i) => i.row)).toEqual([3, 4, 5]);
    });
    it("sin encabezado reconocible devuelve un aviso", () => {
        expect(parseChartSheet([["a", "b"]]).issues[0].message).toMatch(/encabezado/);
    });
});

describe("buildHierarchy", () => {
    it("por segmentos y por prefijo de dígitos", () => {
        const seg = buildHierarchy(parseChartSheet(SHEET).accounts);
        expect(seg.get("1.2.02.01")).toBe("1.2.02");
        expect(seg.get("1")).toBeNull();
        const digits = buildHierarchy([
            { legacyCode: "1", name: "Activo", imputable: null, row: 1 },
            { legacyCode: "11", name: "Disponibilidades", imputable: null, row: 2 },
            { legacyCode: "1101", name: "Caja", imputable: null, row: 3 },
            { legacyCode: "110101", name: "Caja chica", imputable: null, row: 4 },
        ]);
        expect(digits.get("110101")).toBe("1101");
        expect(digits.get("11")).toBe("1");
    });
});

describe("mapToAppStructure", () => {
    const { accounts, issues, renumbered } = mapToAppStructure(parseChartSheet(SHEET).accounts);
    it("renumera a capítulo · rubro · cuenta y guarda el código anterior", () => {
        expect(renumbered).toBe(true);
        expect(issues).toEqual([]);
        for (const a of accounts) {
            expect(isAccountCode(a.code)).toBe(true);
            expect(a.imputable).toBe(isImputableCode(a.code));
        }
        const by = new Map(accounts.map((a) => [a.legacyCode, a]));
        expect(by.get("1")?.code).toBe("1");
        expect(by.get("1.1")?.code).toBe("1.01");
        expect(by.get("1.1.01")?.code).toBe("1.01.01.01");
        expect(by.get("1.1.02")?.code).toBe("1.01.01.02");
        // Las imputables directas del rubro forman el grupo 01; el subgrupo «Créditos fiscales» se aplana en el grupo 02.
        expect(by.get("1.2.01")?.code).toBe("1.02.01.01");
        expect(by.get("1.2.02.01")?.code).toBe("1.02.02.01");
        expect(by.get("1.2.02.02")?.code).toBe("1.02.02.02");
        expect(by.has("1.2.02")).toBe(false);
        expect(by.get("5.1.02")?.code).toBe("5.01.01.02");
        expect(new Set(accounts.map((a) => a.code)).size).toBe(accounts.length);
    });
    it("conserva los códigos si ya tienen la estructura de la app", () => {
        const r = mapToAppStructure(parseChartSheet([["Código", "Cuenta"], ["1", "ACTIVO"], ["1.01", "Caja y bancos"], ["1.01.01.01", "Caja"]]).accounts);
        expect(r.renumbered).toBe(false);
        expect(r.accounts.map((a) => [a.code, a.imputable, a.legacyCode])).toEqual([["1", false, null], ["1.01", false, null], ["1.01.01.01", true, null]]);
    });
    it("ubica el capítulo por nombre cuando el número no coincide", () => {
        const r = mapToAppStructure(parseChartSheet([["Código", "Cuenta"], ["6", "Egresos"], ["6.1", "Gastos"], ["6.1.1", "Luz"]]).accounts);
        expect(r.accounts.map((a) => a.code)).toEqual(["5", "5.01", "5.01.01.01"]);
    });
    it("una imputable colgada del capítulo va a un rubro «General»", () => {
        const r = mapToAppStructure(parseChartSheet([["Código", "Cuenta"], ["1", "Activo"], ["1.1", "Caja"]]).accounts);
        expect(r.accounts.map((a) => [a.code, a.name])).toEqual([["1", "Activo"], ["1.01", "Activo - General"], ["1.01.01.01", "Caja"]]);
    });
});

describe("suggestRoles", () => {
    it("sugiere los usos automáticos por nombre, sin repetir", () => {
        const roles = new Map(suggestRoles(mapToAppStructure(parseChartSheet(SHEET).accounts).accounts).filter((a) => a.role).map((a) => [a.role, a.legacyCode]));
        expect(roles.get("CASH")).toBe("1.1.01");
        expect(roles.get("CUSTOMERS")).toBe("1.2.01");
        expect(roles.get("VAT_CREDIT")).toBe("1.2.02.01");
        expect(roles.get("SUPPLIERS")).toBe("2.1.01");
        expect(roles.get("VAT_DEBIT")).toBe("2.2.01");
        expect(roles.get("SALES_TAXED")).toBe("4.1.01");
    });
});

describe("planChartImport", () => {
    const mapped = mapToAppStructure(parseChartSheet(SHEET).accounts);
    const existing: ExistingAccount[] = [
        { id: "a1", code: "1", name: "ACTIVO", imputable: false, role: null, legacyCode: null },
        { id: "a2", code: "1.01", name: "Caja y Bancos", imputable: false, role: null, legacyCode: null },
        { id: "a3", code: "1.01.01.01", name: "Caja", imputable: true, role: "CASH", legacyCode: null },
        { id: "a4", code: "1.01.01.02", name: "Banco cuenta corriente", imputable: true, role: "BANK", legacyCode: null },
    ];
    it("sin uso del plan: reemplaza todo con usos sugeridos", () => {
        const p = planChartImport(mapped.accounts, existing, [], true);
        expect(p.mode).toBe("REPLACE");
        expect(p.remove).toBe(4);
        expect(p.create).toHaveLength(mapped.accounts.length);
        expect(p.create.some((a) => a.role === "CUSTOMERS")).toBe(true);
    });
    it("con asientos: agrega lo que falta, vincula por nombre y no pisa códigos", () => {
        const p = planChartImport(mapped.accounts, existing, ["3 líneas de asientos"], true);
        expect(p.mode).toBe("ADD");
        expect(p.reason).toMatch(/3 líneas de asientos/);
        // «Caja y bancos» y «Caja» se vinculan con las existentes (código anterior, sin renombrar).
        expect(p.update).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "a2", legacyCode: "1.1", newName: null }),
            expect.objectContaining({ id: "a3", legacyCode: "1.1.01", newName: null }),
        ]));
        const codes = p.create.map((a) => a.code);
        expect(codes).not.toContain("1.01.01.01");
        expect(codes).not.toContain("1.01.01.02");
        // El banco importado entra en el primer código libre del rubro existente.
        expect(p.create.find((a) => a.legacyCode === "1.1.02")?.code).toBe("1.01.01.03");
        // CASH ya está asignado: no se sugiere de nuevo.
        expect(p.create.filter((a) => a.role === "CASH")).toHaveLength(0);
        expect(new Set(codes).size).toBe(codes.length);
    });
    it("reimportar el mismo plan no crea nada y actualiza nombres por código anterior", () => {
        const first = planChartImport(mapped.accounts, [], [], true).create;
        const existing2: ExistingAccount[] = first.map((a, i) => ({ id: `x${i}`, code: a.code, name: a.name, imputable: a.imputable, role: a.role, legacyCode: a.legacyCode }));
        const renamed = mapped.accounts.map((a) => (a.legacyCode === "5.1.02" ? { ...a, name: "Alquileres de oficina" } : a));
        const p = planChartImport(renamed, existing2, ["1 cuentas bancarias o tarjetas"], true);
        expect(p.create).toEqual([]);
        expect(p.update).toEqual([expect.objectContaining({ code: "5.01.01.02", newName: "Alquileres de oficina" })]);
    });
});

describe("translateLegacyCodes (apertura con códigos anteriores)", () => {
    const plan = [
        { code: "1.01.01.01", legacyCode: "1101" },
        { code: "1.01.02.01", legacyCode: "1.01.03.01" }, // código anterior que coincide con otra cuenta actual
        { code: "1.01.03.01", legacyCode: null },
        { code: "2.01.01.01", legacyCode: "2101" },
        { code: "2.01.01.02", legacyCode: "2101" }, // repetido entre dos importaciones
    ];
    it("traduce los únicos y avisa los ambiguos sin traducirlos", () => {
        const r = translateLegacyCodes([{ accountCode: "1101" }, { accountCode: "1.01.03.01" }, { accountCode: "2101" }, { accountCode: "1.01.01.01" }], plan);
        expect(r.lines.map((l) => l.accountCode)).toEqual(["1.01.01.01", "1.01.03.01", "2101", "1.01.01.01"]);
        expect(r.issues.map((i) => i.row)).toEqual([2, 3]);
    });
});
