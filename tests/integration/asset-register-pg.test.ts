import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, delete: () => undefined }) }));
import { GET } from "@/app/api/clients/[id]/fixed-assets/invoices/route";
import { POST } from "@/app/api/clients/[id]/fixed-assets/route";
import { DELETE, PATCH } from "@/app/api/clients/[id]/fixed-assets/[assetId]/route";
import { DELETE as DELETE_INVOICE } from "@/app/api/invoices/[id]/route";
import { loadAssetRegister } from "@/lib/eecc/fixed-assets-service";
import { loadIncomeTaxYear } from "@/lib/income-tax/store";
import { EMPTY_YEAR } from "@/lib/income-tax/types";

/** Bienes de uso con sus facturas en PostgreSQL local, con datos sintéticos. */
const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
const ORG = "org_bdu", CLIENT = "clibdu0001", OTHER = "clibdu0002", OWNER = "eeeeeeee-0000-4000-8000-0000000000f1", VIEWER = "eeeeeeee-0000-4000-8000-0000000000f2";
const scope = { organizationId: ORG, clientId: CLIENT };
const day = (d: string) => new Date(`${d}T00:00:00Z`);

describe.skipIf(!local)("Bienes de uso con facturas en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    const register = () => db.$transaction((tx) => loadAssetRegister(tx, scope)), year = () => loadIncomeTaxYear(db, scope, 2026, "2026-12-26");
    const call = async (fn: (r: Request, c: never) => Promise<Response>, method: string, body?: unknown, params: object = {}, sub = OWNER, query = "") => {
        H.sub = sub;
        const res = await fn(new Request(`http://localhost/x${query}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id: CLIENT, ...params }) } as never);
        return { status: res.status, body: res.status === 204 ? null : await res.json() };
    };
    const clean = async () => {
        for (const m of [db.fixedAsset, db.chartAccount, db.invoice, db.period, db.auditLog, db.client] as { deleteMany(a: object): Promise<unknown> }[]) await m.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: { in: [OWNER, VIEWER] } } });
    };
    let n = 0;
    const invoice = async (periodId: string, clientId: string, category: "SALES" | "PURCHASES", code: number, date: string, net: number, over: Partial<Prisma.InvoiceUncheckedCreateInput> = {}) => {
        const vat = net * 0.21, computable = category === "PURCHASES" ? vat : 0;
        return (await db.invoice.create({ data: {
            organizationId: ORG, clientId, periodId, category, source: "MANUAL", pointOfSale: 1, number: ++n, voucherCode: code, voucherDate: day(date), voucherVariant: "NONE",
            counterpartyDocType: 80, counterpartyDocNumber: "30999999995", counterpartyName: "Contraparte Sintética SA", currencyCode: "PES", exchangeRate: 1, netAmount: net, vatAmount: vat, totalAmount: net + vat,
            taxedNetAmount: net, totalVatAmount: vat, directComputableVatCreditAmount: computable, reportedComputableVatCreditAmount: computable, netWithoutVatBreakdownAmount: 0, nonTaxedAmount: 0, exemptAmount: 0,
            vatPerceptionAmount: 0, nationalPerceptionAmount: 0, iibbPerceptionAmount: 0, municipalPerceptionAmount: 0, internalTaxesAmount: 0, otherTaxesAmount: 0, grossIncomeTaxBaseAmount: category === "SALES" ? net : null, voucherTotalAmount: net + vat,
            vatLines: { create: { organization: undefined, vatRateCode: 5, netAmount: net, vatAmount: vat, creditAllocation: category === "SALES" ? "NOT_APPLICABLE" : "DIRECT_COMPUTABLE", computableVatAmount: category === "SALES" ? null : computable } as never },
            ...over,
        } })).id;
    };
    const id: Record<string, string> = {};
    const asset = (over: object = {}) => ({ annex: "I", category: "Máquinas y herramientas", description: "Horno", acquisitionDate: "2026-02-05", cost: "3300.00", usefulLifeYears: "10", assetAccountId: id.oven, accumulatedAccountId: id.accumulated, expenseAccountId: id.expense, invoices: [{ invoiceId: id.oven1, kind: "PURCHASE", amount: "3000.00" }, { invoiceId: id.freight, kind: "PURCHASE", amount: "300.00" }], ...over });

    beforeAll(async () => {
        H.db.current = db;
        await clean();
        await db.organization.create({ data: { id: ORG, name: "Sintética" } });
        for (const [p, role] of [[OWNER, "OWNER"], [VIEWER, "VIEWER"]] as const) {
            await db.profile.create({ data: { id: p, email: `${p}@example.invalid` } });
            await db.membership.create({ data: { profileId: p, organizationId: ORG, role, clientScope: "ALL" } });
        }
        for (const c of [CLIENT, OTHER]) await db.client.create({ data: { id: c, organizationId: ORG, name: "Sintético", cuit: c === CLIENT ? "20123456786" : "30999999995", condition: "Responsable Inscripto" } });
        const p = (await db.period.create({ data: { ...scope, year: 2026, month: 2 } })).id, q = (await db.period.create({ data: { organizationId: ORG, clientId: OTHER, year: 2026, month: 2 } })).id;
        id.oven1 = await invoice(p, CLIENT, "PURCHASES", 1, "2026-02-05", 5000, { purchaseCreditConcept: "CAPITAL_GOODS", counterpartyName: "Hornos Sintéticos SA" });
        id.freight = await invoice(p, CLIENT, "PURCHASES", 1, "2026-02-06", 400, { counterpartyName: "Fletes Sintéticos" });
        id.credit = await invoice(p, CLIENT, "PURCHASES", 3, "2026-02-07", 50, { purchaseCreditConcept: "CAPITAL_GOODS" });
        id.sale = await invoice(p, CLIENT, "SALES", 1, "2026-11-10", 4000, { activityCode: "561011", saleOperationType: "CAPITAL_GOODS" });
        id.foreign = await invoice(q, OTHER, "PURCHASES", 1, "2026-02-05", 900, { purchaseCreditConcept: "CAPITAL_GOODS" });
        for (const [k, code, name] of [["oven", "1.06.05.01", "Máquinas"], ["accumulated", "1.06.05.91", "Amortización acumulada máquinas"], ["expense", "5.03.01.10", "Amortizaciones de bienes de uso"]]) id[k] = (await db.chartAccount.create({ data: { ...scope, code, name, imputable: true } })).id;
        await db.clientIncomeTaxYear.create({ data: { ...scope, year: 2026, updatedById: OWNER, data: { ...EMPTY_YEAR, activities: { "561011": 3 } } as object } });
    }, 60_000);
    afterAll(async () => { await clean(); await db.$disconnect(); });

    it("ofrece las compras marcadas como bienes de uso y busca las demás; sin notas de crédito ni otros clientes", async () => {
        const { pending } = await register();
        expect(pending.purchases.map((i) => [i.id, i.available])).toEqual([[id.oven1, "5000.00"]]);
        expect(pending.sales.map((i) => i.id)).toEqual([id.sale]);
        expect((await call(GET, "GET", undefined, {}, VIEWER, "?q=fletes")).body.invoices).toMatchObject([{ id: id.freight, value: "400.00", available: "400.00" }]);
    });

    it("da de alta con la factura y el flete, sin pasarse de lo que vale cada una; sólo lectura no puede", async () => {
        expect((await year()).summary).toMatchObject({ capitalGoods: "4950.00", categories: [{ category: 3, expense: "400.00" }] });
        expect((await call(POST, "POST", asset(), {}, VIEWER)).status).toBe(403);
        expect((await call(POST, "POST", asset({ invoices: [{ invoiceId: id.freight, kind: "PURCHASE", amount: "400.01" }] }))).status).toBe(422);
        for (const bad of [id.foreign, id.credit, id.sale]) expect((await call(POST, "POST", asset({ invoices: [{ invoiceId: bad, kind: "PURCHASE", amount: "1.00" }] }))).status).toBe(422);
        const created = await call(POST, "POST", asset());
        expect(created.status).toBe(201);
        id.asset = created.body.id;
        const { assets, pending } = await register();
        expect(assets).toMatchObject([{ cost: "3300.00", carCap: null, invoices: [{ amount: "3000.00" }, { amount: "300.00" }], schedule: [{ close: "2026-12-31", depreciation: "330.00", residual: "2970.00" }] }]);
        expect(pending.purchases.map((i) => i.available)).toEqual(["2000.00"]);
        expect((await call(POST, "POST", asset({ invoices: [{ invoiceId: id.oven1, kind: "PURCHASE", amount: "2000.01" }] }))).status).toBe(422);
    });

    it("dos altas al mismo tiempo no toman dos veces la misma factura", async () => {
        const body = () => asset({ description: "Simultáneo", cost: "1500.00", invoices: [{ invoiceId: id.oven1, kind: "PURCHASE", amount: "1500.00" }] });
        const both = await Promise.all([call(POST, "POST", body()), call(POST, "POST", body())]);
        expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
        expect((await call(DELETE, "DELETE", undefined, { assetId: both.find((r) => r.status === 201)!.body.id })).status).toBe(200);
        expect((await register()).pending.purchases.map((i) => i.available)).toEqual(["2000.00"]);
    });

    it("en Ganancias el flete pasa al costo del bien y deja de ser gasto; avisa lo que falta dar de alta", async () => {
        const y = await year();
        expect(y.summary).toMatchObject({ capitalGoods: "5250.00", categories: [{ category: 3, expense: "100.00" }] });
        expect(y.books.missing.join()).toContain("compras de bienes de uso sin dar de alta");
    });

    it("la factura asociada no se elimina", async () => {
        const { updatedAt } = await db.invoice.findUniqueOrThrow({ where: { id: id.oven1 } });
        const r = await call(DELETE_INVOICE, "DELETE", undefined, { id: id.oven1 }, OWNER, `?expectedUpdatedAt=${encodeURIComponent(updatedAt.toISOString())}`);
        expect([r.status, JSON.stringify(r.body)]).toEqual([409, expect.stringContaining("bien de uso")]);
    });

    it("la venta con su factura entra sola a Ganancias y no se cuenta dos veces", async () => {
        const net = (y: Awaited<ReturnType<typeof year>>) => Number(y.summary.categories[0].net);
        const sold = asset({ disposalDate: "2026-11-10", disposalPrice: "4000.00", invoices: [...asset().invoices, { invoiceId: id.sale, kind: "SALE", amount: "4000.00" }] });
        expect((await call(PATCH, "PATCH", sold, { assetId: id.asset })).status).toBe(200);
        const r = await register(), after = await year();
        expect(r.assets[0]).toMatchObject({ disposalPrice: "4000.00", saleResult: "700.00" });
        expect(r.pending.sales).toEqual([]);
        // Costo 3.300 sin índices: ganancia 700. La factura ya sumó 4.000, y el año de la baja no se amortiza.
        expect(after.sales.lines).toMatchObject([{ category: 3, amount: "-3300.00" }]);
        expect(after.disposed).toMatchObject([{ id: id.asset, auto: true, invoiced: "4000.00" }]);
        expect(after.data.sales).toEqual([]);
        expect(net(after)).toBe(4000 - 100 - 3300);
        expect((await call(PATCH, "PATCH", { ...sold, disposalPrice: "3999.99" }, { assetId: id.asset })).status).toBe(422);
    });
});
