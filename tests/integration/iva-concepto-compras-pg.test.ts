import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: "concepto.sintetico@example.invalid", authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { PATCH as DECIDE } from "@/app/api/periods/[id]/iibb-import/route";
import { reconcileInvoicePerceptions } from "@/lib/invoice-perceptions";
import { autoClassifyPeriodPurchases, autoCompletePerceptionRegimes } from "@/lib/vat-export/auto-classification";

/** Concepto del crédito fiscal automático contra un PostgreSQL 17 LOCAL Y DESCARTABLE, con datos SINTÉTICOS. */
const raw = process.env.PR17_LOCAL_PG_URL ?? "";
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_concepto", CLIENT = "cli_concepto", OTHER = "cli_concepto_otro";
const PREV = "per_concepto_prev", CUR = "per_concepto_cur", OTHER_PER = "per_concepto_otro";
const PROFILE = "00000000-0000-4000-8000-0000000000c9";
const D = (v: string) => new Prisma.Decimal(v);
// CUIT sintéticos con dígito verificador válido.
const SUP_HIST = "20700000053", SUP_ACC = "20700000061", SUP_RULE = "20700000088", SUP_NONE = "20700000096";

function purchase(id: string, periodId: string, clientId: string, number: number, doc: string, over: Partial<Prisma.InvoiceCreateManyInput> = {}): Prisma.InvoiceCreateManyInput {
    const date = new Date(Date.UTC(2026, 9, number));
    return {
        id, periodId, organizationId: ORG, clientId, category: "PURCHASES", pointOfSale: 3, number, date,
        netAmount: D("100"), vatAmount: D("21"), totalAmount: D("121"), voucherCode: 1, voucherDate: date,
        counterpartyDocType: 80, counterpartyDocNumber: doc, counterpartyName: `PROVEEDOR SINTETICO ${number}`,
        taxedNetAmount: D("100"), totalVatAmount: D("21"), netWithoutVatBreakdownAmount: D("0"), directComputableVatCreditAmount: D("21"), voucherTotalAmount: D("121"),
        ...over,
    };
}

describe.skipIf(!raw)("Concepto del crédito fiscal automático en PostgreSQL", () => {
    let db: PrismaClient;
    async function cleanup() {
        await db.taxRecord.deleteMany({ where: { organizationId: ORG } });
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.membership.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: PROFILE } });
    }
    beforeAll(async () => {
        db = new PrismaClient({ datasourceUrl: raw });
        H.db.current = db;
        await cleanup();
        await db.profile.create({ data: { id: PROFILE, email: "concepto.sintetico@example.invalid" } });
        await db.organization.create({ data: { id: ORG, name: "ORG SINTETICA CONCEPTO" } });
        await db.client.createMany({ data: [
            { id: CLIENT, name: "CLIENTE SINTETICO CONCEPTO", cuit: "20700000118", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG },
            { id: OTHER, name: "OTRO CLIENTE SINTETICO", cuit: "20700000126", condition: "RESPONSABLE_INSCRIPTO", organizationId: ORG },
        ] });
        await db.period.createMany({ data: [
            { id: PREV, month: 9, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: CUR, month: 10, year: 2026, clientId: CLIENT, organizationId: ORG },
            { id: OTHER_PER, month: 10, year: 2026, clientId: OTHER, organizationId: ORG },
        ] });
        await db.chartAccount.createMany({ data: [
            { organizationId: ORG, clientId: CLIENT, code: "1.02.04.01", name: "Rodados", imputable: true, eeccEspGroup: "FIXED_ASSETS" },
            { organizationId: ORG, clientId: CLIENT, code: "5.01.02.01", name: "Alquileres", imputable: true, eeccExpenseNature: "RENT" },
        ] });
        await db.supplierPurchaseAccount.create({ data: { organizationId: ORG, clientId: CLIENT, supplierCuit: SUP_RULE, account: "5.01.02.01 Alquileres" } });
        await db.invoice.createMany({ data: [
            purchase("cc_prev", PREV, CLIENT, 1, SUP_HIST, { purchaseCreditConcept: "SERVICES" }),
            // Otro cliente: su historial no se usa.
            purchase("cc_other", OTHER_PER, OTHER, 2, SUP_NONE, { purchaseCreditConcept: "GOODS" }),
            purchase("cc_hist", CUR, CLIENT, 3, SUP_HIST),
            purchase("cc_acc", CUR, CLIENT, 4, SUP_ACC, { purchaseAccount: "1.02.04.01 Rodados" }),
            purchase("cc_rule", CUR, CLIENT, 5, SUP_RULE),
            purchase("cc_none", CUR, CLIENT, 6, SUP_NONE),
            purchase("cc_manual", CUR, CLIENT, 7, "20700000134", { purchaseCreditConcept: "GOODS" }),
        ] });
    }, 60_000);
    // Sin limpieza: la auditoría que escriben las rutas no se puede borrar; la base es descartable.
    afterAll(async () => { await db?.$disconnect(); });

    it("completa por proveedor, por cuenta del comprobante y por cuenta de la ficha; no toca lo manual ni usa otro cliente", async () => {
        const n = await db.$transaction((tx) => autoClassifyPeriodPurchases(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }));
        expect(n).toBe(3);
        const rows = await db.invoice.findMany({ where: { periodId: CUR }, orderBy: { number: "asc" }, select: { id: true, purchaseCreditConcept: true, updatedById: true } });
        expect(rows.map((r) => [r.id, r.purchaseCreditConcept])).toEqual([
            ["cc_hist", "SERVICES"], ["cc_acc", "CAPITAL_GOODS"], ["cc_rule", "LEASES"], ["cc_none", null], ["cc_manual", "GOODS"],
        ]);
        expect(rows.find((r) => r.id === "cc_hist")?.updatedById).toBe(PROFILE);
        expect(await db.$transaction((tx) => autoClassifyPeriodPurchases(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }))).toBe(0);
    });

    it("sin historial ni cuenta usa las actividades de ARCA de la ficha del proveedor", async () => {
        await db.clientCounterparty.create({ data: { organizationId: ORG, clientId: CLIENT, docType: 80, docNumber: SUP_NONE, name: "PROVEEDOR SINTETICO 6", arcaStatus: "OK", arcaActivities: [{ code: "791100", description: "AGENCIAS DE VIAJES" }] } });
        expect(await db.$transaction((tx) => autoClassifyPeriodPurchases(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }))).toBe(1);
        expect((await db.invoice.findUniqueOrThrow({ where: { id: "cc_none" } })).purchaseCreditConcept).toBe("SERVICES");
    });

    it("régimen de la percepción del comprobante: sólo con un único antecedente del agente y sin duplicar la informada por ARCA", async () => {
        const per = (id: string, periodId: string, agentCuit: string, number: string, over: Partial<Prisma.TaxRecordCreateManyInput> = {}): Prisma.TaxRecordCreateManyInput => ({
            id, periodId, organizationId: ORG, date: new Date(Date.UTC(2026, periodId === PREV ? 8 : 9, 5)), type: "PERCEPCION IVA", amount: D("10"), nature: "PERCEPTION", agentCuit, voucherTypeCode: 1, voucherNumber: number, ...over,
        });
        await db.taxRecord.createMany({ data: [
            per("cp_prev_a", PREV, SUP_HIST, "00003-00000001", { regimeCode: 493 }),
            per("cp_prev_b1", PREV, SUP_ACC, "00003-00000001", { regimeCode: 493 }), per("cp_prev_b2", PREV, SUP_ACC, "00003-00000002", { regimeCode: 595 }),
            per("cp_dup", CUR, SUP_HIST, "00003-00000009", { regimeCode: 493 }),
            per("cp_ok", CUR, SUP_HIST, "00003-00000003", { fromInvoice: true, invoiceId: "cc_hist" }),
            per("cp_two", CUR, SUP_ACC, "00003-00000004", { fromInvoice: true, invoiceId: "cc_acc" }),
            per("cp_conflict", CUR, SUP_HIST, "00003-00000009", { fromInvoice: true, invoiceId: "cc_rule" }),
        ] });
        expect(await db.$transaction((tx) => autoCompletePerceptionRegimes(tx, { organizationId: ORG, periodId: CUR, profileId: PROFILE }))).toBe(1);
        const rows = await db.taxRecord.findMany({ where: { id: { in: ["cp_ok", "cp_two", "cp_conflict"] } }, orderBy: { id: "asc" }, select: { id: true, regimeCode: true } });
        expect(rows).toEqual([{ id: "cp_conflict", regimeCode: null }, { id: "cp_ok", regimeCode: 493 }, { id: "cp_two", regimeCode: null }]);
    });

    it("la percepción del comprobante se computa sin aprobación, también al completar el régimen; dos informadas juntas por ARCA no se duplican", async () => {
        const AGENT = "20700000142";
        const scope = { organizationId: ORG, periodId: OTHER_PER, clientId: OTHER, profileId: PROFILE };
        await db.invoice.createMany({ data: [["pp_a", 11, "10864.83"], ["pp_b", 12, "2129.99"], ["pp_c", 13, "10925.63"]].map(([id, n, p]) => purchase(id as string, OTHER_PER, OTHER, n as number, AGENT, { vatPerceptionAmount: D(p as string) })) });
        const run = () => db.$transaction((tx) => reconcileInvoicePerceptions(tx, scope));
        const state = async () => (await db.taxRecord.findMany({ where: { periodId: OTHER_PER, type: "PERCEPCION IVA" }, orderBy: { amount: "asc" }, select: { amount: true, review: true, fromInvoice: true } })).map((r) => [r.amount.toFixed(2), r.review, r.fromInvoice]);
        await run();
        expect(await state()).toEqual([["2129.99", "REPORTED", true], ["10864.83", "REPORTED", true], ["10925.63", "REPORTED", true]]);
        // Lo que había quedado pendiente se computa al conciliar.
        await db.taxRecord.updateMany({ where: { periodId: OTHER_PER }, data: { review: "PENDING" } });
        await db.taxRecord.create({ data: { periodId: OTHER_PER, organizationId: ORG, date: new Date(Date.UTC(2026, 9, 24)), type: "PERCEPCION IVA", nature: "PERCEPTION", amount: D("21790.46"), agentCuit: AGENT, voucherTypeCode: 5, voucherNumber: "0001090131200001", regimeCode: 493, importSource: "ARCA_IVA" } });
        await run();
        const expected = [["2129.99", "REPORTED", true], ["21790.46", "REPORTED", false]];
        expect(await state()).toEqual(expected);
        expect(await db.$transaction((tx) => autoCompletePerceptionRegimes(tx, { organizationId: ORG, periodId: OTHER_PER, profileId: PROFILE }))).toBe(1);
        expect(await state()).toEqual(expected);
        expect(await run()).toEqual({ changes: 0, pending: false });
    });

    it("IIBB con varias jurisdicciones: queda para revisar y se computa en la jurisdicción elegida", async () => {
        const scope = { organizationId: ORG, periodId: CUR, clientId: CLIENT, profileId: PROFILE };
        await db.membership.create({ data: { organizationId: ORG, profileId: PROFILE, role: "ACCOUNTANT" } });
        await db.clientJurisdiction.createMany({ data: [{ organizationId: ORG, clientId: CLIENT, jurisdictionCode: "920", isHeadquarters: true }, { organizationId: ORG, clientId: CLIENT, jurisdictionCode: "901", isHeadquarters: false }] });
        await db.invoice.createMany({ data: [purchase("pj", CUR, CLIENT, 21, "20700000150", { iibbPerceptionAmount: D("50") })] });
        const run = () => db.$transaction((tx) => reconcileInvoicePerceptions(tx, scope));
        const row = () => db.taxRecord.findFirstOrThrow({ where: { invoiceId: "pj" } });
        await run();
        const before = await row();
        expect([before.review, before.jurisdictionCode]).toEqual(["PENDING", "920"]);
        H.sub = PROFILE;
        const decide = async (jurisdictionCode: string) => DECIDE(new Request("http://localhost/x", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ review: "APPROVED", record: before.id, version: (await row()).updatedAt.toISOString(), evidence: "Comprobante revisado", jurisdictionCode }) }), { params: Promise.resolve({ id: CUR }) });
        expect((await decide("902")).status).toBe(422);
        expect((await decide("901")).status).toBe(200);
        await run();
        const after = await row();
        expect([after.review, after.jurisdictionCode, after.amount.toFixed(2)]).toEqual(["APPROVED", "901", "50.00"]);
    });
});
