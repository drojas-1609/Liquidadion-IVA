import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { computeAndSaveDepreciation, createFixedAsset, deleteFixedAsset, depreciationSourceKey, listFixedAssets, loadDepreciation, postDepreciation, unpostDepreciation, updateFixedAsset } from "@/lib/eecc/fixed-assets-service";
import { loadAxi } from "@/lib/eecc/axi-service";
import { fixedAssetsWorkbook } from "@/lib/eecc/fixed-assets-export";

/**
 * EECC · etapa E3a (bienes de uso) contra un PostgreSQL 17 LOCAL Y DESCARTABLE,
 * con datos SINTÉTICOS e índices ficticios de 1997/1999 (no se cruzan con la
 * serie real ni con la prueba del AXI).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_fa_a", ORG_B = "org_fa_b", CLIENT_A = "cli_fa_a", CLIENT_B = "cli_fa_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e3";
const IMPORT = "imp_fa_sintetico";
const MONTHS: [string, string][] = [["1997-06", "50"], ["1998-12", "80"], ["1999-01", "90"], ["1999-02", "95"], ["1999-03", "100"]];
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
type Attr = { code: string; name: string; esp: string; monetary?: boolean; er?: string; nature?: string };
const PLAN: Attr[] = [
    { code: "1.01.01.01", name: "Caja", esp: "CASH_BANKS", monetary: true },
    { code: "1.02.01.01", name: "Rodados", esp: "FIXED_ASSETS", monetary: false },
    { code: "1.02.01.09", name: "Amortización acumulada rodados", esp: "FIXED_ASSETS", monetary: false },
    { code: "3.01.01.01", name: "Capital social", esp: "EQ_CAPITAL" },
    { code: "3.01.01.02", name: "Ajuste de capital", esp: "EQ_CAPITAL_ADJ" },
    { code: "3.03.01.01", name: "Resultados no asignados", esp: "EQ_RETAINED" },
    { code: "4.09.01.01", name: "RECPAM", esp: "RESULT", er: "FIN_HOLDING" },
    { code: "5.01.01.02", name: "Amortizaciones", esp: "RESULT", er: "ADMIN", nature: "DEPRECIATION" },
];

describe.skipIf(!raw)("EECC E3a · bienes de uso en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "", assetId = "";
    const id: Record<string, string> = {};
    const rodado = () => ({ annex: "I", category: "Rodados", description: "Utilitario sintético", acquisitionDate: "1997-06-10", cost: "1200", usefulLifeYears: 4, assetAccountId: id["1.02.01.01"], accumulatedAccountId: id["1.02.01.09"], expenseAccountId: id["5.01.01.02"] });
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.journalEntry.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.organization.deleteMany({ where: { id: org } });
        }
        await db.facpceIndex.deleteMany({ where: { importId: IMPORT } });
        await db.facpceIndexImport.deleteMany({ where: { id: IMPORT } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "fa.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA FA A" }, { id: ORG_B, name: "ORG SINTETICA FA B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO FA", cuit: "20700000037", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000045", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const a of PLAN) {
            const c = await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: true, eeccEspGroup: a.esp, eeccMonetary: a.monetary ?? null, eeccErGroup: a.er ?? null, eeccExpenseNature: a.nature ?? null }, select: { id: true } });
            id[a.code] = c.id;
        }
        id.other = (await db.chartAccount.create({ data: { organizationId: ORG_B, clientId: CLIENT_B, code: "1.02.01.01", name: "Rodados B", imputable: true }, select: { id: true } })).id;
        await db.facpceIndexImport.create({ data: { id: IMPORT, trigger: "SCHEDULED", status: "OK", added: MONTHS.length } });
        await db.facpceIndex.createMany({ data: MONTHS.map(([month, value]) => ({ month, value: D(value), importId: IMPORT })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1999", startDate: "1999-01-01", endDate: "1999-03-31" }))).id;
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", [ol("1.01.01.01", "1000", "0"), ol("1.02.01.01", "1200", "0"), ol("1.02.01.09", "0", "600"), ol("3.01.01.01", "0", "1000"), ol("3.03.01.01", "0", "600")]));
        // Moneda de diciembre de 1998: rodado 1200 × 80/50.
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", [ol("1.01.01.01", "1000", "0"), ol("1.02.01.01", "1920", "0"), ol("1.02.01.09", "0", "960"), ol("3.01.01.01", "0", "1000"), ol("3.01.01.02", "0", "500"), ol("3.03.01.01", "0", "460")]));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("alta del bien: valida cuentas del cliente y lo lista", async () => {
        await expect(db.$transaction((tx) => createFixedAsset(tx, scopeA, { ...rodado(), assetAccountId: id.other }))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => createFixedAsset(tx, scopeA, { ...rodado(), cost: "-5" }))).rejects.toBeInstanceOf(ValidationError);
        assetId = (await db.$transaction((tx) => createFixedAsset(tx, scopeA, rodado()))).id;
        const l = await db.$transaction((tx) => listFixedAssets(tx, scopeA));
        expect(l.assets.map((a) => [a.description, a.cost, a.acquisitionDate])).toEqual([["Utilitario sintético", "1200.00", "1997-06-10"]]);
        expect(l.lockedUntil).toBeNull();
    });

    it("calcula con los datos de la base: amortización, moneda de cierre y control contra el mayor", async () => {
        const v = await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId));
        expect(v.saved).toBeNull();
        expect(v.current.blocked).toBe(false);
        expect(v.current.issues).toEqual([]);
        expect(v.current.details.map((d) => [d.yearsBefore, d.coefficient, d.historic.accumStart, d.historic.depreciation, d.restated?.costEnd])).toEqual([[2, "2.000000", "600.00", "300.00", "2400.00"]]);
        expect(v.current.entryLines.map((l) => [v.accountLabels[l.accountId].split(" ")[0], l.debit, l.credit])).toEqual([["5.01.01.02", "300.00", "0.00"], ["1.02.01.09", "0.00", "300.00"]]);
        expect(v.current.ledger.map((l) => [l.kind, l.expected, l.ledger, l.difference])).toEqual([["COST", "1200.00", "1200.00", "0.00"], ["ACCUMULATED", "-900.00", "-900.00", "0.00"]]);
    });

    it("registrar exige un cálculo guardado y al día; el asiento va al libro histórico y no se cuenta a sí mismo", async () => {
        await expect(db.$transaction((tx) => postDepreciation(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        await db.$transaction((tx) => computeAndSaveDepreciation(tx, scopeA, fyId));
        const first = await db.$transaction((tx) => postDepreciation(tx, scopeA, fyId));
        const e = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: depreciationSourceKey(fyId) } }, select: { kind: true, ledger: true, fiscalYearId: true, date: true, number: true } });
        expect([e.kind, e.ledger, e.fiscalYearId, e.date.toISOString().slice(0, 10), e.number]).toEqual(["DEPRECIATION", "HISTORIC", fyId, "1999-03-31", first.entryNumber]);
        const v = await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId));
        expect(v.saved).toMatchObject({ status: "POSTED", stale: false, entryNumber: first.entryNumber });
        expect(v.current.ledger.every((l) => l.difference === "0.00")).toBe(true);
    });

    it("el AXI reexpresa la amortización desde el mes de alta del bien (sin aviso de consumo)", async () => {
        const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        const gasto = a.current.rows.find((r) => r.code === "5.01.01.02")!;
        expect(gasto.months.map((m) => [m.month, m.nominal, m.coefficient, m.restated])).toEqual([["1997-06", "300.00", "2.000000", "600.00"]]);
        expect(gasto.restated).toBe("600.00");
        const acum = a.current.rows.find((r) => r.code === "1.02.01.09")!;
        expect([acum.nominal, acum.restated]).toEqual(["-1260.00", "-1800.00"]);
        expect(a.current.issues.map((i) => i.code)).not.toContain("CONSUMPTION");
    });

    it("con un ejercicio cerrado, el bien sólo admite cambios de rubro, descripción o baja posterior", async () => {
        await db.fiscalYear.update({ where: { id: fyId }, data: { status: "CLOSED" } });
        try {
            await expect(db.$transaction((tx) => updateFixedAsset(tx, scopeA, assetId, { ...rodado(), cost: "1300" }))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => updateFixedAsset(tx, scopeA, assetId, { ...rodado(), disposalDate: "1999-02-01" }))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => deleteFixedAsset(tx, scopeA, assetId))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => createFixedAsset(tx, scopeA, { ...rodado(), acquisitionDate: "1999-03-01" }))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => computeAndSaveDepreciation(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
            expect(await db.$transaction((tx) => updateFixedAsset(tx, scopeA, assetId, { ...rodado(), description: "Utilitario sintético (patente)", disposalDate: "1999-05-01" }))).toEqual({ ok: true });
            expect((await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId))).editable).toBe(false);
        } finally {
            await db.fiscalYear.update({ where: { id: fyId }, data: { status: "OPEN" } });
        }
        // La baja posterior al cierre no cambia el ejercicio, pero sí la ficha: queda para recalcular.
        expect((await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId))).saved?.stale).toBe(true);
        await db.$transaction((tx) => computeAndSaveDepreciation(tx, scopeA, fyId));
        expect((await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId))).current.entryLines.length).toBe(2);
    });

    it("el papel de trabajo se exporta a Excel", async () => {
        const v = await db.$transaction((tx) => loadDepreciation(tx, scopeA, fyId));
        const wb = XLSX.read(fixedAssetsWorkbook(v.current, { client: "CLIENTE SINTETICO FA", fiscalYear: v.fiscalYear.name, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate }, v.accountLabels), { type: "buffer" });
        expect(wb.SheetNames).toEqual(["Resumen", "Anexos históricos", "Anexos moneda de cierre", "Detalle por bien", "Asiento propuesto"]);
        const anexo = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Anexos moneda de cierre"], { header: 1 });
        expect(anexo[2]).toEqual(["Rodados", 2400, 0, 0, 2400, 1200, 0, 600, 1800, 600, 1200]);
    });

    it("otra organización no ve ni modifica; la base rechaza valores fuera del catálogo", async () => {
        await expect(db.$transaction((tx) => loadDepreciation(tx, scopeB, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => updateFixedAsset(tx, scopeB, assetId, rodado()))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => deleteFixedAsset(tx, scopeB, assetId))).rejects.toBeInstanceOf(NotFoundError);
        expect((await db.$transaction((tx) => listFixedAssets(tx, scopeB))).assets).toEqual([]);
        await expect(db.fixedAsset.update({ where: { id: assetId }, data: { annex: "III" } })).rejects.toThrow();
        await expect(db.fixedAsset.update({ where: { id: assetId }, data: { accumulatedAccountId: null } })).rejects.toThrow();
        await expect(db.eeccFixedAssetRun.updateMany({ where: { fiscalYearId: fyId }, data: { status: "OTRO" } })).rejects.toThrow();
    });

    it("quitar el asiento; una amortización manual se reexpresa por el mes del asiento y avisa", async () => {
        await db.$transaction((tx) => postDepreciation(tx, scopeA, fyId));
        await db.$transaction((tx) => unpostDepreciation(tx, scopeA, fyId));
        expect(await db.journalEntry.count({ where: { sourceKey: depreciationSourceKey(fyId) } })).toBe(0);
        expect((await db.eeccFixedAssetRun.findFirstOrThrow({ where: { fiscalYearId: fyId } })).status).toBe("PROPOSED");
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "SALES_BOOK", date: "1999-03-31", description: "amortización manual sintética",
            lines: [{ accountId: id["5.01.01.02"], debit: D(300), credit: D(0), memo: "" }, { accountId: id["1.02.01.09"], debit: D(0), credit: D(300), memo: "" }],
        }, { periodId: null, sourceKey: null }));
        const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        expect(a.current.issues.map((i) => i.code)).toContain("CONSUMPTION");
    });

    it("borrar el cliente borra bienes y papeles", async () => {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG_A } });
        await db.client.delete({ where: { id: CLIENT_A } });
        expect(await db.fixedAsset.count({ where: { organizationId: ORG_A } })).toBe(0);
        expect(await db.eeccFixedAssetRun.count({ where: { organizationId: ORG_A } })).toBe(0);
    });
});
