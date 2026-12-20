import { describe, expect, it } from "vitest";
import { missingAttributes, validateAttributes } from "@/lib/eecc/attributes";
import { EMPTY_ATTRIBUTES, annexLabel, erGroupLabel, erGroupsFor, espGroupLabel, espGroupsFor, type EeccAttributes } from "@/lib/eecc/catalog";
import { validateCorporate } from "@/lib/eecc/entity";
import { eeccReadiness, type ReadinessInput } from "@/lib/eecc/readiness";

/** E6a: entidades sin fines de lucro (CENCyA 28) — datos y plan de cuentas. */

const result = (a: Partial<EeccAttributes>): EeccAttributes => ({ ...EMPTY_ATTRIBUTES, espGroup: "RESULT", ...a });
const ESFL = { nonProfit: true }, FL = { nonProfit: false };

describe("E6a · catálogo según el tipo de entidad", () => {
    it("los rubros y renglones de CENCyA 28 sólo se ofrecen a entidades sin fines de lucro", () => {
        expect(espGroupsFor(true)).toContain("SPECIFIC_FUNDS");
        expect(espGroupsFor(true)).not.toContain("EQ_LEGAL_RESERVE");
        expect(espGroupsFor(false)).not.toContain("SPECIFIC_FUNDS");
        expect(espGroupsFor(false)).toContain("EQ_LEGAL_RESERVE");
        expect(erGroupsFor(true)).toContain("ORDINARY");
        expect(erGroupsFor(false)).not.toContain("ORDINARY");
    });
    it("usa las leyendas y la numeración de anexos de CENCyA 28", () => {
        expect(erGroupLabel("SALES", true)).toBe("Recursos");
        expect(erGroupLabel("SALES", false)).toBe("Ingresos por ventas y servicios");
        expect(espGroupLabel("INVENTORIES", true)).toBe("Bienes para consumo o comercialización");
        expect(espGroupLabel("EQ_RETAINED", true)).toBe("PN — Superávits (déficits) no asignados");
        expect(annexLabel("I", true)).toBe("Anexo III — Bienes de uso");
        expect(annexLabel("I", false)).toBe("Anexo I — Bienes de uso");
    });
});

describe("E6a · validación de atributos", () => {
    it("rechaza atributos de CENCyA 28 en una entidad con fines de lucro", () => {
        expect(validateAttributes(result({ erGroup: "SALES", resourceType: "GENERAL" }), FL)).toMatchObject({ ok: false, field: "resourceType" });
        expect(validateAttributes(result({ erGroup: "ORDINARY", expenseDestination: "GENERAL" }), FL)).toMatchObject({ ok: false });
        expect(validateAttributes({ ...EMPTY_ATTRIBUTES, espGroup: "SPECIFIC_FUNDS", termClass: "CURRENT", monetary: true, cashFlow: "OPERATING" }, FL)).toMatchObject({ ok: false, field: "espGroup" });
    });
    it("rechaza la reserva legal en una entidad sin fines de lucro", () => {
        expect(validateAttributes({ ...EMPTY_ATTRIBUTES, espGroup: "EQ_LEGAL_RESERVE", monetary: false }, ESFL)).toMatchObject({ ok: false, field: "espGroup" });
        expect(validateAttributes({ ...EMPTY_ATTRIBUTES, espGroup: "EQ_SPECIFIC_RESERVE", monetary: false }, ESFL).ok).toBe(true);
    });
    it("el tipo de recurso va sólo en recursos y el destino sólo en gastos ordinarios", () => {
        expect(validateAttributes(result({ erGroup: "ADMIN", resourceType: "GENERAL" }), ESFL)).toMatchObject({ ok: false, field: "resourceType" });
        expect(validateAttributes(result({ erGroup: "ADMIN", expenseDestination: "SPECIFIC" }), ESFL)).toMatchObject({ ok: false, field: "expenseDestination" });
        expect(validateAttributes(result({ erGroup: "SALES", resourceType: "SUBSIDY" }), ESFL).ok).toBe(true);
        expect(validateAttributes(result({ erGroup: "ORDINARY", expenseDestination: "SPECIFIC", expenseNature: "SALARIES" }), ESFL).ok).toBe(true);
    });
    it("sin indicar la entidad, conserva las reglas de siempre", () => {
        expect(validateAttributes(result({ erGroup: "SALES" })).ok).toBe(true);
        expect(validateAttributes({ foo: 1 })).toMatchObject({ ok: false, field: "foo" });
    });
});

describe("E6a · faltantes del plan", () => {
    it("pide el tipo de recurso y el destino del gasto en una entidad sin fines de lucro", () => {
        expect(missingAttributes(result({ erGroup: "SALES" }), true)).toContain("tipo de recurso (fines generales, específicos, diversos o subsidios)");
        expect(missingAttributes(result({ erGroup: "SALES" }), false)).toEqual([]);
        const ordinary = missingAttributes(result({ erGroup: "ORDINARY" }), true);
        expect(ordinary).toContain("destino del gasto (fines generales, específicos o diversos)");
        expect(ordinary).toContain("naturaleza del gasto (Anexo VIII)");
    });
});

const base: ReadinessInput = {
    corporate: {
        legalForm: "CIVIL_ASSOCIATION", legalName: "Asociación de ejemplo", legalAddress: "Calle 1", legalLocality: "Localidad", legalProvince: "Santa Cruz",
        mainActivity: "Actividades culturales", statuteRegisteredOn: "2020-03-15", registryReference: "Registro 1", noAmendments: true, lastAmendmentOn: null,
        duration: "99 años", controlBody: "Organismo de control", jurisdiction: "SANTA_CRUZ", fiscalCloseDay: 31, fiscalCloseMonth: 12, nonProfit: true,
    },
    cuit: "30-00000000-0", partners: [], officers: [{ signsStatements: true }], capitalEvents: 0,
    fiscalYear: { endDate: "2025-12-31", number: 5, entitySize: "SMALL" }, activeAuditors: 1,
    accounts: [{ code: "4.01", name: "Cuotas sociales", attributes: result({ erGroup: "SALES", resourceType: "GENERAL", monetary: false, cashFlow: "OPERATING" }) }],
};

describe("E6a · información faltante de una entidad sin fines de lucro", () => {
    it("no pide socios ni capital, y avisa que los estados CENCyA 28 llegan en la próxima etapa", () => {
        const m = eeccReadiness(base);
        expect(m.map((x) => x.area)).not.toContain("PARTNERS");
        expect(m).toEqual([{ area: "NORMS", message: "modelo CENCyA 28 (entidades sin fines de lucro): la app ya arma los estados y anexos en pantalla, pero todavía no el PDF, la memoria ni el informe" }]);
    });
    it("una cuenta con atributos del otro modelo bloquea (la entidad cambió de tipo)", () => {
        const m = eeccReadiness({ ...base, corporate: { ...base.corporate!, nonProfit: false }, partners: [{ sharePercent: "100" }], capitalEvents: 1 });
        expect(m).toEqual([{ area: "CHART", message: expect.stringContaining("cuenta 4.01 Cuotas sociales: es del modelo para entidades sin fines de lucro") }]);
    });
});

describe("E6a · datos societarios", () => {
    it("guarda la exención y el modo del EEPN sólo en entidades sin fines de lucro", () => {
        const v = validateCorporate({ legalForm: "FOUNDATION", incomeTaxExempt: true, esflEepnMode: "COMBINED" });
        expect(v).toMatchObject({ nonProfit: true, incomeTaxExempt: true, esflEepnMode: "COMBINED" });
        const fl = validateCorporate({ legalForm: "SRL", incomeTaxExempt: true, esflEepnMode: "SEPARATE" });
        expect(fl).toMatchObject({ nonProfit: false, incomeTaxExempt: false, esflEepnMode: null });
        expect(() => validateCorporate({ nonProfit: true, esflEepnMode: "OTRO" })).toThrow();
    });
});
