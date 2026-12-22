import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import * as XLSX from "xlsx";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { saveJournalEntry } from "@/lib/accounting/journal-service";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { clearInventory, computeAndSaveInventory, importInventory, inventorySourceKey, loadInventory, postInventory, unpostInventory } from "@/lib/eecc/inventory-service";
import { loadAxi } from "@/lib/eecc/axi-service";
import { inventoryWorkbook } from "@/lib/eecc/inventory-export";

/**
 * EECC · etapa E3b (bienes de cambio) contra un PostgreSQL 17 LOCAL Y DESCARTABLE,
 * con datos SINTÉTICOS e índices ficticios de 1994/1995 (no se cruzan con la
 * serie real ni con las otras pruebas del EECC).
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_inv_a", ORG_B = "org_inv_b", CLIENT_A = "cli_inv_a", CLIENT_B = "cli_inv_b";
const PROFILE = "00000000-0000-4000-8000-0000000000e4";
const IMPORT = "imp_inv_sintetico";
const MONTHS: [string, string][] = [["1994-12", "100"], ["1995-01", "110"], ["1995-02", "120"], ["1995-03", "125"]];
const scopeA = { organizationId: ORG_A, clientId: CLIENT_A, profileId: PROFILE };
const scopeB = { organizationId: ORG_B, clientId: CLIENT_B, profileId: PROFILE };
const D = (v: string | number) => new Prisma.Decimal(v);
const ol = (accountCode: string, debit: string, credit: string) => ({ accountCode, debit: D(debit), credit: D(credit), cuit: null, name: null });
type Attr = { code: string; name: string; esp: string; monetary?: boolean; er?: string };
const PLAN: Attr[] = [
    { code: "1.01.01.01", name: "Caja", esp: "CASH_BANKS", monetary: true },
    { code: "1.01.05.01", name: "Mercaderías", esp: "INVENTORIES", monetary: false },
    { code: "3.01.01.01", name: "Capital social", esp: "EQ_CAPITAL" },
    { code: "3.01.01.02", name: "Ajuste de capital", esp: "EQ_CAPITAL_ADJ" },
    { code: "3.03.01.01", name: "Resultados no asignados", esp: "EQ_RETAINED" },
    { code: "4.09.01.01", name: "RECPAM", esp: "RESULT", er: "FIN_HOLDING" },
    { code: "5.01.01.01", name: "Costo de mercaderías vendidas", esp: "RESULT", er: "COST" },
];
// Recuento sintético: 40 × 10 + 25 × 4 = 500 (la planilla pasa por Excel, con la fila de totales).
function sheet(rows: unknown[][]) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Inventario");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(buf, { type: "buffer" }).Sheets.Inventario, { header: 1, raw: true, defval: "" });
}
const COUNT = () => sheet([
    ["Código", "Artículo", "Cantidad", "Costo unitario", "Fecha última compra", "Total"],
    ["S-1", "Artículo sintético uno", 40, 10, "20/03/1995", 400],
    ["S-2", "Artículo sintético dos", 25, 4, "02/02/1995", 100],
    ["", "Total", "", "", "", 500],
]);
const SHA = "a".repeat(64);

describe.skipIf(!raw)("EECC E3b · bienes de cambio en PostgreSQL", () => {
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
        await db.profile.create({ data: { id: PROFILE, email: "inv.sintetico@example.invalid" } });
        await db.organization.createMany({ data: [{ id: ORG_A, name: "ORG SINTETICA INV A" }, { id: ORG_B, name: "ORG SINTETICA INV B" }] });
        await db.client.createMany({ data: [
            { id: CLIENT_A, name: "CLIENTE SINTETICO INV", cuit: "20700000053", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_A },
            { id: CLIENT_B, name: "CLIENTE SINTETICO OTRA ORG", cuit: "20700000061", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG_B },
        ] });
        for (const a of PLAN) {
            const c = await db.chartAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT_A, code: a.code, name: a.name, imputable: true, eeccEspGroup: a.esp, eeccMonetary: a.monetary ?? null, eeccErGroup: a.er ?? null }, select: { id: true } });
            id[a.code] = c.id;
        }
        id.other = (await db.chartAccount.create({ data: { organizationId: ORG_B, clientId: CLIENT_B, code: "5.01.01.01", name: "Costo B", imputable: true, eeccEspGroup: "RESULT", eeccErGroup: "COST" }, select: { id: true } })).id;
        await db.facpceIndexImport.create({ data: { id: IMPORT, trigger: "SCHEDULED", status: "OK", added: MONTHS.length } });
        await db.facpceIndex.createMany({ data: MONTHS.map(([month, value]) => ({ month, value: D(value), importId: IMPORT })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scopeA, { name: "Ejercicio sintético 1995", startDate: "1995-01-01", endDate: "1995-03-31" }))).id;
        const opening = [ol("1.01.01.01", "600", "0"), ol("1.01.05.01", "400", "0"), ol("3.01.01.01", "0", "1000")];
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "HISTORIC", opening));
        await db.$transaction((tx) => saveOpening(tx, scopeA, fyId, "ADJUSTED", opening));
        // Compra de febrero: 300.
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "PURCHASES_BOOK", date: "1995-02-10", description: "compra sintética",
            lines: [{ accountId: id["1.01.05.01"], debit: D(300), credit: D(0), memo: "" }, { accountId: id["1.01.01.01"], debit: D(0), credit: D(300), memo: "" }],
        }, { periodId: null, sourceKey: null }));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("sin recuento: la vista lo pide y calcular exige la planilla", async () => {
        const v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        expect([v.source, v.saved, v.items]).toEqual([null, null, []]);
        expect(v.cmvAccountId).toBe(id["5.01.01.01"]);
        expect(v.inventoryAccounts.map((a) => a.label)).toEqual(["1.01.05.01 Mercaderías"]);
        expect(v.current.issues.map((i) => i.code)).toContain("NO_ITEMS");
        await expect(db.$transaction((tx) => computeAndSaveInventory(tx, scopeA, fyId, {}))).rejects.toBeInstanceOf(ConflictError);
    });

    it("una planilla con errores no graba nada; una válida reemplaza el recuento", async () => {
        const bad = await db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: [["Descripción", "Cantidad", "Costo"], ["X", "-1", "1"]], name: "malo.xlsx", sha256: SHA, defaultAccountId: id["1.01.05.01"] }));
        expect(bad.ok).toBe(false);
        expect(await db.eeccInventoryRun.count({ where: { fiscalYearId: fyId } })).toBe(0);
        await expect(db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: COUNT(), name: "x.xlsx", sha256: SHA, defaultAccountId: id.other }))).rejects.toBeInstanceOf(ValidationError);
        const ok = await db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: COUNT(), name: "inventario-sintetico.xlsx", sha256: SHA, defaultAccountId: id["1.01.05.01"] }));
        expect([ok.ok, ok.items, ok.issues]).toEqual([true, 2, []]);
        const again = await db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: COUNT(), name: "inventario-sintetico.xlsx", sha256: SHA, defaultAccountId: id["1.01.05.01"] }));
        expect(again.items).toBe(2);
        expect(await db.eeccInventoryItem.count({ where: { fiscalYearId: fyId } })).toBe(2);
        const v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        expect(v.items.map((i) => [i.position, i.code, i.quantity, i.unitCost, i.lastPurchaseDate, i.value])).toEqual([[2, "S-1", "40", "10", "1995-03-20", "400.00"], [3, "S-2", "25", "4", "1995-02-02", "100.00"]]);
        expect(v.source?.name).toBe("inventario-sintetico.xlsx");
    });

    it("calcula con el mayor de la base, registra el asiento en el histórico y no se cuenta a sí mismo", async () => {
        await expect(db.$transaction((tx) => postInventory(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        await expect(db.$transaction((tx) => computeAndSaveInventory(tx, scopeA, fyId, { cmvAccountId: id.other }))).rejects.toBeInstanceOf(ValidationError);
        await db.$transaction((tx) => computeAndSaveInventory(tx, scopeA, fyId, {}));
        let v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        expect(v.saved).toMatchObject({ status: "PROPOSED", stale: false });
        expect(v.current.rows.map((r) => [r.finalValue, r.ledger, r.adjustment])).toEqual([["500.00", "700.00", "-200.00"]]);
        expect(v.current.entryLines.map((l) => [v.accountLabels[l.accountId].split(" ")[0], l.debit, l.credit])).toEqual([["5.01.01.01", "200.00", "0.00"], ["1.01.05.01", "0.00", "200.00"]]);
        const first = await db.$transaction((tx) => postInventory(tx, scopeA, fyId));
        const e = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: inventorySourceKey(fyId) } }, select: { kind: true, ledger: true, fiscalYearId: true, date: true, number: true } });
        expect([e.kind, e.ledger, e.fiscalYearId, e.date.toISOString().slice(0, 10), e.number]).toEqual(["INVENTORY", "HISTORIC", fyId, "1995-03-31", first.entryNumber]);
        v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        expect(v.saved).toMatchObject({ status: "POSTED", stale: false, entryNumber: first.entryNumber });
        // Volver a registrar reemplaza el asiento con el mismo número.
        const second = await db.$transaction((tx) => postInventory(tx, scopeA, fyId));
        expect([second.entryNumber, second.replaced]).toEqual([first.entryNumber, true]);
        await expect(db.$transaction((tx) => clearInventory(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
    });

    it("el AXI deja la existencia final a valor corriente y lleva la reexpresión al costo (RT 54 ¶187)", async () => {
        const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
        const merc = a.current.rows.find((r) => r.code === "1.01.05.01")!;
        expect([merc.treatment, merc.nominal, merc.restated, merc.adjustment]).toEqual(["CURRENT_VALUE", "500.00", "500.00", "0.00"]);
        // CMV en moneda de cierre: 400 × 1,25 + 300 × 125/120 − 500 = 312,50.
        const cmv = a.current.rows.find((r) => r.code === "5.01.01.01")!;
        expect([cmv.nominal, cmv.restated, cmv.adjustment]).toEqual(["200.00", "312.50", "112.50"]);
        expect(a.current.issues.map((i) => i.code)).not.toContain("CONSUMPTION");
    });

    it("si el asiento del libro se aparta del papel, el AXI reexpresa como siempre y avisa", async () => {
        const entry = await db.journalEntry.findUniqueOrThrow({ where: { clientId_sourceKey: { clientId: CLIENT_A, sourceKey: inventorySourceKey(fyId) } }, select: { lines: { select: { id: true, accountId: true } } } });
        const line = entry.lines.find((l) => l.accountId === id["1.01.05.01"])!;
        const other = entry.lines.find((l) => l.accountId === id["5.01.01.01"])!;
        await db.journalLine.update({ where: { id: line.id }, data: { credit: D(150) } });
        await db.journalLine.update({ where: { id: other.id }, data: { debit: D(150) } });
        try {
            const a = await db.$transaction((tx) => loadAxi(tx, scopeA, fyId));
            expect(a.current.rows.find((r) => r.code === "1.01.05.01")!.treatment).toBe("RESTATED");
            expect(a.current.issues.map((i) => i.code)).toContain("CONSUMPTION");
        } finally {
            await db.journalLine.update({ where: { id: line.id }, data: { credit: D(200) } });
            await db.journalLine.update({ where: { id: other.id }, data: { debit: D(200) } });
        }
    });

    it("un cambio en el mayor deja el cálculo viejo y bloquea el registro hasta recalcular", async () => {
        await db.$transaction((tx) => saveJournalEntry(tx, scopeA, {
            kind: "PURCHASES_BOOK", date: "1995-03-15", description: "otra compra sintética",
            lines: [{ accountId: id["1.01.05.01"], debit: D(50), credit: D(0), memo: "" }, { accountId: id["1.01.01.01"], debit: D(0), credit: D(50), memo: "" }],
        }, { periodId: null, sourceKey: null }));
        expect((await db.$transaction((tx) => loadInventory(tx, scopeA, fyId))).saved?.stale).toBe(true);
        await expect(db.$transaction((tx) => postInventory(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
        const r = await db.$transaction((tx) => computeAndSaveInventory(tx, scopeA, fyId, {}));
        expect(r.postedOutdated).toBe(true);
        await db.$transaction((tx) => postInventory(tx, scopeA, fyId));
        const v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        expect(v.current.entryLines.find((l) => l.accountId === id["5.01.01.01"])?.debit).toBe("250.00");
    });

    it("el papel de trabajo se exporta a Excel", async () => {
        const v = await db.$transaction((tx) => loadInventory(tx, scopeA, fyId));
        const wb = XLSX.read(inventoryWorkbook(v.current, v.items, { client: "CLIENTE SINTETICO INV", fiscalYear: v.fiscalYear.name, startDate: v.fiscalYear.startDate, endDate: v.fiscalYear.endDate, source: v.source?.name ?? null }, v.accountLabels), { type: "buffer" });
        expect(wb.SheetNames).toEqual(["Resumen", "Recuento", "Asiento propuesto"]);
        const items = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Recuento, { header: 1 });
        expect(items[1]).toEqual([2, "1.01.05.01 Mercaderías", "S-1", "Artículo sintético uno", "", 40, 10, "1995-03-20", 400]);
    });

    it("con el ejercicio cerrado nada se modifica; otra organización no ve el inventario; la base rechaza valores inválidos", async () => {
        await db.fiscalYear.update({ where: { id: fyId }, data: { status: "CLOSED" } });
        try {
            await expect(db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: COUNT(), name: "x.xlsx", sha256: SHA, defaultAccountId: id["1.01.05.01"] }))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => computeAndSaveInventory(tx, scopeA, fyId, {}))).rejects.toBeInstanceOf(ConflictError);
            await expect(db.$transaction((tx) => unpostInventory(tx, scopeA, fyId))).rejects.toBeInstanceOf(ConflictError);
            expect((await db.$transaction((tx) => loadInventory(tx, scopeA, fyId))).editable).toBe(false);
        } finally {
            await db.fiscalYear.update({ where: { id: fyId }, data: { status: "OPEN" } });
        }
        await expect(db.$transaction((tx) => loadInventory(tx, scopeB, fyId))).rejects.toBeInstanceOf(NotFoundError);
        await expect(db.$transaction((tx) => importInventory(tx, scopeB, fyId, { rows: COUNT(), name: "x.xlsx", sha256: SHA, defaultAccountId: null }))).rejects.toBeInstanceOf(NotFoundError);
        const it0 = await db.eeccInventoryItem.findFirstOrThrow({ where: { fiscalYearId: fyId } });
        await expect(db.eeccInventoryItem.update({ where: { id: it0.id }, data: { quantity: D(-1) } })).rejects.toThrow();
        await expect(db.eeccInventoryRun.updateMany({ where: { fiscalYearId: fyId }, data: { status: "OTRO" } })).rejects.toThrow();
        await expect(db.eeccInventoryRun.updateMany({ where: { fiscalYearId: fyId }, data: { paper: Prisma.DbNull } })).rejects.toThrow();
    });

    it("quitar el asiento y borrar el recuento; borrar el cliente borra el inventario", async () => {
        await db.$transaction((tx) => unpostInventory(tx, scopeA, fyId));
        expect(await db.journalEntry.count({ where: { sourceKey: inventorySourceKey(fyId) } })).toBe(0);
        expect((await db.eeccInventoryRun.findFirstOrThrow({ where: { fiscalYearId: fyId } })).status).toBe("PROPOSED");
        await db.$transaction((tx) => clearInventory(tx, scopeA, fyId));
        expect([await db.eeccInventoryItem.count({ where: { fiscalYearId: fyId } }), await db.eeccInventoryRun.count({ where: { fiscalYearId: fyId } })]).toEqual([0, 0]);
        await db.$transaction((tx) => importInventory(tx, scopeA, fyId, { rows: COUNT(), name: "inventario-sintetico.xlsx", sha256: SHA, defaultAccountId: id["1.01.05.01"] }));
        await db.journalEntry.deleteMany({ where: { organizationId: ORG_A } });
        await db.client.delete({ where: { id: CLIENT_A } });
        expect(await db.eeccInventoryItem.count({ where: { organizationId: ORG_A } })).toBe(0);
        expect(await db.eeccInventoryRun.count({ where: { organizationId: ORG_A } })).toBe(0);
    });
});
