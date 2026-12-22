import { describe, it, expect } from "vitest";
import { chartModelAccounts, isImputableCode, CHART_MODELS } from "@/lib/accounting/chart-models";
import { baseline, changedAccounts, resultMessage } from "@/app/(app)/client/[id]/eecc/plan/attributes-editor";
import { suggestAttributes, missingAttributes, validateAttributes, chapterOf } from "@/lib/eecc/attributes";
import { EMPTY_ATTRIBUTES, ESP_GROUPS, EXPENSE_NATURES, type EeccAttributes } from "@/lib/eecc/catalog";
import { JURISDICTIONS, JURISDICTION_NORMS_V1 } from "@/lib/eecc/jurisdictions-v1";
import {
    EntityInputError, minuteOptions, validateAuditor, validateCapitalEvent, validateContribution, validateCorporate, validateFiscalYearEecc,
    validateMinute, validateOfficer, validatePartner, amount,
} from "@/lib/eecc/entity";
import { eeccReadiness, type ReadinessInput } from "@/lib/eecc/readiness";
import { hasUnsavedChanges, toBody } from "@/app/(app)/client/[id]/eecc/eecc-forms";

// CUIT ficticios con dígito verificador válido (sin datos reales).
const CUIT_A = "20-12345678-6";
const CUIT_B = "27-11111111-7";

function suggestFor(model: (typeof CHART_MODELS)[number]) {
    const accounts = chartModelAccounts(model);
    const names = new Map(accounts.map((a) => [a.code, a.name]));
    const out = new Map<string, EeccAttributes>();
    for (const a of accounts) {
        const s = suggestAttributes({ code: a.code, name: a.name, role: a.role ?? null, imputable: isImputableCode(a.code) }, names);
        if (s) out.set(a.code, s);
    }
    return out;
}

describe("EECC · sugerencia de atributos sobre los planes modelo", () => {
    for (const model of CHART_MODELS) {
        it(`${model}: toda cuenta imputable queda completa, salvo las partidas pendientes`, () => {
            const s = suggestFor(model);
            const incomplete = [...s].filter(([, a]) => missingAttributes(a).length > 0).map(([code]) => code);
            expect(incomplete).toEqual(["1.01.08.01"]);
            for (const [code, a] of s) expect(validateAttributes(a), code).toMatchObject({ ok: true });
        });
    }

    it("clasifica rubros, monetarias y anexos del plan comercial", () => {
        const s = suggestFor("COMMERCIAL");
        expect(s.get("1.01.01.01")).toMatchObject({ espGroup: "CASH_BANKS", termClass: "CURRENT", monetary: true, cashFlow: "CASH" });
        expect(s.get("1.02.02.02")).toMatchObject({ espGroup: "INVESTMENTS", monetary: false, annex: "VI" });
        expect(s.get("1.04.03.02")).toMatchObject({ espGroup: "TAX_CREDITS", monetary: true });
        expect(s.get("1.04.04.01")).toMatchObject({ espGroup: "OTHER_RECEIVABLES", monetary: false });
        expect(s.get("1.06.01.91")).toMatchObject({ espGroup: "FIXED_ASSETS", termClass: "NON_CURRENT", monetary: false, annex: "I" });
        expect(s.get("1.07.01.01")).toMatchObject({ espGroup: "INTANGIBLES", annex: "II" });
        expect(s.get("2.05.01.02")).toMatchObject({ espGroup: "OTHER_PAYABLES", relatedParty: true, annex: "V", cashFlow: "FINANCING" });
        expect(s.get("3.01.01.02")).toMatchObject({ espGroup: "EQ_CAPITAL_ADJ", termClass: null, monetary: false });
        expect(s.get("1.01.08.01")).toMatchObject({ espGroup: null });
    });

    it("clasifica el estado de resultados y el Anexo IV", () => {
        const s = suggestFor("COMMERCIAL");
        expect(s.get("4.01.01.01")).toMatchObject({ espGroup: "RESULT", erGroup: "SALES", expenseFunction: null });
        expect(s.get("5.01.01.01")).toMatchObject({ erGroup: "COST", expenseNature: null, annex: "III" });
        expect(s.get("5.02.01.03")).toMatchObject({ erGroup: "SELLING", expenseFunction: "SELLING", expenseNature: "IIBB" });
        expect(s.get("5.03.01.10")).toMatchObject({ erGroup: "ADMIN", expenseNature: "DEPRECIATION" });
        expect(s.get("5.03.01.11")).toMatchObject({ expenseNature: "SUNDRY_ADMIN" });
        expect(s.get("5.04.01.01")).toMatchObject({ erGroup: "FIN_HOLDING", expenseFunction: "FINANCING", expenseNature: "BANK_EXPENSES" });
        expect(s.get("5.05.01.01")).toMatchObject({ erGroup: "INCOME_TAX" });
        expect(suggestFor("SERVICES").get("5.01.01.04")).toMatchObject({ erGroup: "COST", expenseNature: "SUBCONTRACTS" });
    });

    it("lee el capítulo por nombre antes que por número (planes importados)", () => {
        expect(chapterOf("PASIVO", "1")).toBe("LIABILITY");
        expect(chapterOf("Resultados negativos", "4")).toBe("EXPENSE");
        expect(chapterOf("", "3")).toBe("EQUITY");
        expect(suggestAttributes({ code: "1", name: "ACTIVO", role: null, imputable: false }, new Map())).toBeNull();
    });
});

describe("EECC · validación de atributos", () => {
    it("rechaza valores fuera del catálogo y campos extra", () => {
        expect(validateAttributes({ espGroup: "CAJA" })).toMatchObject({ ok: false, field: "espGroup" });
        expect(validateAttributes({ foo: 1 })).toMatchObject({ ok: false, field: "foo" });
        expect(validateAttributes({ monetary: "si" })).toMatchObject({ ok: false, field: "monetary" });
    });
    it("exige coherencia entre rubro, renglón y anexo", () => {
        expect(validateAttributes({ espGroup: "RESULT", termClass: "CURRENT" })).toMatchObject({ ok: false, field: "termClass" });
        expect(validateAttributes({ espGroup: "CASH_BANKS", erGroup: "SALES" })).toMatchObject({ ok: false, field: "erGroup" });
        expect(validateAttributes({ espGroup: "EQ_CAPITAL", termClass: "CURRENT" })).toMatchObject({ ok: false, field: "termClass" });
        expect(validateAttributes({ espGroup: "INVENTORIES", annex: "I" })).toMatchObject({ ok: false, field: "annex" });
        expect(validateAttributes({ espGroup: "OTHER_PAYABLES", annex: "V" })).toMatchObject({ ok: false, field: "annex" });
        expect(validateAttributes({ espGroup: "RESULT", erGroup: "SALES", expenseNature: "FEES" })).toMatchObject({ ok: false, field: "expenseFunction" });
        expect(validateAttributes({})).toEqual({ ok: true, value: EMPTY_ATTRIBUTES });
    });
    it("informa lo que falta", () => {
        expect(missingAttributes(EMPTY_ATTRIBUTES)).toEqual(["rubro"]);
        expect(missingAttributes({ ...EMPTY_ATTRIBUTES, espGroup: "CASH_BANKS" })).toEqual(["monetaria sí/no", "corriente / no corriente", "clasificación del flujo de efectivo"]);
        expect(missingAttributes({ ...EMPTY_ATTRIBUTES, espGroup: "RESULT", erGroup: "ADMIN" })).toEqual(["función del gasto (Anexo IV)", "naturaleza del gasto (Anexo IV)"]);
    });
    it("el catálogo no repite claves", () => {
        expect(new Set(ESP_GROUPS).size).toBe(ESP_GROUPS.length);
        expect(new Set(EXPENSE_NATURES).size).toBe(EXPENSE_NATURES.length);
    });
});

describe("EECC · normativa por jurisdicción v1", () => {
    it("sólo San Luis queda incompleta y sin resolución", () => {
        for (const j of JURISDICTIONS) {
            const n = JURISDICTION_NORMS_V1[j];
            expect(n.code).toBe(j);
            if (j === "SAN_LUIS") expect(n).toMatchObject({ status: "INCOMPLETE", adoptionResolution: null });
            else expect(n).toMatchObject({ status: "CONFIRMED", missing: [] });
            expect(n.adoptionResolution === null).toBe(n.status !== "CONFIRMED");
        }
        expect(JURISDICTION_NORMS_V1.SANTA_CRUZ.adoptionResolution).toContain("697/2024");
    });
});

describe("EECC · datos societarios", () => {
    it("normaliza y valida los datos de la sociedad", () => {
        const v = validateCorporate({ legalForm: "SAS", legalName: "  Ejemplo   SAS ", fiscalCloseDay: 31, fiscalCloseMonth: 12, jurisdiction: "SANTA_CRUZ", statuteRegisteredOn: "2020-03-15" });
        expect(v).toMatchObject({ legalName: "Ejemplo SAS", fiscalCloseDay: 31, fiscalCloseMonth: 12, nonProfit: false, legalAddress: null });
        expect(validateCorporate({ legalForm: "CIVIL_ASSOCIATION" }).nonProfit).toBe(true);
        expect(validateCorporate({ fiscalCloseDay: 29, fiscalCloseMonth: 2 }).fiscalCloseDay).toBe(29);
    });
    it("rechaza datos inconsistentes", () => {
        const bad = (raw: unknown, field: string) => {
            try { validateCorporate(raw); throw new Error("no falló"); } catch (e) { expect((e as EntityInputError).field).toBe(field); }
        };
        bad({ legalForm: "LLC" }, "legalForm");
        bad({ fiscalCloseDay: 31, fiscalCloseMonth: 4 }, "fiscalCloseDay");
        bad({ fiscalCloseDay: 30 }, "fiscalCloseMonth");
        bad({ statuteRegisteredOn: "2020-02-30" }, "statuteRegisteredOn");
        bad({ noAmendments: true, lastAmendmentOn: "2021-01-01" }, "noAmendments");
        bad({ jurisdiction: "MENDOZA" }, "jurisdiction");
        bad({ otro: 1 }, "otro");
    });
    it("valida socios, administradores, actas, capital y aportes", () => {
        expect(validatePartner({ fullName: "Socia Uno", cuit: "27111111117", sharePercent: "50,5" })).toMatchObject({ cuit: CUIT_B, sharePercent: "50.5", relatedParty: true });
        expect(() => validatePartner({ fullName: "X", cuit: "20-12345678-0" })).toThrow(/verificador/);
        expect(() => validatePartner({ fullName: "X", cuit: CUIT_A, sharePercent: "101" })).toThrow(/100/);
        expect(() => validateOfficer({ fullName: "A", cuit: CUIT_A, position: "Administrador titular", mandateFrom: "2025-01-01", mandateTo: "2024-01-01" })).toThrow(/mandato/);
        expect(validateMinute({ kind: "PARTNERS", heldOn: "2025-04-30", topics: "Aprobación de EECC", documentUrl: "https://drive.example.test/acta" })).toMatchObject({ kind: "PARTNERS" });
        expect(() => validateMinute({ kind: "PARTNERS", heldOn: "2025-04-30", topics: "x", documentUrl: "http://inseguro.test" })).toThrow(/https/);
        expect(validateCapitalEvent({ kind: "SUBSCRIPTION", date: "2020-03-15", shareClass: "Ordinarias de 1 voto", quantity: "100000", nominalValue: "1", subscribedAmount: "100000" })).toMatchObject({ paidInAmount: "0" });
        expect(() => validateCapitalEvent({ kind: "PAYMENT", date: "2020-03-15", shareClass: "Ordinarias", quantity: "1", nominalValue: "1" })).toThrow(/suscripto o integrado/);
        expect(() => validateContribution({ partnerId: "abc", integratedOn: "2024-05-01", amount: "0", medium: "TRANSFER" })).toThrow(/mayor que cero/);
        expect(validateAuditor({ fullName: "Contadora Ejemplo", title: "Contadora Pública (U.N.)", registration: "C.P.C.E.S.C. T° I F° 1", cuit: CUIT_B })).toMatchObject({ active: true });
    });
    it("la clasificación EP/EM exige fundamento", () => {
        expect(() => validateFiscalYearEecc({ entitySize: "SMALL" })).toThrow(/fundamento/);
        expect(validateFiscalYearEecc({ number: "5", entitySize: "SMALL", entitySizeBasis: "Interp. 18: ingresos por debajo del límite" })).toMatchObject({ number: 5 });
    });
});

// Datos societarios completos de ejemplo (sintéticos), compartidos por las pruebas de información faltante.
const complete: ReadinessInput = {
    corporate: {
        legalForm: "SAS", legalName: "Ejemplo SAS", legalAddress: "Calle 1", legalLocality: "Localidad", legalProvince: "Santa Cruz",
        mainActivity: "Servicios", statuteRegisteredOn: "2020-03-15", registryReference: "Registro 1", noAmendments: true, lastAmendmentOn: null,
        duration: "99 años", controlBody: "Organismo de control", jurisdiction: "SANTA_CRUZ", fiscalCloseDay: 31, fiscalCloseMonth: 12,
    },
    cuit: "30-00000000-0", partners: [{ sharePercent: "60" }, { sharePercent: "40" }], officers: [{ signsStatements: true }], capitalEvents: 1,
    fiscalYear: { endDate: "2025-12-31", number: 5, entitySize: "SMALL" }, activeAuditors: 1,
    accounts: [{ code: "1.01.01.01", name: "Caja", attributes: { ...EMPTY_ATTRIBUTES, espGroup: "CASH_BANKS", monetary: true, termClass: "CURRENT", cashFlow: "CASH" } }],
};

describe("EECC · información faltante", () => {
    it("sin faltantes cuando todo está cargado", () => {
        expect(eeccReadiness(complete)).toEqual([]);
    });
    it("lista cada dato que falta, sin suponer valores", () => {
        const m = eeccReadiness({
            ...complete, corporate: { ...complete.corporate!, jurisdiction: "SAN_LUIS", noAmendments: false, controlBody: null },
            partners: [{ sharePercent: "60" }, { sharePercent: "30" }], officers: [], capitalEvents: 0,
            fiscalYear: { endDate: "2025-09-30", number: null, entitySize: null }, activeAuditors: 0,
            accounts: [{ code: "5.03.01.11", name: "Gastos varios", attributes: { ...EMPTY_ATTRIBUTES, espGroup: "RESULT", erGroup: "ADMIN" } }],
        }).map((x) => `${x.area}: ${x.message}`);
        expect(m).toEqual([
            "ENTITY: organismo de control",
            "ENTITY: fecha de la última modificación del estatuto (o marcar que no tiene)",
            "NORMS: San Luis: número y fecha de la resolución de adopción del CPCEPSL (para la Nota 1.1)",
            "PARTNERS: las participaciones suman 90 % (deben sumar 100 %)",
            "PARTNERS: composición del capital (suscripción e integración)",
            "PARTNERS: quién firma los EECC por la administración",
            "FISCAL_YEAR: número de ejercicio económico",
            "FISCAL_YEAR: clasificación del ente (EP / EM) con su fundamento",
            "FISCAL_YEAR: el ejercicio cierra el 30/09 y el estatuto fija el 31/12: revisar si es irregular",
            "AUDITOR: contador del estudio que firma el informe (Configuración)",
            "CHART: cuenta 5.03.01.11 Gastos varios: función del gasto (Anexo IV), naturaleza del gasto (Anexo IV)",
        ]);
    });
    it("un cierre con día y sin mes cuenta como faltante", () => {
        expect(eeccReadiness({ ...complete, corporate: { ...complete.corporate!, fiscalCloseMonth: null } }).map((x) => x.message)).toContain("fecha de cierre del ejercicio según estatuto");
    });
    it("participación vacía o con coma decimal: pide el dato o la suma bien, nunca «NaN»", () => {
        const msgs = (partners: { sharePercent: string | null }[]) => eeccReadiness({ ...complete, partners }).map((x) => x.message);
        expect(msgs([{ sharePercent: "" }, { sharePercent: "100" }])).toContain("participación de cada socio");
        expect(msgs([{ sharePercent: "33,5" }, { sharePercent: "66,5" }])).toEqual([]);
        expect(msgs([{ sharePercent: "abc" }, { sharePercent: "100" }]).join(" ")).not.toMatch(/NaN/);
    });
    it("sin datos societarios lo informa una sola vez", () => {
        expect(eeccReadiness({ ...complete, corporate: null, cuit: null }).map((x) => x.message).slice(0, 2)).toEqual(["CUIT de la sociedad", "datos societarios (no se cargó ninguno)"]);
    });
});

describe("EECC · correcciones de la revisión del PR #101", () => {
    it("«iva» sólo como palabra: «Ivana» o «Vivaldi» no son créditos impositivos", () => {
        const parents = new Map([["1", "Activo"], ["1.03", "Otros créditos"]]);
        const s = (name: string) => suggestAttributes({ code: "1.03.01", name, role: null, imputable: true }, parents)?.espGroup;
        expect(s("Préstamo a Ivana Pérez")).toBe("OTHER_RECEIVABLES");
        expect(s("Anticipo a Vivaldi SRL")).toBe("OTHER_RECEIVABLES");
        expect(s("IVA crédito fiscal")).toBe("TAX_CREDITS");
    });
    it("una fecha imposible es un error del campo, no una excepción genérica", () => {
        for (const v of ["2024-13-01", "2024-02-30", "2024-00-10"]) {
            expect(() => validateMinute({ kind: "PARTNERS", heldOn: v, topics: "x" })).toThrow(EntityInputError);
        }
    });
    it("en una suscripción o un aumento no se integra más de lo suscripto; en un pago sí puede no haber suscripción", () => {
        const base = { date: "2021-01-01", shareClass: "Ordinarias", quantity: "10", nominalValue: "1" };
        expect(() => validateCapitalEvent({ ...base, kind: "SUBSCRIPTION", subscribedAmount: "10", paidInAmount: "11" })).toThrow(EntityInputError);
        expect(() => validateCapitalEvent({ ...base, kind: "INCREASE", subscribedAmount: "10", paidInAmount: "11" })).toThrow(EntityInputError);
        expect(validateCapitalEvent({ ...base, kind: "PAYMENT", paidInAmount: "5" }).paidInAmount).toBe("5");
    });
    it("rechaza el 31 de febrero como cierre y admite el 29", () => {
        expect(() => validateCorporate({ fiscalCloseDay: 31, fiscalCloseMonth: 2 })).toThrow(EntityInputError);
        expect(validateCorporate({ fiscalCloseDay: 29, fiscalCloseMonth: 2 }).fiscalCloseMonth).toBe(2);
    });
    it("«Propiedad intelectual» es intangible; «Costos de …» no lleva naturaleza del Anexo IV", () => {
        const sa = (code: string, name: string, parents: [string, string][]) => suggestAttributes({ code, name, role: null, imputable: true }, new Map(parents));
        expect(sa("1.07.01", "Marca registrada", [["1", "Activo"], ["1.07", "Propiedad intelectual"]])?.espGroup).toBe("INTANGIBLES");
        expect(sa("1.06.01", "Rodados", [["1", "Activo"], ["1.06", "Propiedad, planta y equipo"]])?.espGroup).toBe("FIXED_ASSETS");
        const costo = sa("5.01.01", "Costos de mercaderías vendidas", [["5", "Egresos"], ["5.01", "Costo de ventas"]]);
        expect([costo?.erGroup, costo?.expenseNature, costo?.annex]).toEqual(["COST", null, "III"]);
    });
    it("«socio» en un bien de uso: parte relacionada, pero conserva el Anexo I y el flujo de inversión", () => {
        const sa = (code: string, name: string, parents: [string, string][]) => suggestAttributes({ code, name, role: null, imputable: true }, new Map(parents));
        const bien = sa("1.06.02", "Rodado cedido por socio", [["1", "Activo"], ["1.06", "Bienes de uso"]]);
        expect([bien?.relatedParty, bien?.annex, bien?.cashFlow]).toEqual([true, "I", "INVESTING"]);
        const credito = sa("1.03.02", "Crédito con socio", [["1", "Activo"], ["1.03", "Otros créditos"]]);
        expect([credito?.relatedParty, credito?.annex, credito?.cashFlow]).toEqual([true, "V", "FINANCING"]);
    });
    it("sin rubro no se aceptan plazo, renglón ni Anexo IV", () => {
        expect(validateAttributes({ erGroup: "SALES" })).toMatchObject({ ok: false, field: "espGroup" });
        expect(validateAttributes({ termClass: "CURRENT" })).toMatchObject({ ok: false, field: "espGroup" });
        expect(validateAttributes({ monetary: true, relatedParty: true })).toMatchObject({ ok: true });
    });
    it("relatedParty null equivale a no informado (parte relacionada)", () => {
        expect(validatePartner({ fullName: "Socio", cuit: CUIT_A, relatedParty: null }).relatedParty).toBe(true);
        expect(validatePartner({ fullName: "Socio", cuit: CUIT_A, relatedParty: false }).relatedParty).toBe(false);
    });
    it("tercera ronda: «Cargas previsionales», capítulo combinado, Anexo V e importes con punto de miles", () => {
        const sa = (code: string, name: string, parents: [string, string][]) => suggestAttributes({ code, name, role: null, imputable: true }, new Map(parents));
        expect(sa("2.03.01", "Aportes a pagar", [["2", "Pasivo"], ["2.03", "Cargas previsionales"]])?.espGroup).toBe("PAYROLL_PAYABLES");
        expect(sa("2.06.01", "Previsión para juicios", [["2", "Pasivo"], ["2.06", "Previsiones"]])?.espGroup).toBe("PROVISIONS");
        expect(chapterOf("Pasivo y patrimonio neto", "2")).toBeNull();
        expect(chapterOf("Patrimonio neto", "3")).toBe("EQUITY");
        expect(validateAttributes({ espGroup: "CASH_BANKS", termClass: "CURRENT", relatedParty: true, annex: "V" })).toMatchObject({ ok: false, field: "annex" });
        expect(validateAttributes({ espGroup: "OTHER_RECEIVABLES", termClass: "CURRENT", relatedParty: true, annex: "V" })).toMatchObject({ ok: true });
        expect(validatePartner({ fullName: "Socio", cuit: CUIT_A, sharePercent: "1,5" }).sharePercent).toBe("1.5");
    });
});

describe("EECC E1 · cuarta ronda de revisión", () => {
    it("importes: con 3 o más decimales un único punto es decimal; con 2, o con varios puntos, se pide sin separador de miles", () => {
        expect(validatePartner({ fullName: "Socio", cuit: CUIT_A, sharePercent: "12.345" }).sharePercent).toBe("12.345");
        expect(validatePartner({ fullName: "Socio", cuit: CUIT_A, sharePercent: "1.500" }).sharePercent).toBe("1.500");
        expect(() => amount({ x: "1.500" }, "x")).toThrow(/separador de miles/);
        expect(() => amount({ x: "1.500.000" }, "x", { dp: 4 })).toThrow(/separador de miles/);
        expect(amount({ x: "1.250" }, "x", { dp: 4 })).toBe("1.250");
    });
    it("contador con active en null queda activo, como si no se mandara", () => {
        expect(validateAuditor({ fullName: "C", title: "CP", registration: "M", cuit: CUIT_B, active: null })).toMatchObject({ active: true });
        expect(validateAuditor({ fullName: "C", title: "CP", registration: "M", cuit: CUIT_B, active: false })).toMatchObject({ active: false });
    });
    it("datos faltantes: campos societarios con sólo espacios y participaciones fuera de rango", () => {
        const msgs = (over: Partial<ReadinessInput>) => eeccReadiness({ ...complete, ...over }).map((x) => x.message);
        expect(msgs({ corporate: { ...complete.corporate!, legalAddress: "   " } })).toContain("domicilio legal");
        expect(msgs({ partners: [{ sharePercent: "-50" }, { sharePercent: "150" }] })).toContain("participación de cada socio (mayor que 0 y hasta 100 %)");
        expect(msgs({ partners: [{ sharePercent: "0" }, { sharePercent: "100" }] })).toContain("participación de cada socio (mayor que 0 y hasta 100 %)");
        expect(msgs({ partners: [{ sharePercent: "33,3333" }, { sharePercent: "33,3333" }, { sharePercent: "33,3334" }] })).toEqual([]);
    });
});

describe("EECC E1 · quinta ronda de revisión", () => {
    it("el rubro por rol se ignora si no corresponde al capítulo del plan", () => {
        const parents = new Map([["2", "Pasivo"], ["2.01", "Deudas comerciales"]]);
        const s = suggestAttributes({ code: "2.01.01.01", name: "Anticipos de clientes", role: "CUSTOMERS", imputable: true }, parents);
        expect(s?.espGroup).not.toBe("TRADE_RECEIVABLES");
        const ok = suggestAttributes({ code: "1.01.03.01", name: "Deudores por ventas", role: "CUSTOMERS", imputable: true }, new Map([["1", "Activo"], ["1.01", "Activo corriente"]]));
        expect(ok?.espGroup).toBe("TRADE_RECEIVABLES");
    });
    it("campos numéricos: entero como número, texto inválido se manda tal cual para que el servidor lo rechace, vacío como null", () => {
        const fields = [{ name: "n", label: "N", type: "number" as const }];
        expect(toBody(fields, { n: " 12 " })).toEqual({ n: 12 });
        expect(toBody(fields, { n: "1e3" })).toEqual({ n: "1e3" });
        expect(toBody(fields, { n: "" })).toEqual({ n: null });
        expect(() => validateFiscalYearEecc({ number: "abc" })).toThrow(/número de ejercicio/);
    });
    it("formulario abierto: detecta cambios sin guardar", () => {
        expect(hasUnsavedChanges(null)).toBe(false);
        expect(hasUnsavedChanges({ values: { a: "1" }, initial: { a: "1" } })).toBe(false);
        expect(hasUnsavedChanges({ values: { a: "2" }, initial: { a: "1" } })).toBe(true);
    });
});

describe("EECC E1 · sexta ronda de revisión", () => {
    const msgs = (partners: { sharePercent: string | null }[]) => eeccReadiness({ ...complete, partners }).map((x) => x.message);
    it("participaciones: se suman antes de redondear y el mensaje muestra la suma real", () => {
        expect(msgs([{ sharePercent: "33.33333" }, { sharePercent: "33.33333" }, { sharePercent: "33.33334" }])).toEqual([]);
        expect(msgs([{ sharePercent: "33.3333" }, { sharePercent: "33.3333" }, { sharePercent: "33.3333" }]).join(" ")).toContain("suman 99,9999 %");
    });
    it("créditos por ventas con socios: Anexo V pero flujo operativo", () => {
        const s = suggestAttributes({ code: "1.02.01.05", name: "Deudores por ventas socios", role: null, imputable: true }, new Map([["1", "Activo"], ["1.02", "Créditos por ventas"]]));
        expect([s?.espGroup, s?.relatedParty, s?.annex, s?.cashFlow]).toEqual(["TRADE_RECEIVABLES", true, "V", "OPERATING"]);
    });
    it("número de ejercicio: un booleano se rechaza", () => {
        expect(() => validateFiscalYearEecc({ number: true })).toThrow(/número de ejercicio/);
        expect(validateFiscalYearEecc({ number: "3" }).number).toBe(3);
    });
    it("campos numéricos: un entero que no entra exacto en JavaScript se manda como texto", () => {
        expect(toBody([{ name: "n", label: "N", type: "number" }], { n: "12345678901234567890" })).toEqual({ n: "12345678901234567890" });
    });
});

describe("EECC E1 · séptima ronda de revisión", () => {
    it("Anexo III: sólo bienes de cambio y costo de lo vendido", () => {
        expect(validateAttributes({ espGroup: "CASH_BANKS", annex: "III" })).toMatchObject({ ok: false, field: "annex" });
        expect(validateAttributes({ espGroup: "RESULT", erGroup: "ADMIN", annex: "III" })).toMatchObject({ ok: false, field: "annex" });
        expect(validateAttributes({ espGroup: "INVENTORIES", annex: "III" })).toMatchObject({ ok: true });
        expect(validateAttributes({ espGroup: "RESULT", erGroup: "COST", annex: "III" })).toMatchObject({ ok: true });
    });
    it("patrimonio: el ajuste de una reserva o de resultados va con la reserva o el resultado", () => {
        const parents = new Map([["3", "Patrimonio neto"]]);
        const g = (name: string) => suggestAttributes({ code: "3.01.09", name, role: null, imputable: true }, parents)?.espGroup;
        expect(g("Ajuste de reserva legal")).toBe("EQ_LEGAL_RESERVE");
        expect(g("Ajuste de resultados no asignados")).toBe("EQ_RETAINED");
        expect(g("Ajuste de capital")).toBe("EQ_CAPITAL_ADJ");
        expect(g("Ajuste de aportes irrevocables")).toBe("EQ_CONTRIBUTIONS_ADJ");
    });
    it("participaciones: un valor que no es un número no se informa como vacío", () => {
        const msgs = (partners: { sharePercent: string | null }[]) => eeccReadiness({ ...complete, partners }).map((x) => x.message);
        expect(msgs([{ sharePercent: "50 %" }, { sharePercent: "50" }])).toEqual(["participación de cada socio (hay un valor que no es un número)"]);
        expect(msgs([{ sharePercent: null }, { sharePercent: "50 %" }])).toEqual(["participación de cada socio"]);
    });
});

describe("EECC E1 · octava ronda de revisión", () => {
    it("sugerencia sin cuentas para completar: no dice que completó 0", () => {
        expect(resultMessage("POST", 0)).toMatch(/no se cambió nada/);
        expect(resultMessage("POST", 3)).toMatch(/Se completaron 3 cuentas/);
    });
    it("faltantes: CUIT, fecha de modificación y clasificación en blanco cuentan como vacíos", () => {
        const m = eeccReadiness({ ...complete, cuit: "   ", corporate: { ...complete.corporate!, noAmendments: false, lastAmendmentOn: "  " }, fiscalYear: { ...complete.fiscalYear!, entitySize: "" } }).map((x) => x.message);
        expect(m).toEqual(expect.arrayContaining(["CUIT de la sociedad", "fecha de la última modificación del estatuto (o marcar que no tiene)", "clasificación del ente (EP / EM) con su fundamento"]));
    });
    it("gastos de financiación: piden la naturaleza (Anexo IV)", () => {
        expect(missingAttributes({ espGroup: "RESULT", termClass: null, monetary: null, erGroup: "FINANCING", expenseFunction: null, expenseNature: null, annex: null, cashFlow: null, relatedParty: false, resourceType: null, expenseDestination: null })).toContain("naturaleza del gasto (Anexo IV)");
    });
    it("cierre del ejercicio: un booleano se rechaza", () => {
        expect(() => validateCorporate({ fiscalCloseDay: true, fiscalCloseMonth: true })).toThrow(/cierre inválido/);
    });
});

describe("EECC E1 · novena ronda de revisión", () => {
    const attrs = { espGroup: "CASH_BANKS", termClass: "CURRENT", monetary: true, erGroup: null, expenseFunction: null, expenseNature: null, annex: null, cashFlow: "CASH", relatedParty: false } as EeccAttributes;
    it("número de ejercicio: sólo dígitos", () => {
        expect(() => validateFiscalYearEecc({ number: "0x1A" })).toThrow(/número de ejercicio/);
        expect(() => validateFiscalYearEecc({ number: "1e2" })).toThrow(/número de ejercicio/);
        expect(validateFiscalYearEecc({ number: " 12 " }).number).toBe(12);
    });
    it("editor del plan: una cuenta que llegó después de montar no cuenta como cambiada y conserva sus atributos", () => {
        const accounts = [{ id: "a", code: "1.01.01.01", name: "Caja", active: true, attributes: attrs }];
        const empty = new Map<string, EeccAttributes>();
        expect(changedAccounts(accounts, empty, empty)).toEqual([]);
        expect(baseline("a", empty, empty, accounts)).toEqual(attrs);
    });
});

describe("EECC E1 · décima ronda de revisión", () => {
    it("naturaleza: «bienes personales» es un impuesto", () => {
        const s = suggestAttributes({ code: "5.02.01.09", name: "Impuesto sobre los bienes personales", role: null, imputable: true }, new Map([["5", "Egresos"], ["5.02", "Gastos de administración"]]));
        expect(s?.expenseNature).toBe("OTHER_TAXES");
    });
    it("gastos de administración: piden también la función (Anexo IV)", () => {
        expect(missingAttributes({ espGroup: "RESULT", termClass: null, monetary: null, erGroup: "ADMIN", expenseFunction: null, expenseNature: "RENT", annex: null, cashFlow: null, relatedParty: false, resourceType: null, expenseDestination: null })).toEqual(["función del gasto (Anexo IV)"]);
    });
    it("formularios: un número que llegó como número no se borra al guardar", () => {
        expect(toBody([{ name: "n", label: "N", type: "number" }], { n: 25 as unknown as string })).toEqual({ n: 25 });
    });
    it("actas con el mismo rótulo: se numeran", () => {
        const o = minuteOptions([{ id: "a", heldOn: "2025-04-30", topics: "Aprobación de estados contables" }, { id: "b", heldOn: "2025-04-30", topics: "Aprobación de estados contables" }, { id: "c", heldOn: "2025-05-01", topics: "Otro" }]);
        expect(o.map((x) => x.label)).toEqual(["30/04/2025 · Aprobación de estados contables (1 de 2)", "30/04/2025 · Aprobación de estados contables (2 de 2)", "01/05/2025 · Otro"]);
    });
});
