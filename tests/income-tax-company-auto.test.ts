import { describe, expect, it } from "vitest";
import { parseCompanyData } from "@/lib/income-tax/company";
import { applyCompanyAuto, type BookMovement, type CompanyAsset, type CompanyBooks } from "@/lib/income-tax/company-auto";
import { EMPTY_COMPANY, type CompanyData } from "@/lib/income-tax/company-types";
import { CAP_NOTE } from "@/lib/income-tax/monotributo-cap-types";

/** Datos sintéticos. */
const asset = (over: Partial<CompanyAsset> = {}): CompanyAsset => ({ id: "f1", name: "Torno", car: false, years: 10, depreciation: "100.00", update: "300.00", noIndex: false, ...over });
const movement = (over: Partial<BookMovement> = {}): BookMovement => ({ key: "E:e1", kind: "DIVIDEND", month: "2026-06", amount: "400.00", note: "Retiro", review: false, ...over });
const run = (books: Partial<CompanyBooks>, data: Partial<CompanyData> = {}) => applyCompanyAuto({ ...EMPTY_COMPANY, ...data }, { movements: [], assets: [], capExcess: "0.00", bankTax: { expense: "0.00", asset: "0.00" }, credits: { withholding: "0.00", perception: "0.00", national: "0.00", advance: "0.00", bankTaxUsed: "0.00", from: "2025-08-01", to: "2026-07-31" }, representation: "0.00", wages: "0.00", simple: false, withoutDepreciation: false, ...books });
const adjustments = (r: ReturnType<typeof run>) => r.full.adjustments.map((a) => [a.kind, a.sign, a.amount]);

describe("lo automático en sociedades", () => {
    it("la amortización actualizada resta, sin los autos; con baja del índice, suma", () => {
        expect(adjustments(run({ assets: [asset(), asset({ id: "f2", update: "50.00" })] }))).toEqual([["DEPRECIATION", "SUBTRACT", "350.00"]]);
        expect(adjustments(run({ assets: [asset({ update: "-20.00" })] }))).toEqual([["DEPRECIATION", "ADD", "20.00"]]);
    });
    it("un posible auto espera la decisión: con tope no se actualiza, sin tope sí", () => {
        const assets = [asset({ car: true, name: "Rodado" })], waiting = run({ assets });
        expect([adjustments(waiting), waiting.view.waiting, waiting.view.missing.length]).toEqual([[], ["f1"], 1]);
        const car = run({ assets }, { cars: [{ assetId: "f1", name: "Rodado", depreciation: "100.00", years: 5, expenses: "0.00" }] });
        expect([adjustments(car), car.view.missing]).toEqual([[], []]);
        expect(adjustments(run({ assets }, { uncapped: ["f1"] }))).toEqual([["DEPRECIATION", "SUBTRACT", "300.00"]]);
    });
    it("la corrección manda, y en cero lo descarta sin sacarlo de la vista", () => {
        const fixed = run({ assets: [asset()], capExcess: "80.00" }, { auto: { DEPRECIATION: "250.00", CAP: "0.00" } });
        expect(adjustments(fixed)).toEqual([["DEPRECIATION", "SUBTRACT", "250.00"]]);
        expect(fixed.view.items).toMatchObject([{ auto: "300.00", used: "250.00", corrected: true }, { auto: "80.00", used: "0.00", corrected: true }]);
    });
    it("no repite lo que el estudio ya había cargado a mano", () => {
        const data: Partial<CompanyData> = {
            adjustments: [{ kind: "DEPRECIATION", sign: "SUBTRACT", amount: "290.00", note: "Actualización por IPC" }, { kind: "NOT_DEDUCTIBLE", sign: "ADD", amount: "30.00", note: CAP_NOTE }],
            movements: [{ kind: "WITHDRAWAL", month: "2026-06", amount: "400.00", note: "Otro detalle" }],
        };
        const r = run({ assets: [asset()], capExcess: "80.00", movements: [movement(), movement({ key: "E:e2" })] }, data);
        expect(adjustments(r).slice(2)).toEqual([["NOT_DEDUCTIBLE", "ADD", "50.00"]]);
        // Dos retiros iguales en los libros y uno cargado: entra el otro.
        expect(r.full.movements.map((m) => m.kind)).toEqual(["WITHDRAWAL", "DIVIDEND"]);
    });
    it("el impuesto a los débitos: crédito desde el activo, y vuelve a la ganancia lo que también quedó como gasto", () => {
        const bankTax = { expense: "67.00", asset: "33.00" };
        const credit = (data: Partial<CompanyData>, over: Partial<CompanyBooks> = {}) => { const r = run({ bankTax, ...over }, data); return [r.full.credits.BANK_TAX, adjustments(r).map((a) => a[2])]; };
        expect(credit({})).toEqual(["33.00", []]);
        expect(credit({ credits: { BANK_TAX: "100.00" } })).toEqual(["100.00", ["67.00"]]);
        expect(credit({ credits: { BANK_TAX: "60.00" } })).toEqual(["60.00", ["27.00"]]);
        expect(credit({ credits: { BANK_TAX: "0.00" } })).toEqual(["0.00", []]);
        expect(credit({ credits: { BANK_TAX: "60.00" }, adjustments: [{ kind: "NOT_DEDUCTIBLE", sign: "ADD", amount: "27.00", note: "Ley 25.413" }] })).toEqual(["60.00", ["27.00"]]);
        // Lo usado en anticipos no se vuelve a tomar en la declaración; la sociedad simple no tiene anticipos.
        const advances = { base: "", paid: { 1: { BANK_TAX: "20.00" } } };
        expect(credit({ advances })).toEqual(["13.00", []]);
        expect(credit({ advances }, { simple: true })).toEqual(["33.00", []]);
        expect(credit({ advances: { base: "", paid: { 1: { BANK_TAX: "50.00" } } } }, { bankTax: { expense: "80.00", asset: "0.00" } })).toEqual([undefined, ["50.00"]]);
    });
    it("un asiento que también mueve resultados no se computa hasta que el estudio escribe el importe", () => {
        const movements = [movement({ kind: "CONTRIBUTION", review: true })];
        expect(run({ movements }).full.movements).toEqual([]);
        expect(run({ movements }).view.items).toMatchObject([{ auto: "400.00", used: "0.00", corrected: false }]);
        expect(run({ movements }, { auto: { "E:e1": "150.00" } }).full.movements).toMatchObject([{ kind: "CONTRIBUTION", amount: "150.00" }]);
    });
    it("representación y sueldos salen de los libros si están vacíos; un cero escrito vale", () => {
        const books = { representation: "50.00", wages: "2000.00" };
        expect(run(books).full.representation).toEqual({ amount: "50.00", wages: "2000.00" });
        expect(run(books, { representation: { amount: "0.00", wages: "" } }).full.representation).toEqual({ amount: "0.00", wages: "2000.00" });
        expect(run({ representation: "50.00" }).view.missing.join()).toContain("no hay sueldos");
        expect(run({ representation: "-5.00" }).full.representation.amount).toBe("0.00");
    });
    it("avisa si falta el asiento de amortizaciones o un índice", () => {
        expect(run({ withoutDepreciation: true, assets: [asset({ noIndex: true, update: "0.00" })] }).view.missing).toHaveLength(2);
    });
    it("lee papeles viejos y rechaza lo inválido", () => {
        const old: Partial<CompanyData> = { ...EMPTY_COMPANY };
        delete old.auto; delete old.uncapped;
        expect(parseCompanyData(old)).toMatchObject({ ok: true, value: { auto: {}, uncapped: [] } });
        const now = { ...EMPTY_COMPANY, auto: { CAP: "0.00", "E:abc": "1.00" }, uncapped: ["f1"], credits: { BANK_TAX: "0.00" } };
        expect(parseCompanyData(now)).toEqual({ ok: true, value: now });
        for (const over of [{ auto: { OTRO: "1.00" } }, { auto: { CAP: "-1" } }, { uncapped: ["x y"] }, { credits: { PRIOR_BALANCE: "0.00" } }, { representation: { amount: "x", wages: "" } }]) expect(parseCompanyData({ ...EMPTY_COMPANY, ...over }).ok).toBe(false);
    });
});
