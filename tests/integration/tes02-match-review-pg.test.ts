import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { POST } from "@/app/api/clients/[id]/bank-statements/route";
import { applyPayment, previewMatches, reconcile } from "@/lib/bank-statements/collections";
import { ConflictError, ValidationError } from "@/lib/auth/errors";
import { cuit } from "../helpers/libro-iva-synth";

/**
 * TES-02 contra PostgreSQL LOCAL y descartable, con datos SINTÉTICOS: vista previa
 * de sólo lectura, confirmación de los pares elegidos, concurrencia y controles.
 */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_t2_a", ORG_B = "org_t2_b", CLIENT = "c_t2_a", CLIENT_B = "c_t2_b";
const ACCOUNTANT = "22e22e22-0000-4000-8000-0000000000d1";
const VIEWER = "22e22e22-0000-4000-8000-0000000000d2";
const OTHER_ORG = "22e22e22-0000-4000-8000-0000000000d3";
const scope = { organizationId: ORG_A, clientId: CLIENT, profileId: ACCOUNTANT };
const D = (v: string) => new Prisma.Decimal(v);

describe.skipIf(!raw)("TES-02 · revisión del cruce en PostgreSQL", () => {
    let db: PrismaClient;
    let account = "", statement = "", period = "", seq = 0;
    let cpCount = 0;

    async function counterparty(tag: string) {
        let docNumber = "";
        while (!docNumber) { try { docNumber = cuit("20" + String(70000010 + cpCount++).padStart(8, "0")); } catch { /* prefijo sin dígito verificador: el siguiente */ } }
        const cp = await db.clientCounterparty.create({ data: { organizationId: ORG_A, clientId: CLIENT, docType: 80, docNumber, name: "CLIENTE SINTETICO " + tag, category: "SALES" } });
        return { id: cp.id, docNumber };
    }
    async function invoice(doc: string, total: string, date = "2026-10-05", number = ++seq) {
        return db.invoice.create({ data: {
            organizationId: ORG_A, periodId: period, category: "SALES", voucherCode: 1, currencyCode: "PES", pointOfSale: 9, number, voucherDate: new Date(date),
            counterpartyDocType: 80, counterpartyDocNumber: doc, counterpartyName: "SINTETICO", netAmount: D(total), vatAmount: D("0"), totalAmount: D(total),
        } });
    }
    async function movement(cpId: string, amount: string, date = "2026-10-10") {
        const n = ++seq;
        return db.bankMovement.create({ data: {
            organizationId: ORG_A, clientId: CLIENT, financialAccountId: account, statementId: statement, date: new Date(date), seq: n,
            description: "TRANSFERENCIA SINTETICA " + n, amount: D(amount), balance: D("0"), fingerprint: String(n).padStart(64, "0"),
            status: "CONFIRMED", target: "COUNTERPARTY", accountCode: "1.1.3.01", counterpartyId: cpId, matchSource: "MANUAL",
        } });
    }
    // Cobro anterior por otro movimiento bancario íntegramente aplicado (deja de estar disponible).
    async function priorPayment(cpId: string, invoiceId: string, amount: string) {
        const m = await movement(cpId, amount, "2026-10-06");
        await db.invoicePayment.create({ data: { organizationId: ORG_A, clientId: CLIENT, invoiceId, movementId: m.id, date: new Date("2026-10-06"), amount: D(amount), source: "BANK", reference: "BANK:" + m.id, createdById: ACCOUNTANT } });
    }
    const preview = (query = "") => previewMatches(db, scope, { sales: true, query });
    const rowOf = async (movementId: string) => (await preview()).rows.find(r => r.movementId === movementId)!;
    const pairOf = (r: Awaited<ReturnType<typeof rowOf>>) => ({ movementId: r.movementId, invoiceId: r.proposal!.id, amount: r.proposal!.apply, due: r.proposal!.due });
    const confirm = (pairs: unknown[], s = scope) => applyPayment(db, s, { mode: "confirmMatches", sales: true, pairs });
    async function call(as: string, clientId: string, body: Record<string, unknown>) {
        H.sub = as;
        const res = await POST(new Request(`http://localhost/api/clients/${clientId}/bank-statements`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: clientId }) });
        return { status: res.status, body: await res.json() as Record<string, unknown> };
    }
    async function cleanup() {
        for (const org of [ORG_A, ORG_B]) {
            await db.invoicePayment.deleteMany({ where: { organizationId: org } });
            await db.bankMovement.deleteMany({ where: { organizationId: org } });
            await db.bankStatement.deleteMany({ where: { organizationId: org } });
            await db.financialAccount.deleteMany({ where: { organizationId: org } });
            await db.invoice.deleteMany({ where: { organizationId: org } });
            await db.clientCounterparty.deleteMany({ where: { organizationId: org } });
            await db.period.deleteMany({ where: { organizationId: org } });
            await db.auditLog.deleteMany({ where: { organizationId: org } });
            await db.client.deleteMany({ where: { organizationId: org } });
        }
    }

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        await cleanup();
        await db.organization.createMany({ data: [{ id: ORG_A, name: "Estudio sintético T2 A" }, { id: ORG_B, name: "Estudio sintético T2 B" }], skipDuplicates: true });
        for (const [id, org, role] of [[ACCOUNTANT, ORG_A, "ACCOUNTANT"], [VIEWER, ORG_A, "VIEWER"], [OTHER_ORG, ORG_B, "OWNER"]] as const) {
            await db.profile.upsert({ where: { id }, create: { id, email: `${id}@example.invalid` }, update: {} });
            await db.membership.upsert({ where: { profileId_organizationId: { profileId: id, organizationId: org } }, create: { profileId: id, organizationId: org, role }, update: { role } });
        }
        await db.client.createMany({ data: [
            { id: CLIENT, organizationId: ORG_A, name: "CLIENTE T2 A", cuit: cuit("3070000011"), condition: "Responsable Inscripto" },
            { id: CLIENT_B, organizationId: ORG_B, name: "CLIENTE T2 B", cuit: cuit("3070000012"), condition: "Responsable Inscripto" },
        ], skipDuplicates: true });
        period = (await db.period.create({ data: { clientId: CLIENT, organizationId: ORG_A, month: 10, year: 2026 } })).id;
        account = (await db.financialAccount.create({ data: { organizationId: ORG_A, clientId: CLIENT, kind: "BANK", format: "BNA", label: "Banco sintético", accountRef: "0000000000000000000001", chartAccountCode: "1.1.2.01" } })).id;
        statement = (await db.bankStatement.create({ data: {
            organizationId: ORG_A, clientId: CLIENT, financialAccountId: account, format: "BNA", sha256: "a".repeat(64),
            dateFrom: new Date("2026-10-01"), dateTo: new Date("2026-11-30"), opening: D("0"), closing: D("0"), inflows: D("0"), outflows: D("0"), movementCount: 0, newMovementCount: 0,
        } })).id;
    }, 60_000);
    afterAll(async () => { if (db) { await cleanup(); await db.$disconnect(); } });
    const audits = () => db.auditLog.count({ where: { organizationId: ORG_A, action: "bank.invoice_payment" } });

    it("aceptación: depósito de $120.000 con dos facturas iguales queda ambiguo; el único de $90.000 se aplica solo", async () => {
        const a = await counterparty("AMBIGUO"), b = await counterparty("UNICO");
        await invoice(a.docNumber, "120000.00"); await invoice(a.docNumber, "120000.00");
        await invoice(b.docNumber, "90000.00");
        const m120 = await movement(a.id, "120000.00"), m90 = await movement(b.id, "90000.00");
        const p = await preview();
        expect(p.rows.find(r => r.movementId === m120.id)).toMatchObject({ state: "AMBIGUOUS", reason: "SEVERAL_INVOICES", proposal: null, candidates: 2 });
        expect(p.rows.find(r => r.movementId === m90.id)).toMatchObject({ state: "UNIQUE", proposal: { apply: "90000.00", after: "0.00" } });
        // El ambiguo cuenta una vez por el movimiento: $120.000, no $240.000.
        expect(p.summary.AMBIGUOUS).toEqual({ count: 1, amount: "120000.00" });
        // Entrar a la vista previa no escribe nada.
        expect(await db.invoicePayment.count({ where: { organizationId: ORG_A } })).toBe(0);
        const r90 = p.rows.find(r => r.movementId === m90.id)!;
        expect(await confirm([pairOf(r90)])).toEqual({ count: 1, already: 0, total: "90000.00" });
        expect(await rowOf(m120.id)).toMatchObject({ state: "AMBIGUOUS", available: "120000.00" });
        expect(await db.invoicePayment.count({ where: { movementId: m120.id } })).toBe(0);
    });

    it("factura parcialmente cobrada: el depósito por el saldo exacto se aplica y deja saldo cero", async () => {
        const c = await counterparty("PARCIAL");
        const inv = await invoice(c.docNumber, "100000.00");
        await priorPayment(c.id, inv.id, "40000.00");
        const m = await movement(c.id, "60000.00");
        const r = await rowOf(m.id);
        expect(r).toMatchObject({ state: "UNIQUE", proposal: { due: "60000.00", apply: "60000.00", after: "0.00" } });
        await confirm([pairOf(r)]);
        const paid = await db.invoicePayment.aggregate({ where: { invoiceId: inv.id }, _sum: { amount: true } });
        expect(paid._sum.amount!.toFixed(2)).toBe("100000.00");
    });

    it("dos sesiones confirman lo mismo: una sola aplicación efectiva y una sola auditoría de éxito", async () => {
        const c = await counterparty("CONCURRENTE");
        await invoice(c.docNumber, "50000.00");
        const m = await movement(c.id, "50000.00");
        const pair = pairOf(await rowOf(m.id));
        const before = await audits();
        const results = await Promise.allSettled([confirm([pair]), confirm([pair])]);
        expect(await db.invoicePayment.count({ where: { movementId: m.id } })).toBe(1);
        expect(await audits()).toBe(before + 1);
        const ok = results.filter(r => r.status === "fulfilled").map(r => (r as PromiseFulfilledResult<{ count: number }>).value);
        expect(ok.reduce((s, v) => s + v.count, 0)).toBe(1);
        for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ConflictError);
        // Reintento posterior del mismo lote: devuelve el resultado previo sin repetir efectos.
        expect(await confirm([pair])).toEqual({ count: 0, already: 1, total: "0.00" });
        expect(await db.invoicePayment.count({ where: { movementId: m.id } })).toBe(1);
    });

    it("lote vencido: si cambia una factura elegida se rechaza todo el lote, sin registros parciales ni auditoría", async () => {
        const c1 = await counterparty("VENCIDO1"), c2 = await counterparty("VENCIDO2");
        const i1 = await invoice(c1.docNumber, "30000.00"); await invoice(c2.docNumber, "31000.00");
        const m1 = await movement(c1.id, "30000.00"), m2 = await movement(c2.id, "31000.00");
        const pairs = [pairOf(await rowOf(m1.id)), pairOf(await rowOf(m2.id))];
        await priorPayment(c1.id, i1.id, "1000.00");
        const before = await audits();
        await expect(confirm(pairs)).rejects.toBeInstanceOf(ConflictError);
        expect(await db.invoicePayment.count({ where: { movementId: { in: [m1.id, m2.id] } } })).toBe(0);
        expect(await audits()).toBe(before);
        // Importe alterado por el navegador, pares repetidos, lista vacía o libro omitido: rechazo.
        await expect(confirm([{ ...pairs[1], amount: "1.00" }])).rejects.toBeInstanceOf(ConflictError);
        await expect(confirm([pairs[1], pairs[1]])).rejects.toBeInstanceOf(ValidationError);
        await expect(confirm([])).rejects.toBeInstanceOf(ValidationError);
        await expect(applyPayment(db, scope, { mode: "confirmMatches", pairs: [pairs[1]] })).rejects.toBeInstanceOf(ValidationError);
        expect(await db.invoicePayment.count({ where: { movementId: { in: [m1.id, m2.id] } } })).toBe(0);
    });

    it("período cerrado: no aplica ningún cruce del lote", async () => {
        await db.period.create({ data: { clientId: CLIENT, organizationId: ORG_A, month: 11, year: 2026, status: "CLOSED", closedAt: new Date() } });
        const c = await counterparty("CERRADO");
        await invoice(c.docNumber, "45000.00", "2026-10-20");
        const m = await movement(c.id, "45000.00", "2026-11-03");
        await expect(confirm([pairOf(await rowOf(m.id))])).rejects.toThrow(/cerrado/);
        expect(await db.invoicePayment.count({ where: { movementId: m.id } })).toBe(0);
    });

    it("otra organización, rol de lectura y cruce sin selección: ninguna escritura ni datos ajenos", async () => {
        const c = await counterparty("ACCESO");
        await invoice(c.docNumber, "12000.00");
        const m = await movement(c.id, "12000.00");
        const pair = pairOf(await rowOf(m.id));
        // Servicio con el alcance de otra organización y cliente: el par no existe en su libro.
        await expect(confirm([pair], { organizationId: ORG_B, clientId: CLIENT_B, profileId: OTHER_ORG })).rejects.toBeInstanceOf(ConflictError);
        expect((await previewMatches(db, { organizationId: ORG_B, clientId: CLIENT_B }, { sales: true })).rows).toEqual([]);
        // Por la ruta: lectura no puede previsualizar ni confirmar; otra organización no ve el cliente.
        expect((await call(VIEWER, CLIENT, { mode: "previewMatches", sales: true })).status).toBe(403);
        expect((await call(VIEWER, CLIENT, { mode: "confirmMatches", sales: true, pairs: [pair] })).status).toBe(403);
        expect([403, 404]).toContain((await call(OTHER_ORG, CLIENT, { mode: "confirmMatches", sales: true, pairs: [pair] })).status);
        // El cruce masivo antiguo sin selección queda cerrado para la solicitud pública; libro omitido, también.
        expect((await call(ACCOUNTANT, CLIENT, { mode: "matchInvoices", sales: true })).status).toBe(422);
        expect((await call(ACCOUNTANT, CLIENT, { mode: "previewMatches" })).status).toBe(422);
        expect(await db.invoicePayment.count({ where: { movementId: m.id } })).toBe(0);
        // Con permiso: vista previa filtrada y confirmación por la ruta.
        const view = await call(ACCOUNTANT, CLIENT, { mode: "previewMatches", sales: true, query: "ACCESO" });
        expect(view.status).toBe(200);
        expect(view.body).toMatchObject({ scope: "filter" });
        expect((await call(ACCOUNTANT, CLIENT, { mode: "confirmMatches", sales: true, pairs: [pair] })).body).toMatchObject({ count: 1 });
    });

    it("el filtro no convierte una ambigüedad en certeza", async () => {
        const c = await counterparty("FILTRO");
        await invoice(c.docNumber, "77000.00", "2026-10-05", 9001); await invoice(c.docNumber, "77000.00", "2026-10-05", 9002);
        const m = await movement(c.id, "77000.00");
        const filtered = await preview("9-9001");
        expect(filtered.rows.find(r => r.movementId === m.id)).toMatchObject({ state: "AMBIGUOUS" });
        expect(filtered.scope).toBe("filter");
        expect(filtered.hiddenByFilter).toBeGreaterThan(0);
    });

    it("la conciliación interna acotada por movimiento sigue aplicando sola", async () => {
        const c = await counterparty("INTERNO");
        await invoice(c.docNumber, "8000.00");
        const m = await movement(c.id, "8000.00");
        expect(await reconcile(db, scope, { movementId: "otro" })).toBe(0);
        expect(await reconcile(db, scope, { movementId: m.id })).toBe(1);
        expect(await db.invoicePayment.findFirst({ where: { movementId: m.id }, select: { source: true } })).toEqual({ source: "AUTO" });
    });
});
