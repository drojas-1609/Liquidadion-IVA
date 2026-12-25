import { describe, expect, it } from "vitest";
import { COMPANY_SCALE, computeCompany, defaultExposure, parseCompanyData, type CompanyInput } from "@/lib/income-tax/company";
import { addMonths, EMPTY_COMPANY, isBankTax, type CompanyData } from "@/lib/income-tax/company-types";

/** Datos sintéticos. Índices: 100 % en 36 meses y 25 % en el año, para controlar a mano. */
const input = (over: Partial<CompanyInput> = {}): CompanyInput => ({
    startDate: "2026-01-01", endDate: "2026-12-31", simple: false,
    adjusted: { preTax: "1000000.00", tax: "0.00" }, historic: { preTax: "1000000.00" }, opening: [],
    indexes: { "2023-12": "100", "2025-12": "160", "2026-06": "160", "2026-12": "200" }, partners: [], bankTax: { expense: "0.00", asset: "0.00" }, ...over,
});
const run = (i: Partial<CompanyInput> = {}, d: Partial<CompanyData> = {}) => computeCompany(input(i), { ...EMPTY_COMPANY, ...d });
const step = (r: ReturnType<typeof run>, label: string) => r.steps.find((s) => s.label.startsWith(label))?.amount;

describe("Ganancias de sociedades", () => {
    it("la escala de cada año es continua entre tramos", () => {
        for (const rows of Object.values(COMPANY_SCALE)) for (let i = 1; i < rows.length; i++) {
            const [from, fixed] = rows[i].map(Number), [f0, x0, r0] = rows[i - 1].map(Number);
            expect(Math.abs(x0 + (from - f0) * r0 / 100 - fixed)).toBeLessThan(0.02);
        }
    });
    it("saca el impuesto registrado y el ajuste por inflación contable", () => {
        const r = run({ adjusted: { preTax: "700000.00", tax: "150000.00" }, historic: { preTax: "1000000.00" } });
        expect(step(r, "Resultado del ejercicio")).toBe("550000.00");
        expect(step(r, "Se saca el ajuste")).toBe("300000.00");
        expect(r.result).toBe("1000000.00");
        expect(r.tax).toBe("250000.00");
    });
    it("usa la escala del año de inicio y su segundo tramo", () => {
        const big = { preTax: "233514185.74" };
        expect(run({ adjusted: { ...big, tax: "0" }, historic: big }).tax).toBe("63378546.43");
        expect(run({ startDate: "2025-07-01", endDate: "2026-06-30", adjusted: { ...big, tax: "0" }, historic: big }).tax).toBe("64970276.96");
        const old = run({ startDate: "2020-01-01" });
        expect(old.tax).toBeNull();
        expect(old.notes.join()).toContain("no tiene la escala");
    });
    describe("ajuste por inflación impositivo", () => {
        const opening = [
            { id: "caja", code: "1", name: "Caja", group: "CASH_BANKS" as const, related: false, amount: "500000.00" },
            { id: "auto", code: "2", name: "Rodados", group: "FIXED_ASSETS" as const, related: false, amount: "900000.00" },
            { id: "prov", code: "3", name: "Proveedores", group: "TRADE_PAYABLES" as const, related: false, amount: "-100000.00" },
        ];
        const above = { "2023-12": "90", "2025-12": "160", "2026-06": "160", "2026-12": "200" };
        it("no corresponde con el 100 % justo o menos", () => expect(run({ opening }).inflation.applies).toBe(false));
        it("estático: más activo que pasivo expuesto da pérdida", () => {
            const r = run({ opening, indexes: above });
            expect(r.inflation.exposed).toBe("400000.00");
            expect(step(r, "Ajuste por inflación impositivo: estático")).toBe("-100000.00");
            expect(r.result).toBe("900000.00");
        });
        it("respeta lo que cambió el estudio y suma los bienes vendidos", () => {
            const r = run({ opening, indexes: above }, { exposed: { caja: false }, soldAssets: "20000.00" });
            expect(step(r, "Ajuste por inflación impositivo: estático")).toBe("20000.00");
        });
        it("dinámico: las compras suman, los aportes restan", () => {
            const r = run({ indexes: above }, { movements: [{ kind: "PURCHASE", month: "2026-06", amount: "80000.00", note: "" }, { kind: "CONTRIBUTION", month: "2026-06", amount: "40000.00", note: "" }, { kind: "DIVIDEND", month: "2026-12", amount: "999.00", note: "" }] });
            expect(step(r, "Ajuste por inflación impositivo: dinámico")).toBe("10000.00");
        });
        it("sin índices o sin apertura, avisa y no inventa", () => {
            expect(run({ indexes: {} }).inflation.applies).toBeNull();
            expect(run({ indexes: above, opening: null }).notes.join()).toContain("no tiene apertura histórica");
        });
        it("propone qué cuentas se computan", () => {
            expect(defaultExposure({ group: "TAX_CREDITS", name: "Anticipos de Ganancias", related: false })).toEqual({ exposed: false, review: true });
            expect(defaultExposure({ group: "TAX_CREDITS", name: "IVA saldo técnico", related: false })).toEqual({ exposed: true, review: false });
            expect(defaultExposure({ group: "OTHER_PAYABLES", name: "Socio", related: true }).review).toBe(true);
            for (const [group, name] of [["TAX_PAYABLES", "Impuesto a las ganancias a pagar"], ["TAX_CREDITS", "Crédito fiscal Ley 25413"], ["INVESTMENTS", "Fondo Común de Inversión"]] as const) expect(defaultExposure({ group, name, related: false }), name).toEqual({ exposed: false, review: true });
            expect(defaultExposure({ group: "TAX_PAYABLES", name: "IVA a pagar", related: false })).toEqual({ exposed: true, review: false });
            expect(defaultExposure({ group: "INVESTMENTS", name: "Plazo fijo", related: false })).toEqual({ exposed: true, review: true });
            expect(defaultExposure({ group: "OTHER_PAYABLES", name: "Provisión honorarios Directores", related: false })).toEqual({ exposed: true, review: true });
        });
    });
    it("honorarios: el tope y el impuesto cierran entre sí", () => {
        // T = 0,25 × (1.600.000 − H) y H = 0,25 × (1.600.000 − T)  →  H = T = 320.000. Los 600.000 ya eran gasto en el balance.
        const r = run({}, { directors: { amount: "600000.00", people: 2, booked: true } });
        expect(step(r, "Honorarios")).toBe("280000.00");
        expect(r.tax).toBe("320000.00");
        // Da lo mismo que estén o no registrados: la utilidad antes de honorarios es la misma.
        const unbooked = run({ adjusted: { preTax: "1600000.00", tax: "0" }, historic: { preTax: "1600000.00" } }, { directors: { amount: "600000.00", people: 2, booked: false } });
        expect(step(unbooked, "Honorarios")).toBe("-320000.00");
        expect(unbooked.tax).toBe("320000.00");
        expect(step(run({ adjusted: { preTax: "0", tax: "0" }, historic: { preTax: "0" } }, { directors: { amount: "600000.00", people: 2, booked: false } }), "Honorarios")).toBe("-25000.00");
    });
    it("donaciones hasta el 5 % de la ganancia neta", () => {
        const r = run({}, { donations: "200000.00" });
        expect(step(r, "Donaciones")).toBe("140000.00");
        expect(r.result).toBe("1140000.00");
    });
    it("pérdidas: primero la más vieja, actualiza desde 2025 y vence a los cinco años", () => {
        const r = run({}, { losses: { "2020-12": "5.00", "2021-12": "300000.00", "2025-12": "800000.00" } });
        expect(step(r, "Pérdida del cierre 12/2020")).toBeUndefined();
        expect(step(r, "Pérdida del cierre 12/2021")).toBe("-300000.00");
        expect(step(r, "Pérdida del cierre 12/2025")).toBe("-700000.00");
        expect(r.lossesLeft).toEqual({ "2025-12": "240000.00" });
        expect(r.tax).toBe("0.00");
    });
    it("el impuesto a los débitos no genera saldo a favor; las retenciones sí", () => {
        expect(run({}, { credits: { BANK_TAX: "300000.00" } }).balance).toBe("0.00");
        expect(run({}, { credits: { BANK_TAX: "50000.00", WITHHOLDING: "250000.00" } }).balance).toBe("-50000.00");
    });
    it("avisa cuando el impuesto a los débitos quedó como gasto y como pago a cuenta", () => {
        const twice = (BANK_TAX: string, bankTax = { expense: "67000.00", asset: "33000.00" }, over: Partial<CompanyInput> = {}) => run({ bankTax, ...over }, { credits: { BANK_TAX } }).bankTaxTwice;
        expect(twice("100000.00")).toBe("67000.00");
        expect(twice("60000.00")).toBe("27000.00");
        expect(twice("33000.00")).toBe("0.00");
        expect(twice("0.00")).toBe("0.00");
        // El sobrante de otro ejercicio no puede sumar más que el gasto.
        expect(twice("900000.00")).toBe("67000.00");
        expect(twice("100000.00", undefined, { simple: true })).toBe("0.00");
    });
    it("reconoce el impuesto a los débitos por el nombre", () => {
        for (const n of ["Impuesto a los débitos y créditos (no computable)", "Imp. Ley 25413", "Imp. Ley 25.412", "Imp. Déb. y Créd.", "Impuesto sobre los Créditos y Débitos", "IDCB"]) expect(isBankTax(n), n).toBe(true);
        for (const n of ["IVA débito y crédito fiscal", "Gastos bancarios", "Tarjetas de débito", "Impuesto a las ganancias"]) expect(isBankTax(n), n).toBe(false);
    });
    describe("sociedad simple", () => {
        const partners = [{ cuit: "20-11111111-2", name: "Uno", percent: "33.3333" }, { cuit: "27-11111111-4", name: "Dos", percent: "66.6667" }];
        it("reparte todo el resultado y suma los retiros a quien los hizo", () => {
            const r = run({ simple: true, partners }, { withdrawals: { "20-11111111-2": "100.00" } });
            expect(r.tax).toBeNull();
            expect(r.balance).toBeNull();
            expect(r.shares!.map((s) => s.total)).toEqual(["333433.00", "666667.00"]);
        });
        it("también reparte la pérdida", () => expect(run({ simple: true, partners, historic: { preTax: "-100.00" } }).shares!.map((s) => s.amount)).toEqual(["-33.33", "-66.67"]));
        it("sin el 100 % de las participaciones no reparte", () => expect(run({ simple: true, partners: partners.slice(1) }).shares).toBeNull());
        it("si optó, tributa como sociedad de capital", () => expect(run({ simple: true, partners }, { opted: true }).tax).toBe("250000.00"));
    });
    it("valida lo que llega", () => {
        expect(parseCompanyData(EMPTY_COMPANY).ok).toBe(true);
        for (const bad of [null, {}, { ...EMPTY_COMPANY, donations: "-1" }, { ...EMPTY_COMPANY, losses: { "2025-13": "1.00" } }, { ...EMPTY_COMPANY, credits: { toString: "1.00" } }, { ...EMPTY_COMPANY, adjustments: [{ kind: "OTHER", sign: "ADD", amount: "0.00", note: "" }] }, { ...EMPTY_COMPANY, movements: [{ kind: "PURCHASE", month: "2026-00", amount: "1.00", note: "" }] }]) expect(parseCompanyData(bad).ok).toBe(false);
    });
    it("suma meses", () => { expect(addMonths("2026-01", -1)).toBe("2025-12"); expect(addMonths("2026-12", -36)).toBe("2023-12"); });
});
