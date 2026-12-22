import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { acknowledgeArcaChanges, arcaSyncSummary, createCounterpartiesFromInvoices, ensureImportCounterparties, refreshArcaActivities, type ActivityLookup, type ActivityLookupResult } from "@/lib/counterparty-sync";
import { buildBookEntry } from "@/lib/accounting/journal-books-service";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { cuitCheckDigit } from "@/lib/cuit";

/**
 * Fichas automáticas contra un PostgreSQL 17 LOCAL Y DESCARTABLE
 * (scripts/pg-local-regression.sh), con datos SINTÉTICOS y una consulta a ARCA
 * simulada: alta al importar, actividades de a tandas, aviso de cambio y la
 * regla de cuentas por actividad aplicada en el libro de compras.
 */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}

const ORG = "org_cpsync_a", CLIENT = "cli_cpsync_a", PERIOD = "per_cpsync_oct";
const PROFILE = "00000000-0000-4000-8000-0000000000b3";
const scope = { organizationId: ORG, clientId: CLIENT };
const D = (v: string) => new Prisma.Decimal(v);
const cuit = (first10: string) => `${first10}${cuitCheckDigit(first10)}`;
const NEW_SUP = cuit("3071111111"), OLD_SUP = cuit("3072222222"), LATE_SUP = cuit("3073333333"), BACKFILL = cuit("3074444444");

function fake(map: Record<string, ActivityLookupResult>): ActivityLookup & { calls: string[] } {
    const calls: string[] = [];
    const f = (async (c: string) => { calls.push(c); return map[c] ?? { kind: "NOT_FOUND" }; }) as ActivityLookup & { calls: string[] };
    f.calls = calls;
    return f;
}

function purchase(id: string, number: number, doc: string, net: string): Prisma.InvoiceCreateManyInput {
    const vat = D(net).times("0.21").toFixed(2), total = D(net).plus(D(vat)).toFixed(2), date = new Date(Date.UTC(2026, 9, number));
    return {
        id, periodId: PERIOD, organizationId: ORG, clientId: CLIENT, category: "PURCHASES", pointOfSale: 3, number, date,
        netAmount: D(net), vatAmount: D(vat), totalAmount: D(total), voucherCode: 1, voucherDate: date,
        counterpartyDocType: 80, counterpartyDocNumber: doc, counterpartyName: `PROVEEDOR SINTETICO ${number}`,
        taxedNetAmount: D(net), totalVatAmount: D(vat), netWithoutVatBreakdownAmount: D("0"), directComputableVatCreditAmount: D(vat), voucherTotalAmount: D(total),
    };
}

describe.skipIf(!raw)("Fichas automáticas en PostgreSQL", () => {
    let db: PrismaClient;

    async function cleanup() {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG } });
        await db.invoiceVatLine.deleteMany({ where: { organizationId: ORG } });
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }

    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "fichas.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA FICHAS" } });
        await db.client.create({ data: { id: CLIENT, name: "CLIENTE SINTETICO FICHAS", cuit: "20700000010", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG } });
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG, clientId: CLIENT, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        await db.period.create({ data: { id: PERIOD, month: 10, year: 2026, clientId: CLIENT, organizationId: ORG } });
        // Ficha existente, consultada hace 60 días, con otra actividad.
        await db.clientCounterparty.create({ data: { id: "cp_sync_old", organizationId: ORG, clientId: CLIENT, docType: 80, docNumber: OLD_SUP, name: "PROVEEDOR EXISTENTE", category: "PURCHASES", origin: "MANUAL", arcaStatus: "OK", arcaCheckedAt: new Date(Date.now() - 60 * 86_400_000), arcaActivities: [{ code: "351100", description: "GENERACION DE ENERGIA" }] } });
    }, 60_000);

    afterAll(async () => {
        if (!db) return;
        await cleanup();
        await db.$disconnect();
    });

    const rows = (docs: string[]) => docs.map((d, i) => ({ counterpartyDocType: 80, counterpartyDocNumber: d, counterpartyName: `PROVEEDOR SINTETICO ${i + 1}`, counterpartyVatConditionCode: 1 }));

    it("al importar crea la ficha del CUIT nuevo (pendiente de ARCA) y no toca la existente; repetir no duplica", async () => {
        const r = await db.$transaction((tx) => ensureImportCounterparties(tx, scope, "PURCHASES", [...rows([NEW_SUP, OLD_SUP]), { counterpartyDocType: 99, counterpartyDocNumber: "0", counterpartyName: "CONSUMIDOR FINAL", counterpartyVatConditionCode: 5 }], PROFILE, "import"));
        expect(r.created).toBe(1);
        expect(r.touchedIds).toHaveLength(2);
        expect(await db.clientCounterparty.findFirstOrThrow({ where: { clientId: CLIENT, docNumber: NEW_SUP }, select: { origin: true, arcaStatus: true, category: true, name: true } })).toEqual({ origin: "IMPORT", arcaStatus: "PENDING", category: "PURCHASES", name: "PROVEEDOR SINTETICO 1" });
        expect(await db.clientCounterparty.findUniqueOrThrow({ where: { id: "cp_sync_old" }, select: { name: true, arcaStatus: true } })).toEqual({ name: "PROVEEDOR EXISTENTE", arcaStatus: "OK" });
        const again = await db.$transaction((tx) => ensureImportCounterparties(tx, scope, "PURCHASES", rows([NEW_SUP]), PROFILE, "import"));
        expect(again.created).toBe(0);
        expect(await db.auditLog.count({ where: { organizationId: ORG, action: "counterparty.import_create" } })).toBe(1);
    });

    it("ARCA completa la nueva; la vencida que cambió de actividad deja aviso y auditoría; nada más se consulta", async () => {
        const touched = (await db.clientCounterparty.findMany({ where: { clientId: CLIENT }, select: { id: true } })).map((t) => t.id);
        const lookup = fake({
            [NEW_SUP]: { kind: "FOUND", activities: [{ code: "681098", description: "SERVICIOS INMOBILIARIOS" }] },
            [OLD_SUP]: { kind: "FOUND", activities: [{ code: "620100", description: "SERVICIOS DE CONSULTORES EN INFORMATICA" }] },
        });
        const r = await refreshArcaActivities(db, scope, PROFILE, lookup, { max: 8, budgetMs: 10_000, onlyIds: touched });
        expect(r).toMatchObject({ checked: 2, found: 2, changed: 1, stopped: null, pending: 0 });
        expect(lookup.calls[0]).toBe(NEW_SUP); // pendientes primero
        const summary = await arcaSyncSummary(db, scope);
        expect(summary.changes).toHaveLength(1);
        expect(summary.changes[0]).toMatchObject({ id: "cp_sync_old", previous: [{ code: "351100" }], current: [{ code: "620100" }] });
        expect(await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG, action: "counterparty.arca_change" }, select: { targetId: true, metadata: true } })).toEqual({ targetId: "cp_sync_old", metadata: { previous: "351100", current: "620100" } });
        // Ya al día: una nueva tanda no consulta nada.
        const idle = fake({});
        expect((await refreshArcaActivities(db, scope, PROFILE, idle, { max: 8, budgetMs: 10_000 })).checked).toBe(0);
        expect(idle.calls).toHaveLength(0);
        expect(await acknowledgeArcaChanges(db, scope, PROFILE)).toBe(1);
        expect((await arcaSyncSummary(db, scope)).changes).toHaveLength(0);
    });

    it("con el cupo agotado la ficha queda pendiente y se avisa el motivo", async () => {
        await db.$transaction((tx) => ensureImportCounterparties(tx, scope, "PURCHASES", rows([LATE_SUP]), PROFILE, "import"));
        const r = await refreshArcaActivities(db, scope, PROFILE, fake({ [LATE_SUP]: { kind: "STOP", reason: "RATE_LIMITED" } }), { max: 8, budgetMs: 10_000 });
        expect(r).toMatchObject({ checked: 0, stopped: "RATE_LIMITED", pending: 1 });
        expect((await db.clientCounterparty.findFirstOrThrow({ where: { clientId: CLIENT, docNumber: LATE_SUP }, select: { arcaStatus: true } })).arcaStatus).toBe("PENDING");
    });

    it("un pendiente que falla rota al final de la cola; ARCA sin actividades no borra las que había; un segundo cambio conserva el «antes»", async () => {
        const A = cuit("3075555555"), B = cuit("3077777777");
        await db.$transaction((tx) => ensureImportCounterparties(tx, scope, "PURCHASES", rows([A, B]), PROFILE, "import"));
        // LATE_SUP (pendiente, sin intento) y A fallan: corta por dos errores seguidos.
        const first = await refreshArcaActivities(db, scope, PROFILE, fake({ [LATE_SUP]: { kind: "ERROR" }, [A]: { kind: "ERROR" } }), { max: 8, budgetMs: 10_000 });
        expect(first).toMatchObject({ errors: 2, stopped: "UNAVAILABLE" });
        // El resumen dice CUÁLES fallaron (B todavía no se intentó: no figura).
        const failed = await arcaSyncSummary(db, scope);
        expect(failed.problemCount).toBe(2);
        expect(failed.problems.map((p) => p.docNumber).sort()).toEqual([LATE_SUP, A].sort());
        expect(failed.problems.every((p) => p.reason === "ERROR" && p.checkedAt !== null)).toBe(true);
        // La tanda siguiente empieza por B (nunca intentada), no por las que fallaron.
        const second = fake({ [B]: { kind: "FOUND", activities: [{ code: "471110", description: "VENTA AL POR MENOR" }] } });
        await refreshArcaActivities(db, scope, PROFILE, second, { max: 1, budgetMs: 10_000 });
        expect(second.calls).toEqual([B]);
        // Ficha con actividades y consulta vencida: ARCA no informa actividades → se conservan, sin aviso.
        await db.clientCounterparty.updateMany({ where: { clientId: CLIENT, docNumber: B }, data: { arcaCheckedAt: new Date(Date.now() - 40 * 86_400_000) } });
        const touchedB = (await db.clientCounterparty.findMany({ where: { clientId: CLIENT, docNumber: B }, select: { id: true } })).map((x) => x.id);
        await refreshArcaActivities(db, scope, PROFILE, fake({ [B]: { kind: "FOUND", activities: [] } }), { max: 8, budgetMs: 10_000, onlyIds: touchedB });
        const b = await db.clientCounterparty.findFirstOrThrow({ where: { clientId: CLIENT, docNumber: B }, select: { arcaActivities: true, arcaChange: true } });
        expect(b).toEqual({ arcaActivities: [{ code: "471110", description: "VENTA AL POR MENOR" }], arcaChange: null });
        // Dos cambios sin marcar como visto: el aviso conserva la actividad original.
        for (const code of ["620100", "631100"]) {
            await db.clientCounterparty.updateMany({ where: { clientId: CLIENT, docNumber: B }, data: { arcaCheckedAt: new Date(Date.now() - 40 * 86_400_000) } });
            await refreshArcaActivities(db, scope, PROFILE, fake({ [B]: { kind: "FOUND", activities: [{ code, description: "X" }] } }), { max: 8, budgetMs: 10_000, onlyIds: touchedB });
        }
        const notice = (await arcaSyncSummary(db, scope)).changes.find((c) => c.docNumber === B);
        expect(notice).toMatchObject({ previous: [{ code: "471110" }], current: [{ code: "631100" }] });
    });

    it("varias actividades guardadas sin el orden de ARCA: cuentan como pendientes, se vuelven a consultar una vez y no avisan cambio", async () => {
        const M = cuit("3078888888");
        const a = { code: "462131", description: "CEREALES" }, b = { code: "651220", description: "SEGUROS" };
        await db.clientCounterparty.create({ data: { organizationId: ORG, clientId: CLIENT, docType: 80, docNumber: M, name: "PROVEEDOR SIN ORDEN", category: "PURCHASES", origin: "IMPORT", arcaStatus: "OK", arcaCheckedAt: new Date(), arcaActivities: [a, b] } });
        const before = (await arcaSyncSummary(db, scope)).pending;
        const answers = fake({ [M]: { kind: "FOUND", activities: [{ ...b, order: 1 }, { ...a, order: 2 }] } });
        const r = await refreshArcaActivities(db, scope, PROFILE, answers, { max: 50, budgetMs: 10_000 });
        expect(answers.calls.filter((c) => c === M)).toHaveLength(1);
        expect(r.changed).toBe(0);
        const rec = await db.clientCounterparty.findFirstOrThrow({ where: { clientId: CLIENT, docNumber: M }, select: { arcaActivities: true, arcaChange: true } });
        expect(rec).toEqual({ arcaActivities: [{ ...b, order: 1 }, { ...a, order: 2 }], arcaChange: null });
        expect((await arcaSyncSummary(db, scope)).pending).toBeLessThan(before);
    });

    it("completa condición IVA y domicilio vacíos sin pisar lo cargado; sin datos en ARCA no se repite en cada tanda", async () => {
        const data = { name: "NOMBRE ARCA SA", vatConditionCode: 1, address: "CALLE ARCA 1", locality: "RIO GALLEGOS", province: "920" };
        const old = new Date(Date.now() - 2 * 3_600_000);
        const [E, L, N] = ["3061111111", "3062222222", "3063333333"].map(cuit);
        const base = { organizationId: ORG, clientId: CLIENT, docType: 80, category: "SALES", origin: "IMPORT", arcaCheckedAt: old };
        await db.clientCounterparty.createMany({ data: [
            { ...base, docNumber: E, name: `CUIT ${E}`, arcaStatus: "OK" },
            { ...base, docNumber: L, name: "CARGADO A MANO", arcaStatus: "PENDING", vatConditionCode: 6, locality: "CALETA OLIVIA" },
            { ...base, docNumber: N, name: "SIN DATOS EN ARCA", arcaStatus: "OK" },
        ] });
        const found = (d?: typeof data) => ({ kind: "FOUND" as const, activities: [], ...(d ? { data: d } : {}) });
        const answers = fake({ [E]: found(data), [L]: found(data), [N]: found() });
        await refreshArcaActivities(db, scope, PROFILE, answers, { max: 50, budgetMs: 10_000 });
        await refreshArcaActivities(db, scope, PROFILE, answers, { max: 50, budgetMs: 10_000 });
        expect(answers.calls.filter((c) => [E, L, N].includes(c)).sort()).toEqual([E, L, N].sort());
        const get = (docNumber: string) => db.clientCounterparty.findFirstOrThrow({ where: { clientId: CLIENT, docNumber }, select: { name: true, vatConditionCode: true, address: true, locality: true, province: true } });
        expect(await get(E)).toEqual(data);
        expect(await get(L)).toEqual({ name: "CARGADO A MANO", vatConditionCode: 6, address: null, locality: "CALETA OLIVIA", province: null });
    });

    it("el libro de compras aplica la regla por actividad de la ficha y avisa las pendientes", async () => {
        await db.invoice.createMany({ data: [purchase("inv_cps_1", 1, NEW_SUP, "1000.00"), purchase("inv_cps_2", 2, LATE_SUP, "500.00")] });
        await db.invoiceVatLine.createMany({ data: [
            { organizationId: ORG, invoiceId: "inv_cps_1", vatRateCode: 5, netAmount: D("1000.00"), vatAmount: D("210.00"), creditAllocation: "DIRECT_COMPUTABLE", computableVatAmount: D("210.00") },
            { organizationId: ORG, invoiceId: "inv_cps_2", vatRateCode: 5, netAmount: D("500.00"), vatAmount: D("105.00"), creditAllocation: "DIRECT_COMPUTABLE", computableVatAmount: D("105.00") },
        ] });
        // El proveedor de la segunda factura sigue pendiente de ARCA (estado fijado acá: no depende de las tandas anteriores).
        await db.clientCounterparty.updateMany({ where: { clientId: CLIENT, docNumber: LATE_SUP }, data: { arcaStatus: "PENDING" } });
        const r = await db.$transaction((tx) => buildBookEntry(tx, { ...scope, profileId: PROFILE }, PERIOD, "PURCHASES_BOOK", { save: false }));
        const alquileres = await db.chartAccount.findFirstOrThrow({ where: { clientId: CLIENT, name: "Alquileres", imputable: true }, select: { id: true } });
        expect(r.entry!.lines.find((l) => l.accountId === alquileres.id)?.debit.toFixed(2)).toBe("1000.00"); // 68… → Alquileres (tabla por actividad)
        expect(r.warnings.some((w) => w.startsWith("1 proveedores con actividades pendientes de ARCA"))).toBe(true);
    });

    it("«Crear fichas desde los comprobantes» da de alta las que falten de lo ya cargado", async () => {
        await db.invoice.createMany({ data: [purchase("inv_cps_3", 3, BACKFILL, "100.00")] });
        const r = await createCounterpartiesFromInvoices(db, scope, PROFILE);
        expect(r.created).toBe(1);
        expect(await db.clientCounterparty.count({ where: { clientId: CLIENT, docNumber: BACKFILL, origin: "IMPORT", arcaStatus: "PENDING" } })).toBe(1);
        expect((await createCounterpartiesFromInvoices(db, scope, PROFILE)).created).toBe(0);
    });
});
