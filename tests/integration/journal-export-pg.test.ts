import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { loadJournalForExport, resolveExportRange, totalsOf } from "@/lib/accounting/journal-export";
import { createFiscalYear, saveOpening } from "@/lib/accounting/fiscal-years";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

/** Exportación del Libro diario contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_jexp_a", CLIENT = "cli_jexp_a", PROFILE = "00000000-0000-4000-8000-0000000000b8";
const scope = { organizationId: ORG, clientId: CLIENT, profileId: PROFILE };
const D = (v: string) => new Prisma.Decimal(v);
const Z = D("0");

describe.skipIf(!raw)("Exportación del Libro diario en PostgreSQL", () => {
    let db: PrismaClient;
    let fyId = "";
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
        await db.profile.create({ data: { id: PROFILE, email: "exportar.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA EXPORTAR" } });
        await db.client.create({ data: { id: CLIENT, name: "CLIENTE SINTETICO EXPORTAR", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG } });
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG, clientId: CLIENT, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        fyId = (await db.$transaction((tx) => createFiscalYear(tx, scope, { name: "Ejercicio sintético", startDate: "2026-01-01", endDate: "2026-12-31" }))).id;
        const lines = [
            { accountCode: "1.01.01.01", debit: D("1000"), credit: Z, cuit: null, name: null },
            { accountCode: "2.01.01.01", debit: Z, credit: D("300"), cuit: "30711111111", name: "PROVEEDOR UNO" },
            { accountCode: "2.01.01.01", debit: Z, credit: D("200"), cuit: "20111111112", name: "PROVEEDOR DOS" },
            { accountCode: "3.01.01.01", debit: Z, credit: D("500"), cuit: null, name: null },
        ];
        await db.$transaction((tx) => saveOpening(tx, scope, fyId, "HISTORIC", lines));
        await db.$transaction((tx) => saveOpening(tx, scope, fyId, "ADJUSTED", lines.map((l) => ({ ...l, debit: l.debit.times(2), credit: l.credit.times(2) }))));
    }, 60_000);
    afterAll(async () => { if (!db) return; await cleanup(); await db.$disconnect(); });

    it("rango por ejercicio o fechas; un ejercicio ajeno no existe", async () => {
        expect(await resolveExportRange(db, scope, { fy: fyId })).toMatchObject({ from: "2026-01-01", to: "2026-12-31" });
        await expect(resolveExportRange(db, scope, { desde: "2026-12-31", hasta: "2026-01-01" })).rejects.toBeInstanceOf(ValidationError);
        await expect(resolveExportRange(db, { organizationId: "otra", clientId: CLIENT }, { fy: fyId })).rejects.toBeInstanceOf(NotFoundError);
    });

    it("histórico por defecto, con detalle por ficha; el ajustado sólo si se pide", async () => {
        const hist = await loadJournalForExport(db, scope, { from: "2026-01-01", to: "2026-12-31", includeAdjusted: false, summarized: false });
        expect(hist).toHaveLength(1);
        expect(hist[0].lines.filter((l) => l.counterparty).length).toBe(2);
        const both = await loadJournalForExport(db, scope, { from: "2026-01-01", to: "2026-12-31", includeAdjusted: true, summarized: false });
        expect(both.map((e) => e.adjusted)).toEqual([false, true]);
    });

    it("resumido: Proveedores en una sola línea y mismos totales", async () => {
        const full = await loadJournalForExport(db, scope, { from: "2026-01-01", to: "2026-12-31", includeAdjusted: false, summarized: false });
        const sum = await loadJournalForExport(db, scope, { from: "2026-01-01", to: "2026-12-31", includeAdjusted: false, summarized: true });
        const prov = sum[0].lines.filter((l) => l.code === "2.01.01.01");
        expect(prov.map((l) => [l.counterparty, l.credit.toFixed(2)])).toEqual([[null, "500.00"]]);
        expect(totalsOf(sum)).toEqual(totalsOf(full));
    });
});
