import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

import { buildActivityRows, canSaveRow, currentCode, ruleBody, saveErrorMessage } from "@/lib/account-rules-screen";
import type { DefaultRule } from "@/lib/account-rules-defaults";
import { DefaultRulesTable } from "@/app/(app)/client/[id]/accounts/reglas/default-rules-table";
import { AccountRowEditor } from "@/app/(app)/client/[id]/accounts/reglas/account-row-editor";

const DEFAULTS: DefaultRule[] = [
    { prefix: "64", label: "Servicios financieros", accounts: ["Gastos y comisiones bancarias"] },
    { prefix: "35", label: "Electricidad", accounts: ["Servicios públicos"] },
    { prefix: "65", label: "Seguros", accounts: ["Seguros"] },
];
const PLAN = [
    { code: "5.03.01.05", name: "Servicios públicos" },
    { code: "5.04.01.01", name: "Gastos y comisiones bancarias y de billeteras" },
    { code: "5.03.01.11", name: "Gastos varios" },
];
const OPTIONS = PLAN.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}` }));

describe("buildActivityRows", () => {
    it("ordena por prefijo y usa la cuenta predeterminada cuando no hay regla del cliente", () => {
        const rows = buildActivityRows(DEFAULTS, PLAN, []);
        expect(rows.map((r) => r.prefix)).toEqual(["35", "64", "65"]);
        expect(rows[0].defaultAccount).toEqual({ code: "5.03.01.05", label: "5.03.01.05 · Servicios públicos" });
        expect(rows[0].clientRule).toBeNull();
        expect(rows[2].defaultAccount).toBeNull(); // «Seguros» no está en el plan
    });

    it("muestra la regla del cliente del mismo prefijo y no toca las otras filas", () => {
        const rules = [{ id: "r1", category: "PURCHASES", activityPrefix: "64", field: "IMPUTATION", accountCode: "5.03.01.11" }];
        const rows = buildActivityRows(DEFAULTS, PLAN, rules);
        const r64 = rows.find((r) => r.prefix === "64")!;
        expect(r64.clientRule).toEqual({ id: "r1", accountCode: "5.03.01.11", accountLabel: "5.03.01.11 · Gastos varios", inPlan: true });
        expect(currentCode(r64)).toBe("5.03.01.11");
        expect(currentCode(rows.find((r) => r.prefix === "35")!)).toBe("5.03.01.05");
    });

    it("ignora reglas de contrapartida, de clientes o de otro prefijo", () => {
        const rules = [
            { id: "a", category: "PURCHASES", activityPrefix: "64", field: "COUNTERPART", accountCode: "5.03.01.11" },
            { id: "b", category: "SALES", activityPrefix: "64", field: "COUNTERPART", accountCode: "5.03.01.11" },
            { id: "c", category: "PURCHASES", activityPrefix: "641", field: "IMPUTATION", accountCode: "5.03.01.11" },
        ];
        expect(buildActivityRows(DEFAULTS, PLAN, rules).every((r) => r.clientRule === null)).toBe(true);
    });

    it("marca la regla cuya cuenta ya no está en el plan", () => {
        const rules = [{ id: "r1", category: "PURCHASES", activityPrefix: "35", field: "IMPUTATION", accountCode: "9.99" }];
        const r35 = buildActivityRows(DEFAULTS, PLAN, rules).find((r) => r.prefix === "35")!;
        expect(r35.clientRule?.inPlan).toBe(false);
        expect(r35.clientRule?.accountLabel).toContain("no está en el plan");
    });
});

describe("canSaveRow / ruleBody / saveErrorMessage", () => {
    it("sólo guarda una cuenta del plan distinta de la vigente", () => {
        expect(canSaveRow("", "5.03.01.05", OPTIONS)).toBe(false);
        expect(canSaveRow("5.03.01.05", "5.03.01.05", OPTIONS)).toBe(false);
        expect(canSaveRow("9.99", "5.03.01.05", OPTIONS)).toBe(false);
        expect(canSaveRow("5.03.01.11", "5.03.01.05", OPTIONS)).toBe(true);
        expect(canSaveRow("5.03.01.11", null, OPTIONS)).toBe(true);
    });

    it("arma el cuerpo del POST existente", () => {
        expect(ruleBody({ category: "PURCHASES", field: "IMPUTATION", prefix: "64" }, "5.03.01.11")).toEqual({
            category: "PURCHASES", field: "IMPUTATION", activityPrefix: "64", accountCode: "5.03.01.11",
        });
    });

    it("traduce los errores del servidor para la pantalla", () => {
        expect(saveErrorMessage(400, { error: { message: "la cuenta no existe en el plan del cliente o no es imputable" } }))
            .toBe("No se guardó: la cuenta no existe en el plan del cliente o no es imputable.");
        expect(saveErrorMessage(403, { error: { message: "x" } })).toMatch(/permiso/);
        expect(saveErrorMessage(401, null)).toMatch(/sesión/);
        expect(saveErrorMessage(500, { error: { message: "Error interno." } })).toBe("No se pudo guardar. Probá de nuevo.");
        expect(saveErrorMessage(400, "no json")).toBe("No se pudo guardar. Probá de nuevo.");
    });
});

describe("DefaultRulesTable (render)", () => {
    const rows = buildActivityRows(DEFAULTS, PLAN, [{ id: "r1", category: "PURCHASES", activityPrefix: "64", field: "IMPUTATION", accountCode: "5.03.01.11" }]);
    const html = (canEdit: boolean, accounts = OPTIONS) =>
        renderToStaticMarkup(createElement(DefaultRulesTable, { clientId: "c1", canEdit, accounts, rows }));

    it("con permiso muestra «Editar» en cada fila y marca regla del cliente / predeterminada", () => {
        const out = html(true);
        expect(out.match(/>Editar</g)?.length).toBe(3);
        expect(out).toContain('aria-label="Editar la cuenta de el prefijo 64 (Servicios financieros)"');
        expect(out).toContain("Regla del cliente · predeterminada: 5.04.01.01 · Gastos y comisiones bancarias y de billeteras");
        expect(out).toContain("5.03.01.05 · Servicios públicos<br/><span class=\"text-sm muted\">Predeterminada");
        expect(out).toContain("No hay en el plan una cuenta «Seguros»");
    });

    it("sin permiso o sin cuentas en el plan no ofrece editar", () => {
        expect(html(false)).not.toContain(">Editar<");
        expect(html(true, [])).not.toContain(">Editar<");
    });
});

describe("AccountRowEditor (render en edición)", () => {
    it("ofrece las cuentas del plan con Guardar deshabilitado hasta elegir otra", () => {
        const out = renderToStaticMarkup(createElement(AccountRowEditor, {
            rowName: "el prefijo 35", current: "5.03.01.05", accounts: OPTIONS, canEdit: true, editing: true, locked: false,
            onStart: () => {}, onCancel: () => {}, onSave: async () => null,
        }, "x"));
        expect(out).toContain('aria-label="Cuenta para el prefijo 35"');
        expect(out.match(/<option/g)?.length).toBe(4);
        expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Guardar<\/button>/);
        expect(out).toContain(">Cancelar</button>");
    });

    it("si la cuenta vigente ya no está en el plan, obliga a elegir otra", () => {
        const out = renderToStaticMarkup(createElement(AccountRowEditor, {
            rowName: "el prefijo 35", current: "9.99", accounts: OPTIONS, canEdit: true, editing: true, locked: false,
            onStart: () => {}, onCancel: () => {}, onSave: async () => null,
        }, "x"));
        expect(out).toContain("La cuenta actual no está disponible: elegí otra");
    });
});
