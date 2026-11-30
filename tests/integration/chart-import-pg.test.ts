import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { applyChartImport, previewChartImport } from "@/lib/accounting/chart-import-service";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { ConflictError, ValidationError } from "@/lib/auth/errors";

/** Importación del plan de cuentas contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_cimp_a", A = "cli_cimp_a", B = "cli_cimp_b", PROFILE = "00000000-0000-4000-8000-0000000000c1";
const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");
const SHEET: unknown[][] = [
    ["Código", "Cuenta"],
    ["1", "ACTIVO"], ["11", "Disponibilidades"], ["1101", "Caja"], ["1102", "Banco Galicia"],
    ["12", "Créditos"], ["1201", "Deudores por ventas"],
    ["2", "PASIVO"], ["21", "Deudas comerciales"], ["2101", "Proveedores"],
    ["3", "PATRIMONIO NETO"], ["31", "Capital"], ["3101", "Capital social"],
    ["4", "INGRESOS"], ["41", "Ventas"], ["4101", "Ventas gravadas"],
    ["5", "EGRESOS"], ["51", "Gastos"], ["5101", "Alquileres"],
];

describe.skipIf(!raw)("Importación del plan de cuentas en PostgreSQL", () => {
    let db: PrismaClient;
    async function cleanup() {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "plan.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA PLAN" } });
        for (const [id, cuit] of [[A, "20700000028"], [B, "20700000036"]]) {
            await db.client.create({ data: { id, name: `CLIENTE SINTETICO ${id}`, cuit, condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG, chartModel: "SERVICES" } });
            await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG, clientId: id, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        }
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("sin uso: reemplaza el plan modelo por el importado (renumerado, con usos y código anterior)", async () => {
        const s = { organizationId: ORG, clientId: A };
        const p = await previewChartImport(db, s, SHEET);
        expect(p.mode).toBe("REPLACE");
        expect(p.renumbered).toBe(true);
        const r = await db.$transaction((tx) => applyChartImport(tx, { ...s, profileId: PROFILE }, SHEET, "REPLACE"));
        expect(r.created).toBe(18);
        const plan = await db.chartAccount.findMany({ where: { clientId: A }, orderBy: { code: "asc" } });
        expect(plan.length).toBe(18);
        expect(plan.find((a) => a.legacyCode === "1102")).toMatchObject({ code: "1.01.01.02", imputable: true });
        expect(plan.find((a) => a.role === "SUPPLIERS")?.legacyCode).toBe("2101");
        expect((await db.client.findUnique({ where: { id: A } }))?.chartModel).toBeNull();
    });

    it("con avisos de mapeo no se aplica sin confirmación", async () => {
        const s = { organizationId: ORG, clientId: B };
        const bad = [...SHEET, ["9", "CUENTAS DE ORDEN"], ["91", "Valores en garantía"]];
        const p = await previewChartImport(db, s, bad);
        expect(p.issues.length).toBeGreaterThan(0);
        await expect(db.$transaction((tx) => applyChartImport(tx, { ...s, profileId: PROFILE }, bad, p.mode))).rejects.toBeInstanceOf(ValidationError);
        expect(await db.chartAccount.count({ where: { clientId: B, legacyCode: { not: null } } })).toBe(0);
    });

    it("la apertura acepta los códigos del sistema anterior", async () => {
        const scope = { organizationId: ORG, clientId: A, profileId: PROFILE };
        const fy = await db.$transaction((tx) => createFiscalYear(tx, scope, { name: "Ejercicio sintético", startDate: "2026-01-01", endDate: "2026-12-31" }));
        await db.$transaction((tx) => saveOpening(tx, scope, fy.id, "HISTORIC", [
            { accountCode: "1101", debit: D("800"), credit: Z, cuit: null, name: null },
            { accountCode: "2101", debit: Z, credit: D("300"), cuit: "30711111111", name: "PROVEEDOR UNO" },
            { accountCode: "3101", debit: Z, credit: D("500"), cuit: null, name: null },
        ]));
        const lines = await db.journalLine.findMany({ where: { entry: { clientId: A } }, select: { account: { select: { code: true } } } });
        expect(lines.map((l) => l.account.code).sort()).toEqual(["1.01.01.01", "2.01.01.01", "3.01.01.01"]);
    });

    it("con asientos: sólo agrega, vincula por código anterior y no borra", async () => {
        const s = { organizationId: ORG, clientId: A };
        const more = [...SHEET, ["1103", "Banco Nación"]];
        const p = await previewChartImport(db, s, more);
        expect(p.mode).toBe("ADD");
        expect(p.create.map((a) => [a.code, a.legacyCode])).toEqual([["1.01.01.03", "1103"]]);
        // La vista previa era REPLACE para otro estado: si cambió, se rechaza.
        await expect(db.$transaction((tx) => applyChartImport(tx, { ...s, profileId: PROFILE }, more, "REPLACE"))).rejects.toBeInstanceOf(ConflictError);
        const r = await db.$transaction((tx) => applyChartImport(tx, { ...s, profileId: PROFILE }, more, "ADD"));
        expect(r).toMatchObject({ mode: "ADD", created: 1, removed: 0 });
        expect(await db.chartAccount.count({ where: { clientId: A } })).toBe(19);
    });

    it("plan modelo con una cuenta bancaria configurada: agrega sobre el modelo sin pisar códigos", async () => {
        await db.financialAccount.create({ data: { organizationId: ORG, clientId: B, kind: "BANK", format: "GALICIA", label: "Banco sintético", accountRef: "1234567890", chartAccountCode: "1.01.01.02" } });
        const s = { organizationId: ORG, clientId: B };
        const before = await db.chartAccount.count({ where: { clientId: B } });
        const p = await previewChartImport(db, s, SHEET);
        expect(p.mode).toBe("ADD");
        expect(p.reason).toMatch(/cuentas bancarias/);
        const r = await db.$transaction((tx) => applyChartImport(tx, { ...s, profileId: PROFILE }, SHEET, "ADD"));
        const after = await db.chartAccount.findMany({ where: { clientId: B } });
        expect(after.length).toBe(before + r.created);
        expect(after.find((a) => a.code === "1.01.01.01")).toMatchObject({ name: "Caja", legacyCode: "1101" });
        expect(new Set(after.map((a) => a.code)).size).toBe(after.length);
    });
});
