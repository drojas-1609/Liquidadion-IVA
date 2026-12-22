import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import {
    applySuggestedAttributes, createRecord, deleteRecord, loadEeccData, readinessFor, saveChartAttributes, saveCorporate, saveFiscalYearEecc, updateRecord,
} from "@/lib/eecc/service";
import { createAuditor, listAuditors, updateAuditor } from "@/lib/eecc/auditors";
import { attributesFromRow } from "@/lib/eecc/attributes";

/**
 * EECC · etapa E1 contra un PostgreSQL 17 LOCAL Y DESCARTABLE
 * (scripts/pg-local-regression.sh), con datos SINTÉTICOS.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_eecc_a", ORG_B = "org_eecc_b", CLIENT_A = "cli_eecc_a", CLIENT_B = "cli_eecc_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e1";
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string) => new Prisma.Decimal(v);
const line = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
// CUIT ficticios con dígito verificador válido.
const CUIT_1 = "20-12345678-6", CUIT_2 = "27-11111111-7";

describe.skipIf(!raw)("EECC E1 en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
    let partner1 = "";
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "eecc.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA EECC A" }, { id: ORG_B, name: "ORG SINTETICA EECC B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO EECC", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const [org, cli] of [[ORG_A, CLIENT_A], [ORG_B, CLIENT_B]]) {
            await db.chartAccount.createMany({ data: chartModelAccounts("COMMERCIAL").map((a) => ({ organizationId: org, clientId: cli, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        }
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("guarda y vuelve a guardar los datos societarios", async () => {
        await db.$transaction((tx) => saveCorporate(tx, scopeA, { legalForm: "SAS", legalName: "Sintética SAS", jurisdiction: "SANTA_CRUZ", fiscalCloseDay: 31, fiscalCloseMonth: 12, noAmendments: true }));
        await db.$transaction((tx) => saveCorporate(tx, scopeA, { legalForm: "SAS", legalName: "Sintética SAS", jurisdiction: "SANTA_CRUZ", fiscalCloseDay: 31, fiscalCloseMonth: 12, noAmendments: true, statuteRegisteredOn: "2020-03-15" }));
        const c = await db.clientCorporate.findUniqueOrThrow({ where: { clientId: CLIENT_A } });
        expect([c.legalName, c.organizationId, c.statuteRegisteredOn?.toISOString().slice(0, 10)]).toEqual(["Sintética SAS", ORG_A, "2020-03-15"]);
        await expect(db.$transaction((tx) => saveCorporate(tx, scopeA, { jurisdiction: "MENDOZA" }))).rejects.toBeInstanceOf(ValidationError);
    });

    it("socios: alta, CUIT repetido, referencias de otro cliente y baja con aportes", async () => {
        partner1 = (await db.$transaction((tx) => createRecord(tx, scopeA, "partners", { fullName: "Socio Uno", cuit: CUIT_1, sharePercent: "60" }))).id;
        await db.$transaction((tx) => createRecord(tx, scopeA, "partners", { fullName: "Socia Dos", cuit: CUIT_2, sharePercent: "40" }));
        await expect(db.$transaction((tx) => createRecord(tx, scopeA, "partners", { fullName: "Repetido", cuit: CUIT_1 }))).rejects.toBeInstanceOf(ConflictError);
        const otherPartner = (await db.$transaction((tx) => createRecord(tx, scopeB, "partners", { fullName: "Ajeno", cuit: CUIT_1 }))).id;
        await expect(db.$transaction((tx) => createRecord(tx, scopeA, "contributions", { partnerId: otherPartner, integratedOn: "2025-05-01", amount: "1000", medium: "TRANSFER" }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => createRecord(tx, scopeA, "contributions", { partnerId: partner1, integratedOn: "2025-05-01", amount: "1000", medium: "TRANSFER" }));
        await expect(db.$transaction((tx) => deleteRecord(tx, scopeA, "partners", partner1))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => updateRecord(tx, scopeB, "partners", partner1, { fullName: "X", cuit: CUIT_2 }))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => updateRecord(tx, scopeA, "partners", partner1, { fullName: "Socio Uno", cuit: CUIT_1, sharePercent: "60.0000" }));
    });

    it("capital, administradores y actas", async () => {
        const minute = (await db.$transaction((tx) => createRecord(tx, scopeA, "minutes", { kind: "PARTNERS", heldOn: "2020-03-01", topics: "Constitución" }))).id;
        await db.$transaction((tx) => createRecord(tx, scopeA, "capital", { kind: "SUBSCRIPTION", date: "2020-03-15", shareClass: "Ordinarias de 1 voto", quantity: "100000", nominalValue: "1", subscribedAmount: "100000", paidInAmount: "25000", minuteId: minute }));
        await db.$transaction((tx) => createRecord(tx, scopeA, "officers", { fullName: "Socio Uno", cuit: CUIT_1, position: "Administrador titular", signsStatements: true }));
        await expect(db.$transaction((tx) => deleteRecord(tx, scopeA, "minutes", minute))).rejects.toBeInstanceOf(ConflictError);
    });

    it("atributos: la sugerencia no pisa lo cargado y no se aceptan cuentas de otro cliente", async () => {
        const caja = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01.01.01" } });
        await db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: caja.id, attributes: { espGroup: "CASH_BANKS", termClass: "CURRENT", monetary: true, cashFlow: "CASH_EQUIVALENT" } }] }));
        const r = await db.$transaction((tx) => applySuggestedAttributes(tx, scopeA));
        const imputables = await db.chartAccount.count({ where: { clientId: CLIENT_A, imputable: true } });
        expect(r.applied).toBe(imputables - 2); // la ya cargada y la de partidas pendientes
        expect((await db.chartAccount.findUniqueOrThrow({ where: { id: caja.id } })).eeccCashFlow).toBe("CASH_EQUIVALENT");
        // Atributos cargados sin rubro: la sugerencia completa el rubro y conserva lo cargado.
        const banco = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01.01.02" } });
        await db.chartAccount.update({ where: { id: banco.id }, data: { eeccEspGroup: null, eeccTermClass: null, eeccMonetary: null, eeccAnnex: null, eeccCashFlow: "CASH_EQUIVALENT", eeccRelatedParty: false } });
        await db.$transaction((tx) => applySuggestedAttributes(tx, scopeA));
        const b = await db.chartAccount.findUniqueOrThrow({ where: { id: banco.id } });
        expect([b.eeccEspGroup, b.eeccCashFlow, b.eeccMonetary]).toEqual(["CASH_BANKS", "CASH_EQUIVALENT", true]);
        // Guardado con los atributos leídos (base): si otra persona cambió la cuenta, se rechaza sin pisarla.
        const leido = attributesFromRow(await db.chartAccount.findUniqueOrThrow({ where: { id: caja.id } }));
        await db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: caja.id, base: leido, attributes: { ...leido, cashFlow: "OPERATING" } }] }));
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: caja.id, base: leido, attributes: { ...leido, monetary: false } }] }))).rejects.toBeInstanceOf(ConflictError);
        expect((await db.chartAccount.findUniqueOrThrow({ where: { id: caja.id } })).eeccCashFlow).toBe("OPERATING");
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: caja.id, base: { espGroup: 1 }, attributes: leido }] }))).rejects.toBeInstanceOf(ValidationError);
        const ajena = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_B, code: "1.01.01.01" } });
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: ajena.id, attributes: {} }] }))).rejects.toBeInstanceOf(ValidationError);
        const rubro = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, code: "1.01" } });
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: rubro.id, attributes: {} }] }))).rejects.toBeInstanceOf(ValidationError);
    });

    it("E6a: los atributos de CENCyA 28 se guardan sólo en una entidad sin fines de lucro", async () => {
        const before = await db.clientCorporate.findFirst({ where: { clientId: CLIENT_B } });
        const acc = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_B, imputable: true, code: { startsWith: "4." } }, orderBy: { code: "asc" } });
        const recurso = { ...attributesFromRow(acc), espGroup: "RESULT", termClass: null, monetary: false, erGroup: "SALES", expenseFunction: null, expenseNature: null, annex: null, cashFlow: "OPERATING", relatedParty: false, resourceType: "SPECIFIC", expenseDestination: null };
        try {
            await db.$transaction((tx) => saveCorporate(tx, scopeB, { legalForm: "SRL" }));
            await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeB, { items: [{ accountId: acc.id, attributes: recurso }] }))).rejects.toBeInstanceOf(ValidationError);
            await db.$transaction((tx) => saveCorporate(tx, scopeB, { legalForm: "CIVIL_ASSOCIATION", incomeTaxExempt: true, esflEepnMode: "COMBINED" }));
            const corp = await db.clientCorporate.findFirstOrThrow({ where: { clientId: CLIENT_B } });
            expect([corp.nonProfit, corp.incomeTaxExempt, corp.esflEepnMode]).toEqual([true, true, "COMBINED"]);
            await db.$transaction((tx) => saveChartAttributes(tx, scopeB, { items: [{ accountId: acc.id, attributes: recurso }] }));
            const saved = await db.chartAccount.findUniqueOrThrow({ where: { id: acc.id } });
            expect([saved.eeccErGroup, saved.eeccResourceType]).toEqual(["SALES", "SPECIFIC"]);
            // La base admite el renglón y los rubros de CENCyA 28 y rechaza valores fuera del catálogo.
            await db.$transaction((tx) => saveChartAttributes(tx, scopeB, { items: [{ accountId: acc.id, attributes: { ...recurso, erGroup: "ORDINARY", resourceType: null, expenseDestination: "GENERAL", expenseNature: "SALARIES" } }] }));
            await expect(db.$executeRawUnsafe(`UPDATE "ChartAccount" SET "eeccResourceType" = 'OTRO' WHERE id = '${acc.id}'`)).rejects.toThrow(/ChartAccount_eecc_check/);
            await expect(db.$executeRawUnsafe(`UPDATE "ClientCorporate" SET "nonProfit" = false WHERE "clientId" = '${CLIENT_B}'`)).rejects.toThrow(/ClientCorporate_esfl_check/);
        } finally {
            await db.chartAccount.update({ where: { id: acc.id }, data: { eeccEspGroup: acc.eeccEspGroup, eeccTermClass: acc.eeccTermClass, eeccMonetary: acc.eeccMonetary, eeccErGroup: acc.eeccErGroup, eeccExpenseFunction: acc.eeccExpenseFunction, eeccExpenseNature: acc.eeccExpenseNature, eeccAnnex: acc.eeccAnnex, eeccCashFlow: acc.eeccCashFlow, eeccRelatedParty: acc.eeccRelatedParty, eeccResourceType: null, eeccExpenseDestination: null } });
            if (!before) await db.clientCorporate.deleteMany({ where: { clientId: CLIENT_B } });
            else await db.clientCorporate.update({ where: { clientId: CLIENT_B }, data: { legalForm: before.legalForm, nonProfit: before.nonProfit, incomeTaxExempt: before.incomeTaxExempt, esflEepnMode: before.esflEepnMode } });
        }
    });

    it("socio vinculado a una cuenta (Anexo V): sólo de parte relacionada, sólo del cliente, y se suelta al desmarcarla", async () => {
        const acc = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT_A, imputable: true, code: { startsWith: "2." } } });
        const rp = { ...attributesFromRow(acc), espGroup: "LOANS", termClass: "CURRENT", monetary: true, annex: null, cashFlow: "FINANCING", relatedParty: true } as const;
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: { ...rp, relatedParty: false }, partnerId: partner1 }] }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: rp, partnerId: partner1 }] }));
        expect((await db.chartAccount.findUniqueOrThrow({ where: { id: acc.id } })).eeccPartnerId).toBe(partner1);
        // Con el socio leído distinto del guardado (otra persona lo cambió), se rechaza.
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: rp, partnerId: null, basePartnerId: "otro" }] }))).rejects.toBeInstanceOf(ConflictError);
        // El socio de otro cliente no se acepta; borrar un socio con cuentas vinculadas tampoco.
        const ajeno = await db.clientPartner.findFirst({ where: { clientId: CLIENT_B } });
        if (ajeno) await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: rp, partnerId: ajeno.id }] }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: rp, partnerId: "no_existe" }] }))).rejects.toBeInstanceOf(ValidationError);
        // Al dejar de ser parte relacionada, el vínculo se borra.
        await db.$transaction((tx) => saveChartAttributes(tx, scopeA, { items: [{ accountId: acc.id, attributes: { ...rp, relatedParty: false }, basePartnerId: partner1 }] }));
        expect((await db.chartAccount.findUniqueOrThrow({ where: { id: acc.id } })).eeccPartnerId).toBeNull();
    });

    it("la base rechaza valores fuera del catálogo", async () => {
        await expect(db.$executeRawUnsafe(`UPDATE "ChartAccount" SET "eeccEspGroup" = 'OTRO' WHERE "clientId" = '${CLIENT_A}' AND code = '1.01.01.01'`)).rejects.toThrow(/ChartAccount_eecc_check/);
        await expect(db.$executeRawUnsafe(`INSERT INTO "ClientPartner" (id, "organizationId", "clientId", "fullName", cuit, "updatedAt") VALUES ('p_bad', '${ORG_A}', '${CLIENT_A}', 'X', '20123456786', now())`)).rejects.toThrow(/ClientPartner_values_check/);
        // Día de cierre imposible para el mes (31/02) y suscripción con más integrado que suscripto.
        await expect(db.$executeRawUnsafe(`UPDATE "ClientCorporate" SET "fiscalCloseDay" = 31, "fiscalCloseMonth" = 2 WHERE "clientId" = '${CLIENT_A}'`)).rejects.toThrow(/ClientCorporate_values_check/);
        await expect(db.$executeRawUnsafe(`UPDATE "ClientCorporate" SET "fiscalCloseDay" = 15, "fiscalCloseMonth" = NULL WHERE "clientId" = '${CLIENT_A}'`)).rejects.toThrow(/ClientCorporate_values_check/);
        await expect(db.$executeRawUnsafe(`UPDATE "ClientCorporate" SET "fiscalCloseDay" = NULL, "fiscalCloseMonth" = 6 WHERE "clientId" = '${CLIENT_A}'`)).rejects.toThrow(/ClientCorporate_values_check/);
        await expect(db.clientCapitalEvent.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, kind: "SUBSCRIPTION", date: new Date("2021-01-01"), shareClass: "Ordinarias", quantity: "10", nominalValue: "1", subscribedAmount: "10", paidInAmount: "11" } })).rejects.toThrow(/ClientCapitalEvent_values_check/);
    });

    it("la base no deja vincular un aporte o un préstamo con el socio de otro cliente de la misma organización", async () => {
        const otro = await db.client.create({ data: { name: "OTRO CLIENTE SINTETICO MISMA ORG", cuit: "20700000037", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A } });
        await expect(db.clientContribution.create({ data: { organizationId: ORG_A, clientId: otro.id, partnerId: partner1, integratedOn: new Date("2025-05-01"), amount: "1", medium: "TRANSFER" } })).rejects.toThrow(/partnerId_clientId_organizationId_fkey/);
        await expect(db.clientPartnerLoan.create({ data: { organizationId: ORG_A, clientId: otro.id, partnerId: partner1, date: new Date("2025-05-01"), amount: "1", direction: "RECEIVED" } })).rejects.toThrow(/partnerId_clientId_organizationId_fkey/);
    });

    it("ejercicio: número y clasificación; faltantes con las cuentas usadas", async () => {
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio 2025", startDate: "2025-01-01", endDate: "2025-12-31" }))).id;
        await expect(db.$executeRawUnsafe(`UPDATE "FiscalYear" SET status = 'X' WHERE id = '${fyId}'`)).rejects.toThrow(/FiscalYear_eecc_check/);
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", [line("1.01.01.01", "100", "0"), line("1.01.08.01", "50", "0"), line("3.01.01.01", "0", "150")]));
        await expect(db.$transaction((tx) => saveFiscalYearEecc(tx, scopeA, fyId, { entitySize: "SMALL" }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => saveFiscalYearEecc(tx, scopeA, fyId, { number: 5, entitySize: "SMALL", entitySizeBasis: "Interp. 18 FACPCE" }));
        await expect(db.$transaction((tx) => saveFiscalYearEecc(tx, scopeB, fyId, { number: 1 }))).rejects.toBeInstanceOf(NotFoundError);

        const data = await loadEeccData(db, ORG_A, CLIENT_A);
        expect([data.partners.length, data.capital.length, data.contributions.length, data.fiscalYears[0].number]).toEqual([2, 1, 1, 5]);
        const missing = (await readinessFor(db, data, ORG_A, CLIENT_A, fyId)).map((m) => `${m.area}: ${m.message}`);
        // Un ejercicio que no es del cliente se rechaza (no se omiten los faltantes del plan).
        await expect(readinessFor(db, data, ORG_A, CLIENT_A, "ejercicio-de-otro")).rejects.toBeInstanceOf(NotFoundError);
        expect(missing).toContain("CHART: cuenta 1.01.08.01 Partidas pendientes de imputación: rubro");
        expect(missing).toContain("AUDITOR: contador del estudio que firma el informe (Configuración)");
        expect(missing.some((m) => m.startsWith("CHART: cuenta 1.01.01.01"))).toBe(false);
        expect(missing.some((m) => m.startsWith("PARTNERS"))).toBe(false);
    });

    it("contadores del estudio: alta, CUIT repetido y baja lógica", async () => {
        const a = await db.$transaction((tx) => createAuditor(tx, ORG_A, PROFILE, { fullName: "Contadora Sintética", title: "Contadora Pública", registration: "C.P.C.E.S.C. T° I F° 1", cuit: CUIT_2 }));
        await expect(db.$transaction((tx) => createAuditor(tx, ORG_A, PROFILE, { fullName: "Otra", title: "CP", registration: "M", cuit: CUIT_2 }))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => updateAuditor(tx, ORG_B, PROFILE, a.id, { fullName: "X", title: "CP", registration: "M", cuit: CUIT_2 }))).rejects.toBeInstanceOf(NotFoundError);
        await db.$transaction((tx) => updateAuditor(tx, ORG_A, PROFILE, a.id, { fullName: "Contadora Sintética", title: "Contadora Pública", registration: "C.P.C.E.S.C. T° I F° 1", cuit: CUIT_2, active: false }));
        expect((await listAuditors(db, ORG_A)).map((x) => x.active)).toEqual([false]);
        const audits = await db.auditLog.findMany({ where: { organizationId: ORG_A, action: { startsWith: "eecc." } }, select: { action: true } });
        expect(new Set(audits.map((x) => x.action))).toEqual(new Set(["eecc.corporate_save", "eecc.record_create", "eecc.record_update", "eecc.chart_attributes_save", "eecc.chart_attributes_suggest", "eecc.fiscal_year_save", "eecc.auditor_create", "eecc.auditor_update"]));
    });

    it("borrar el cliente borra sus datos societarios", async () => {
        // Registros que apuntan a socios y actas del mismo cliente: el borrado en cascada no debe chocar con esas referencias.
        const minute = (await db.$transaction((tx) => createRecord(tx, scopeA, "minutes", { kind: "PARTNERS", heldOn: "2025-04-30", topics: "Aporte irrevocable" }))).id;
        await db.$transaction((tx) => createRecord(tx, scopeA, "contributions", { partnerId: partner1, integratedOn: "2025-06-01", amount: "500", medium: "TRANSFER", approvalMinuteId: minute }));
        await db.$transaction((tx) => createRecord(tx, scopeA, "loans", { partnerId: partner1, date: "2025-07-01", amount: "700", direction: "RECEIVED" }));
        await db.journalEntry.deleteMany({ where: { organizationId: ORG_A } });
        await db.client.delete({ where: { id: CLIENT_A } });
        expect(await db.clientCorporate.count({ where: { clientId: CLIENT_A } })).toBe(0);
        expect(await db.clientPartner.count({ where: { clientId: CLIENT_A } })).toBe(0);
        expect(await db.clientMinute.count({ where: { clientId: CLIENT_A } })).toBe(0);
        expect(await db.clientContribution.count({ where: { clientId: CLIENT_A } })).toBe(0);
        expect(await db.clientPartnerLoan.count({ where: { clientId: CLIENT_A } })).toBe(0);
        expect(await db.clientCapitalEvent.count({ where: { clientId: CLIENT_A } })).toBe(0);
    });
});
