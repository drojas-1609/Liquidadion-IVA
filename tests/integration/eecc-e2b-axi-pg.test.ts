import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { axiSourceKey, computeAndSaveAxi, justifyAxi, loadAxi, postAxi, saveRecpamTolerance, unpostAxi } from "@/lib/eecc/axi-service";
import { axiWorkbook } from "@/lib/eecc/axi-export";

/**
 * EECC · etapa E2b (ajuste por inflación) contra un PostgreSQL 17 LOCAL Y
 * DESCARTABLE, con datos SINTÉTICOS. Mismo caso que tests/eecc-e2b-axi.test.ts,
 * con índices ficticios de 2000/2001 (no se cruzan con la serie real).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_axi_a", ORG_B = "org_axi_b", CLIENT_A = "cli_axi_a", CLIENT_B = "cli_axi_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e2";
const IMPORT = "imp_axi_sintetico";
const MONTHS: [string, string][] = [["2000-12", "100"], ["2001-01", "110"], ["2001-02", "120"], ["2001-03", "125"]];
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
type Attr = { code: string; name: string; esp: string; monetary?: boolean; er?: string };
const PLAN: Attr[] = [
    { code: "1.01.01.01", name: "Caja", esp: "CASH_BANKS", monetary: true },
    { code: "1.02.01.01", name: "Rodados", esp: "FIXED_ASSETS", monetary: false },
    { code: "3.01.01.01", name: "Capital social", esp: "EQ_CAPITAL" },
    { code: "3.01.01.02", name: "Ajuste de capital", esp: "EQ_CAPITAL_ADJ" },
    { code: "3.03.01.01", name: "Resultados no asignados", esp: "EQ_RETAINED" },
    { code: "4.01.01.01", name: "Ventas", esp: "RESULT", er: "SALES" },
    { code: "4.09.01.01", name: "RECPAM", esp: "RESULT", er: "FIN_HOLDING" },
    { code: "5.01.01.01", name: "Gastos de administración", esp: "RESULT", er: "ADMIN" },
];

describe.skipIf(!raw)("EECC E2b · ajuste por inflación en PostgreSQL", () => {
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
    async function movement(date: string, kind: "SALES_BOOK" | "PURCHASES_BOOK", debitCode: string, creditCode: string, amount: string) {
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind, date, description: "movimiento sintético",
            lines: [{ accountId: id[debitCode], debit: D(amount), credit: D(0), memo: "" }, { accountId: id[creditCode], debit: D(0), credit: D(amount), memo: "" }],
        }, { periodId: null, sourceKey: null }));
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "axi.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA AXI A" }, { id: ORG_B, name: "ORG SINTETICA AXI B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO AXI", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000029", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const a of PLAN) {
            const c = await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: true, eeccEspGroup: a.esp, eeccMonetary: a.monetary ?? null, eeccErGroup: a.er ?? null }, select: { id: true } });
            id[a.code] = c.id;
        }
        await db.facpceIndexImport.create({ data: { id: IMPORT, trigger: "SCHEDULED", status: "OK", added: MONTHS.length } });
        await db.facpceIndex.createMany({ data: MONTHS.map(([month, value]) => ({ month, value: D(value), importId: IMPORT })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 2001", startDate: "2001-01-01", endDate: "2001-03-31" }))).id;
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", [ol("1.01.01.01", "1000", "0"), ol("1.02.01.01", "1800", "0"), ol("3.01.01.01", "0", "1500"), ol("3.03.01.01", "0", "1300")]));
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", [ol("1.01.01.01", "1000", "0"), ol("1.02.01.01", "2000", "0"), ol("3.01.01.01", "0", "1500"), ol("3.01.01.02", "0", "500"), ol("3.03.01.01", "0", "1000")]));
        await movement("2001-01-15", "SALES_BOOK", "1.01.01.01", "4.01.01.01", "1100");
        await movement("2001-02-10", "PURCHASES_BOOK", "5.01.01.01", "1.01.01.01", "240");
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("calcula con los datos de la base: sugiere la cuenta del RECPAM y coincide con el caso a mano", async () => {
        const v = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        expect(v.saved).toBeNull();
        expect(v.recpamAccountId).toBe(id["4.09.01.01"]);
        expect(v.current.blocked).toBe(false);
        expect([v.current.recpam.residual, v.current.recpam.byMonetaryItems, v.fiscalYear.recpamTolerance]).toEqual(["390.00", "390.00", "1.00"]);
        expect(v.current.entryLines.map((l) => [v.accountLabels[l.accountId].split(" ")[0], l.debit, l.credit])).toEqual([
            ["1.02.01.01", "500.00", "0.00"], ["3.01.01.02", "0.00", "500.00"], ["3.03.01.01", "0.00", "250.00"], ["4.01.01.01", "0.00", "150.00"], ["5.01.01.01", "10.00", "0.00"], ["4.09.01.01", "390.00", "0.00"],
        ]);
    });

    it("registrar exige un cálculo guardado y al día; el asiento va al libro ajustado y se reemplaza con su número", async () => {
        await expect(db.$transaction((tx) => postAxi(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        await db.$transaction((tx) => computeAndSaveAxi(tx, scopeA, fyId, {}));
        const first = await db.$transaction((tx) => postAxi(tx, scopeA, fyId));
        const e = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: axiSourceKey(fyId) } }, select: { kind: true, ledger: true, fiscalYearId: true, date: true, number: true, lines: { select: { debit: true, credit: true } } } });
        expect([e.kind, e.ledger, e.fiscalYearId, e.date.toISOString().slice(0, 10), e.number]).toEqual(["AXI", "ADJUSTED", fyId, "2001-03-31", first.entryNumber]);
        const t = e.lines.reduce((s, l) => ({ d: s.d.add(l.debit), c: s.c.add(l.credit) }), { d: D(0), c: D(0) });
        expect([t.d.toFixed(2), t.c.toFixed(2)]).toEqual(["900.00", "900.00"]);
        expect((await db.$transaction((tx) => loadAxi(tx, scopeA, fyId))).saved).toMatchObject({ status: "POSTED", stale: false, entryNumber: first.entryNumber });

        // Un movimiento nuevo deja viejo el papel: no se registra hasta recalcular; el asiento conserva el número.
        await movement("2001-03-05", "PURCHASES_BOOK", "5.01.01.01", "1.01.01.01", "100");
        expect((await db.$transaction((tx) => loadAxi(tx, scopeA, fyId))).saved?.stale).toBe(true);
        await expect(db.$transaction((tx) => postAxi(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        const r = await db.$transaction((tx) => computeAndSaveAxi(tx, scopeA, fyId, {}));
        expect(r.postedOutdated).toBe(true);
        const second = await db.$transaction((tx) => postAxi(tx, scopeA, fyId));
        expect([second.entryNumber, second.replaced]).toEqual([first.entryNumber, true]);
        // El asiento de AXI no entra en su propio cálculo (está en el libro ajustado).
        expect((await db.$transaction((tx) => loadAxi(tx, scopeA, fyId))).saved?.stale).toBe(false);
    });

    it("tolerancia y justificación", async () => {
        await expect(db.$transaction((tx) => saveRecpamTolerance(tx, scopeA, fyId, "-1"))).rejects.toBeInstanceOf(ValidationError);
        expect(await db.$transaction((tx) => saveRecpamTolerance(tx, scopeA, fyId, "2,50"))).toEqual({ tolerance: "2.50" });
        await expect(db.$transaction((tx) => justifyAxi(tx, scopeA, fyId, "Diferencia por redondeo de centavos."))).rejects.toBeInstanceOf(ValidationError);
        await expect(db.$transaction((tx) => justifyAxi(tx, scopeA, fyId, "corta"))).rejects.toBeInstanceOf(ValidationError);
    });

    it("falta un índice: bloquea y no se registra", async () => {
        await db.facpceIndex.delete({ where: { month: "2001-02" } });
        try {
            const r = await db.$transaction((tx) => computeAndSaveAxi(tx, scopeA, fyId, {}));
            expect(r.blocked).toBe(true);
            const v = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
            expect(v.current.issues.map((i) => i.code)).toContain("INDEX_MISSING");
            await expect(db.$transaction((tx) => postAxi(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        } finally {
            await db.facpceIndex.create({ data: { month: "2001-02", value: D("120"), importId: IMPORT } });
        }
        await db.$transaction((tx) => computeAndSaveAxi(tx, scopeA, fyId, {}));
    });

    it("el papel de trabajo se exporta a Excel", async () => {
        const v = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        const wb = XLSX.read(axiWorkbook(v.current, { client: "CLIENTE SINTETICO AXI", fiscalYear: v.fiscalYear.name, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate }, v.accountLabels), { type: "buffer" });
        expect(wb.SheetNames).toEqual(["Resumen", "Coeficientes", "Detalle", "Asiento propuesto"]);
        const asiento = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets["Asiento propuesto"], { header: 1 });
        expect(asiento.length).toBe(v.current.entryLines.length + 1);
    });

    it("otra organización no ve ni modifica el ajuste; la base rechaza valores fuera del catálogo", async () => {
        await expect(db.$transaction((tx) => loadAxi(tx, scopeB, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => computeAndSaveAxi(tx, scopeB, fyId, {}))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.eeccAxiRun.updateMany({ where: { fiscalYearId: fyId }, data: { status: "OTRO" } })).rejects.toThrow();
        await expect(db.fiscalYear.update({ where: { id: fyId }, data: { recpamTolerance: D(-1) } })).rejects.toThrow();
    });

    it("quitar el asiento, y con el ejercicio cerrado ya no se modifica", async () => {
        await db.$transaction((tx) => postAxi(tx, scopeA, fyId));
        await db.$transaction((tx) => unpostAxi(tx, scopeA, fyId));
        expect(await db.journalEntry.count({ where: { sourceKey: axiSourceKey(fyId) } })).toBe(0);
        expect((await db.eeccAxiRun.findFirstOrThrow({ where: { fiscalYearId: fyId } })).status).toBe("PROPOSED");
        await db.fiscalYear.update({ where: { id: fyId }, data: { status: "CLOSED" } });
        await expect(db.$transaction((tx) => computeAndSaveAxi(tx, scopeA, fyId, {}))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => postAxi(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        expect((await db.$transaction((tx) => loadAxi(tx, scopeA, fyId))).editable).toBe(false);
    });

    it("borrar el cliente borra el ajuste", async () => {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG_A } });
        await db.client.delete({ where: { id: CLIENT_A } });
        expect(await db.eeccAxiRun.count({ where: { organizationId: ORG_A } })).toBe(0);
    });
});
