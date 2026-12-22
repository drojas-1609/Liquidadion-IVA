import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { clearInvestments, computeAndSaveInvestments, importInvestments, investmentSourceKey, loadInvestments, postInvestments, unpostInvestments } from "@/lib/eecc/investments-service";
import { loadAxi } from "@/lib/eecc/axi-service";
import { investmentsWorkbook } from "@/lib/eecc/investments-export";

/**
 * EECC · etapa E3c (inversiones) contra un PostgreSQL 17 LOCAL Y DESCARTABLE,
 * con datos SINTÉTICOS e índices ficticios de 1992/1993 (no se cruzan con la
 * serie real ni con las otras pruebas del EECC).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_invt_a", ORG_B = "org_invt_b", CLIENT_A = "cli_invt_a", CLIENT_B = "cli_invt_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e5";
const IMPORT = "imp_invt_sintetico";
const MONTHS: [string, string][] = [["1992-12", "100"], ["1993-01", "110"], ["1993-02", "120"], ["1993-03", "125"]];
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
type Attr = { code: string; name: string; esp: string; monetary?: boolean; er?: string };
const PLAN: Attr[] = [
    { code: "1.01.01.01", name: "Caja", esp: "CASH_BANKS", monetary: true },
    { code: "1.01.04.01", name: "Fondos comunes de inversión", esp: "INVESTMENTS", monetary: false },
    { code: "1.01.04.02", name: "Plazos fijos", esp: "INVESTMENTS", monetary: true },
    { code: "3.01.01.01", name: "Capital social", esp: "EQ_CAPITAL" },
    { code: "3.01.01.02", name: "Ajuste de capital", esp: "EQ_CAPITAL_ADJ" },
    { code: "3.03.01.01", name: "Resultados no asignados", esp: "EQ_RETAINED" },
    { code: "4.03.01.01", name: "Resultado por tenencia de inversiones", esp: "RESULT", er: "FIN_HOLDING" },
    { code: "4.09.01.01", name: "RECPAM", esp: "RESULT", er: "FIN_HOLDING" },
];
// Tenencia sintética al cierre: 500 cuotapartes × 1,60 = 800 (FCI) y un plazo fijo de 210 (la planilla pasa por Excel).
function sheet(rows: unknown[][]) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Inversiones");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(buf, { type: "buffer" }).Sheets.Inversiones, { header: 1, raw: true, defval: "" });
}
const HOLDING = () => sheet([
    ["Cuenta", "Tipo", "Descripción", "Cantidad", "Cotización", "Vencimiento", "Valuación"],
    ["1.01.04.01", "FCI", "Fondo sintético pesos", 500, 1.6, "", 800],
    ["1.01.04.02", "Plazo fijo", "Plazo fijo sintético", "", "", "15/04/1993", 210],
    ["", "Total", "", "", "", "", 1010],
]);
const SHA = "b".repeat(64);

describe.skipIf(!raw)("EECC E3c · inversiones en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
    const id: Record<string, string> = {};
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
        await db.profile.create({ data: { id: PROFILE, email: "invt.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA INVT A" }, { id: ORG_B, name: "ORG SINTETICA INVT B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO INVT", cuit: "20700000088", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000096", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const a of PLAN) {
            const c = await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: true, eeccEspGroup: a.esp, eeccMonetary: a.monetary ?? null, eeccErGroup: a.er ?? null }, select: { id: true } });
            id[a.code] = c.id;
        }
        id.other = (await db.chartAccount.create({ data: { organizationId: ORG_B, clientId: CLIENT_B, code: "4.03.01.01", name: "Tenencia B", imputable: true, eeccEspGroup: "RESULT", eeccErGroup: "FIN_HOLDING" }, select: { id: true } })).id;
        await db.facpceIndexImport.create({ data: { id: IMPORT, trigger: "SCHEDULED", status: "OK", added: MONTHS.length } });
        await db.facpceIndex.createMany({ data: MONTHS.map(([month, value]) => ({ month, value: D(value), importId: IMPORT })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1993", startDate: "1993-01-01", endDate: "1993-03-31" }))).id;
        const opening = [ol("1.01.01.01", "1000", "0"), ol("1.01.04.01", "400", "0"), ol("1.01.04.02", "200", "0"), ol("3.01.01.01", "0", "1600")];
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", opening));
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", opening));
        // Suscripción de febrero: 300.
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1993-02-10", description: "suscripción sintética",
            lines: [{ accountId: id["1.01.04.01"], debit: D(300), credit: D(0), memo: "" }, { accountId: id["1.01.01.01"], debit: D(0), credit: D(300), memo: "" }],
        }, { periodId: null, sourceKey: null }));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("sin planilla: la vista la pide, sugiere la cuenta del resultado y calcular exige la planilla", async () => {
        const v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        expect([v.source, v.saved, v.items]).toEqual([null, null, []]);
        expect(v.resultAccountId).toBe(id["4.03.01.01"]);
        expect(v.investmentAccounts.map((a) => a.label)).toEqual(["1.01.04.01 Fondos comunes de inversión", "1.01.04.02 Plazos fijos"]);
        expect(v.current.issues.map((i) => i.code)).toContain("NO_ITEMS");
        await expect(db.$transaction((tx) => computeAndSaveInvestments(tx, scopeA, fyId, {}))).rejects.toBeInstanceOf(ConflictError);
    });

    it("una planilla con errores no graba nada; una válida reemplaza la tenencia", async () => {
        const bad = await db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: [["Descripción", "Moneda", "Cantidad", "Cotización"], ["X", "USD", "1", "1"]], name: "malo.xlsx", sha256: SHA, defaultAccountId: id["1.01.04.01"] }));
        expect(bad.ok).toBe(false);
        expect(await db.eeccInvestmentRun.count({ where: { fiscalYearId: fyId } })).toBe(0);
        await expect(db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: HOLDING(), name: "x.xlsx", sha256: SHA, defaultAccountId: id.other }))).rejects.toBeInstanceOf(ValidationError);
        const ok = await db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: HOLDING(), name: "inversiones-sinteticas.xlsx", sha256: SHA, defaultAccountId: null }));
        expect([ok.ok, ok.items, ok.issues]).toEqual([true, 2, []]);
        const again = await db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: HOLDING(), name: "inversiones-sinteticas.xlsx", sha256: SHA, defaultAccountId: null }));
        expect(again.items).toBe(2);
        expect(await db.eeccInvestmentItem.count({ where: { fiscalYearId: fyId } })).toBe(2);
        const v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        expect(v.items.map((i) => [i.position, i.kind, i.currency, i.quantity, i.unitPrice, i.exchangeRate, i.maturityDate, i.value])).toEqual([
            [2, "FCI", "ARS", "500", "1.6", null, null, "800.00"],
            [3, "TERM_DEPOSIT", "ARS", "1", "210", null, "1993-04-15", "210.00"],
        ]);
        expect(v.source?.name).toBe("inversiones-sinteticas.xlsx");
    });

    it("calcula con el mayor de la base, registra el asiento en el histórico y no se cuenta a sí mismo", async () => {
        await expect(db.$transaction((tx) => postInvestments(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => computeAndSaveInvestments(tx, scopeA, fyId, { resultAccountId: id.other }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => computeAndSaveInvestments(tx, scopeA, fyId, {}));
        let v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        expect(v.saved).toMatchObject({ status: "PROPOSED", stale: false });
        expect(v.current.rows.map((r) => [r.closingValue, r.ledger, r.adjustment])).toEqual([["800.00", "700.00", "100.00"], ["210.00", "200.00", "10.00"]]);
        expect(v.current.entryLines.map((l) => [v.accountLabels[l.accountId].split(" ")[0], l.debit, l.credit])).toEqual([["1.01.04.01", "100.00", "0.00"], ["1.01.04.02", "10.00", "0.00"], ["4.03.01.01", "0.00", "110.00"]]);
        const first = await db.$transaction((tx) => postInvestments(tx, scopeA, fyId));
        const e = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: investmentSourceKey(fyId) } }, select: { kind: true, ledger: true, fiscalYearId: true, date: true, number: true } });
        expect([e.kind, e.ledger, e.fiscalYearId, e.date.toISOString().slice(0, 10), e.number]).toEqual(["INVESTMENT", "HISTORIC", fyId, "1993-03-31", first.entryNumber]);
        v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        expect(v.saved).toMatchObject({ status: "POSTED", stale: false, entryNumber: first.entryNumber });
        const second = await db.$transaction((tx) => postInvestments(tx, scopeA, fyId));
        expect([second.entryNumber, second.replaced]).toEqual([first.entryNumber, true]);
        await expect(db.$transaction((tx) => clearInvestments(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
    });

    it("el AXI deja el fondo a la cotización de cierre, no toca el plazo fijo y lleva la reexpresión al resultado por tenencia", async () => {
        const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        const fci = a.current.rows.find((r) => r.code === "1.01.04.01")!;
        expect([fci.treatment, fci.nominal, fci.restated, fci.adjustment]).toEqual(["CURRENT_VALUE", "800.00", "800.00", "0.00"]);
        expect(a.current.rows.find((r) => r.code === "1.01.04.02")!.treatment).toBe("MONETARY");
        // 400 × 1,25 + 300 × 125/120 + 100 = 912,50 → la diferencia de 112,50 va al resultado por tenencia.
        const ten = a.current.rows.find((r) => r.code === "4.03.01.01")!;
        expect([ten.nominal, ten.restated, ten.adjustment]).toEqual(["-110.00", "2.50", "112.50"]);
    });

    it("si el asiento del libro se aparta del papel, el AXI reexpresa como siempre", async () => {
        const entry = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: investmentSourceKey(fyId) } }, select: { lines: { select: { id: true, accountId: true } } } });
        const line = entry.lines.find((l) => l.accountId === id["1.01.04.01"])!;
        const other = entry.lines.find((l) => l.accountId === id["4.03.01.01"])!;
        await db.journalLine.update({ where: { id: line.id }, data: { debit: D(90) } });
        await db.journalLine.update({ where: { id: other.id }, data: { credit: D(100) } });
        try {
            const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
            expect(a.current.rows.find((r) => r.code === "1.01.04.01")!.treatment).toBe("RESTATED");
        } finally {
            await db.journalLine.update({ where: { id: line.id }, data: { debit: D(100) } });
            await db.journalLine.update({ where: { id: other.id }, data: { credit: D(110) } });
        }
    });

    it("un cambio en el mayor deja el cálculo viejo y bloquea el registro hasta recalcular", async () => {
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "BANK_STATEMENT", date: "1993-03-15", description: "rescate sintético",
            lines: [{ accountId: id["1.01.01.01"], debit: D(50), credit: D(0), memo: "" }, { accountId: id["1.01.04.01"], debit: D(0), credit: D(50), memo: "" }],
        }, { periodId: null, sourceKey: null }));
        expect((await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId))).saved?.stale).toBe(true);
        await expect(db.$transaction((tx) => postInvestments(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        const r = await db.$transaction((tx) => computeAndSaveInvestments(tx, scopeA, fyId, {}));
        expect(r.postedOutdated).toBe(true);
        await db.$transaction((tx) => postInvestments(tx, scopeA, fyId));
        const v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        expect(v.current.entryLines.find((l) => l.accountId === id["1.01.04.01"])?.debit).toBe("150.00");
    });

    it("el papel de trabajo se exporta a Excel", async () => {
        const v = await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId));
        const wb = XLSX.read(investmentsWorkbook(v.current, v.items, { client: "CLIENTE SINTETICO INVT", fiscalYear: v.fiscalYear.name, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate, source: v.source?.name ?? null }, v.accountLabels), { type: "buffer" });
        expect(wb.SheetNames).toEqual(["Resumen", "Tenencia", "Asiento propuesto"]);
        const items = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Tenencia, { header: 1 });
        expect(items[1]).toEqual([2, "1.01.04.01 Fondos comunes de inversión", "Fondo común de inversión", "Fondo sintético pesos", "ARS", 500, 1.6, "", "", 800]);
    });

    it("con el ejercicio cerrado nada se modifica; otra organización no ve las inversiones; la base rechaza valores inválidos", async () => {
        await db.fiscalYear.update({ where: { id: fyId }, data: { status: "CLOSED" } });
        try {
            await expect(db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: HOLDING(), name: "x.xlsx", sha256: SHA, defaultAccountId: null }))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => computeAndSaveInvestments(tx, scopeA, fyId, {}))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => unpostInvestments(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
            expect((await db.$transaction((tx) => loadInvestments(tx, scopeA, fyId))).editable).toBe(false);
        } finally {
            await db.fiscalYear.update({ where: { id: fyId }, data: { status: "OPEN" } });
        }
        await expect(db.$transaction((tx) => loadInvestments(tx, scopeB, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => importInvestments(tx, scopeB, fyId, { rows: HOLDING(), name: "x.xlsx", sha256: SHA, defaultAccountId: null }))).rejects.toBeInstanceOf(NotFoundError);
        const it0 = await db.eeccInvestmentItem.findFirstOrThrow({ where: { fiscalYearId: fyId } });
        await expect(db.eeccInvestmentItem.update({ where: { id: it0.id }, data: { quantity: D(-1) } })).rejects.toThrow();
        await expect(db.eeccInvestmentItem.update({ where: { id: it0.id }, data: { kind: "OTRO" } })).rejects.toThrow();
        await expect(db.eeccInvestmentItem.update({ where: { id: it0.id }, data: { currency: "USD" } })).rejects.toThrow();
        await expect(db.eeccInvestmentRun.updateMany({ where: { fiscalYearId: fyId }, data: { status: "OTRO" } })).rejects.toThrow();
        await expect(db.eeccInvestmentRun.updateMany({ where: { fiscalYearId: fyId }, data: { paper: Prisma.DbNull } })).rejects.toThrow();
    });

    it("quitar el asiento y borrar la planilla; borrar el cliente borra las inversiones", async () => {
        await db.$transaction((tx) => unpostInvestments(tx, scopeA, fyId));
        expect(await db.journalEntry.count({ where: { sourceKey: investmentSourceKey(fyId) } })).toBe(0);
        expect((await db.eeccInvestmentRun.findFirstOrThrow({ where: { fiscalYearId: fyId } })).status).toBe("PROPOSED");
        await db.$transaction((tx) => clearInvestments(tx, scopeA, fyId));
        expect([await db.eeccInvestmentItem.count({ where: { fiscalYearId: fyId } }), await db.eeccInvestmentRun.count({ where: { fiscalYearId: fyId } })]).toEqual([0, 0]);
        await db.$transaction((tx) => importInvestments(tx, scopeA, fyId, { rows: HOLDING(), name: "inversiones-sinteticas.xlsx", sha256: SHA, defaultAccountId: null }));
        await db.journalEntry.deleteMany({ where: { organizationId: ORG_A } });
        await db.client.delete({ where: { id: CLIENT_A } });
        expect(await db.eeccInvestmentItem.count({ where: { organizationId: ORG_A } })).toBe(0);
        expect(await db.eeccInvestmentRun.count({ where: { organizationId: ORG_A } })).toBe(0);
    });
});
