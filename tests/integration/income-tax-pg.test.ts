import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";

const H = vi.hoisted(() => ({ jar: new Map<string, string>(), sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (H.jar.has(n) ? { value: H.jar.get(n) } : undefined), delete: ({ name }: { name: string }) => H.jar.delete(name) }) }));
import { PUT } from "@/app/api/clients/[id]/income-tax/route";
import { loadIncomeTaxYear } from "@/lib/income-tax/store";
import { EMPTY_YEAR, type YearData } from "@/lib/income-tax/types";
import type { Withholding } from "@/lib/income-tax/withholdings";

/** Resumen anual de Ganancias en PostgreSQL local, con datos sintéticos. */
const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
const ORG = "org_gan", CLIENT = "cligan0001", COMPANY = "cligan0002", OWNER = "eeeeeeee-0000-4000-8000-0000000000a1", VIEWER = "eeeeeeee-0000-4000-8000-0000000000a2";
const scope = { organizationId: ORG, clientId: CLIENT };

describe.skipIf(!local)("Ganancias en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    const load = (year = 2026) => loadIncomeTaxYear(db, scope, year, "2026-12-24");
    const put = async (body: unknown, sub = OWNER, id = CLIENT) => {
        H.sub = sub;
        const res = await PUT(new Request("http://localhost/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
        return { status: res.status, body: await res.json() };
    };
    const clean = async () => {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG } });
        for (const m of [db.fixedAsset, db.chartAccount, db.invoice, db.period, db.auditLog, db.client] as { deleteMany(a: object): Promise<unknown> }[]) await m.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: { in: [OWNER, VIEWER] } } });
    };
    let n = 0;
    const invoice = async (periodId: string, category: "SALES" | "PURCHASES", code: number, date: string, net: number, over: Partial<Prisma.InvoiceUncheckedCreateInput> = {}) => {
        const vat = net * 0.21, computable = category === "PURCHASES" ? vat : 0;
        return db.invoice.create({ data: {
            organizationId: ORG, clientId: CLIENT, periodId, category, source: "MANUAL", pointOfSale: 1, number: ++n, voucherCode: code, voucherDate: new Date(`${date}T00:00:00Z`), voucherVariant: "NONE",
            counterpartyDocType: 80, counterpartyDocNumber: "30999999995", counterpartyName: "Contraparte Sintética SA", currencyCode: "PES", exchangeRate: 1, netAmount: net, vatAmount: vat, totalAmount: net + vat,
            taxedNetAmount: net, totalVatAmount: vat, directComputableVatCreditAmount: computable, reportedComputableVatCreditAmount: computable, netWithoutVatBreakdownAmount: 0, nonTaxedAmount: 0, exemptAmount: 0,
            vatPerceptionAmount: 0, nationalPerceptionAmount: 0, iibbPerceptionAmount: 0, municipalPerceptionAmount: 0, internalTaxesAmount: 0, otherTaxesAmount: 0, grossIncomeTaxBaseAmount: category === "SALES" ? net : null, voucherTotalAmount: net + vat,
            vatLines: { create: { organization: undefined, vatRateCode: 5, netAmount: net, vatAmount: vat, creditAllocation: category === "SALES" ? "NOT_APPLICABLE" : "DIRECT_COMPUTABLE", computableVatAmount: category === "SALES" ? null : computable } as never },
            ...over,
        } });
    };

    beforeAll(async () => {
        H.db.current = db;
        await clean();
        await db.organization.create({ data: { id: ORG, name: "Sintética" } });
        for (const [id, role] of [[OWNER, "OWNER"], [VIEWER, "VIEWER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId: ORG, role, clientScope: "ALL" } });
        }
        for (const [id, cuit] of [[CLIENT, "20123456786"], [COMPANY, "30999999995"]]) await db.client.create({ data: { id, organizationId: ORG, name: "Sintético", cuit, condition: "Responsable Inscripto" } });
        const p = await db.period.create({ data: { ...scope, year: 2026, month: 12 } }), jan = await db.period.create({ data: { ...scope, year: 2027, month: 1 } });
        await invoice(p.id, "SALES", 1, "2026-12-01", 1000, { activityCode: "691001" });
        await invoice(p.id, "SALES", 3, "2026-12-02", 100, { activityCode: "691001" });
        await invoice(p.id, "PURCHASES", 1, "2026-11-30", 300);
        await invoice(p.id, "PURCHASES", 1, "2026-12-05", 5000, { purchaseCreditConcept: "CAPITAL_GOODS" });
        await invoice(jan.id, "SALES", 1, "2027-01-02", 77, { activityCode: "691001" });
    }, 60_000);
    afterAll(async () => { await clean(); await db.$disconnect(); });

    const DATA: YearData = { ...EMPTY_YEAR, activities: { "691001": 4 }, adjustments: [{ side: "INCOME", category: 4, reason: "PRIOR_YEAR", amount: "50.00", note: "" }],
        modality: "SIMPLIFIED", family: [{ kind: "CHILD", months: 3, share: 50 }], special: { personalWork: true, newProfessional: true, contributionsPaid: true }, deductions: { SELF_EMPLOYED: "10.00" }, credits: { WITHHOLDING: "20.00" } };
    const RETENTION: Withholding = { tax: 217, regime: "78", regimeName: "Sintético", agent: "30999999995", name: "Agente", date: "2026-03-15", certificate: "1", voucher: "1", kind: "WITHHOLDING", amount: "20.00" };

    it("lee el año por fecha de emisión, con notas de crédito y sin IVA; el estudio asigna y recalcula", async () => {
        const before = await load();
        expect(before).toMatchObject({ version: null, copiedFromPrior: false, summary: { incomePending: "900.00", expensePending: "300.00", capitalGoods: "5000.00", activities: [{ code: "691001", amount: "900.00" }] } });
        expect(before.summary.monthsWithoutSales).toHaveLength(11);
        expect((await put({ year: 2026, version: null, data: DATA })).status).toBe(200);
        expect((await load()).summary.categories).toEqual([{ category: 4, income: "900.00", incomeAdjustments: "50.00", expense: "300.00", expenseAdjustments: "0.00", other: "0.00", net: "650.00" }]);
        expect(await load()).toMatchObject({ data: DATA, tax: { result: "640.00", tax: "0.00", balance: "-20.00" } });
        expect(await db.auditLog.count({ where: { organizationId: ORG, action: "client.income_tax_year" } })).toBe(1);
    });
    it("el año siguiente propone categorías, modalidad y familia; no importes ni confirmaciones", async () => {
        expect(await load(2027)).toMatchObject({ copiedFromPrior: true, version: null, data: { activities: { "691001": 4 }, adjustments: [], modality: "SIMPLIFIED", family: [{ kind: "CHILD", months: 12, share: 50 }], special: { personalWork: true, newProfessional: false, contributionsPaid: false }, deductions: {}, credits: {} }, tax: null });
    });
    it("la venta de un bien de uso suma en su categoría y no pasa al año siguiente", async () => {
        const { version } = await load(), sales: YearData["sales"] = [{ id: "v1", name: "Notebook", acquired: "2017-03-01", cost: "1000.00", years: 10, sold: "2026-05-04", price: "400.00", booked: "50.00", category: 4, from: "", replace: false, replacement: null, property: null }];
        const saved = await put({ year: 2026, version, data: { ...DATA, sales } });
        expect(saved.status).toBe(200);
        // 400 − 1/10 de 1.000 − 50 ya facturados.
        expect(await load()).toMatchObject({ data: { sales }, summary: { categories: [{ category: 4, other: "250.00", net: "900.00" }] } });
        expect((await load(2027)).data.sales).toEqual([]);
        expect((await put({ year: 2026, version: saved.body.version, data: DATA })).status).toBe(200);
    });
    it("propone las compras de bienes de uso y guarda el ajuste por inflación sin pasarlo al año siguiente", async () => {
        const { version, inflation: before } = await load();
        expect(before).toMatchObject({ business: false, loaded: false, purchases: [{ month: "2026-12", amount: "5000.00", note: "Contraparte Sintética SA" }] });
        const inflation: YearData["inflation"] = { opening: { CASH: "1000.00", TRADE: "400.00" }, vatComputed: false, drawings: "120.00", auto: {}, movements: [{ kind: "PURCHASE", month: "2026-12", amount: "5000.00", note: "Contraparte Sintética SA" }] };
        const saved = await put({ year: 2026, version, data: { ...DATA, activities: { "691001": 3 }, adjustments: [], inflation } });
        expect(saved.status).toBe(200);
        expect(await load()).toMatchObject({ data: { inflation }, inflation: { business: true, loaded: true, exposed: "600.00" } });
        expect((await load(2027)).data.inflation).toEqual(EMPTY_YEAR.inflation);
        expect((await put({ year: 2026, version: saved.body.version, data: DATA })).status).toBe(200);
    });
    it("ajuste por inflación desde los libros: apertura anterior más movimientos, retiros, bienes y correcciones", async () => {
        const account = (code: string, name: string, over: object = {}) => db.chartAccount.create({ data: { ...scope, code, name, imputable: true, ...over } });
        for (const [code, name] of [["1", "Activo"], ["1.01", "Caja y bancos"], ["1.06", "Bienes de uso"], ["2", "Pasivo"], ["2.01", "Deudas comerciales"], ["3", "Patrimonio neto"], ["3.01", "Capital"], ["5", "Egresos"], ["5.02", "Gastos de administración"]]) await account(code, name, { imputable: false });
        const bank = await account("1.01.02.01", "Banco"), oven = await account("1.06.01.01", "Máquinas"), suppliers = await account("2.01.01.01", "Proveedores", { role: "SUPPLIERS" }), capital = await account("3.01.01.01", "Capital"), own = await account("3.01.01.03", "Cuenta particular del titular"), fees = await account("5.02.01.01", "Comisiones bancarias");
        let number = 0;
        const entry = (kind: string, date: string, lines: [string, number, number][], over: object = {}) => db.journalEntry.create({ data: { ...scope, number: ++number, kind, description: "Sintético", date: new Date(`${date}T00:00:00Z`), ...over, lines: { create: lines.map(([accountId, debit, credit], position) => ({ accountId, debit, credit, position, organizationId: ORG })) } } });
        const { version } = await load(), saved = await put({ year: 2026, version, data: { ...DATA, activities: { "691001": 3 }, adjustments: [] } });
        expect(saved.status).toBe(200);

        await entry("BANK_STATEMENT", "2025-06-30", [[bank.id, 50, 0], [fees.id, 0, 50]]);
        // Sin apertura: los saldos parciales no se usan.
        expect((await load()).inflation).toMatchObject({ business: true, opening: {}, exposed: "0.00" });
        await entry("OPENING", "2025-07-01", [[bank.id, 1000, 0], [suppliers.id, 0, 300], [capital.id, 0, 700]]);
        await entry("OPENING", "2025-07-01", [[bank.id, 7, 0], [capital.id, 0, 7]], { ledger: "ADJUSTED" });
        await entry("BANK_STATEMENT", "2025-12-31", [[bank.id, 0, 100], [fees.id, 100, 0]]);
        // El extracto del mes mezcla gastos y retiros: la cuenta particular alcanza para saber que es un retiro.
        await entry("BANK_STATEMENT", "2026-03-31", [[fees.id, 20, 0], [own.id, 80, 0], [bank.id, 0, 100]]);
        await entry("MANUAL", "2026-05-10", [[bank.id, 40, 0], [own.id, 0, 40]]);
        await entry("MANUAL", "2026-12-31", [[capital.id, 5, 0], [fees.id, 0, 5]]);
        await db.fixedAsset.create({ data: { ...scope, annex: "I", category: "Máquinas", description: "Horno", acquisitionDate: new Date("2026-12-05T00:00:00Z"), cost: 5000, usefulLifeYears: 10, assetAccountId: oven.id, accumulatedAccountId: oven.id, expenseAccountId: fees.id } });
        const now = await load();
        expect(now.inflation).toMatchObject({ opening: { CASH: "900.00", TRADE: "300.00" }, exposed: "600.00", purchases: [] });
        expect(now.inflation.items.map((i) => [i.name, i.used])).toEqual([["03/2026 · Retiro del titular", "80.00"], ["05/2026 · Aporte del titular", "40.00"], ["12/2026 · Retiro del titular", "0.00"], ["12/2026 · Compra de Horno", "5000.00"]]);
        // El gasto del extracto sigue contando aunque el asiento tenga un retiro.
        expect(now.books.items.find((i) => i.key === `A:${fees.id}`)?.used).toBe("15.00");

        // Con apertura al 1/1 se usan sólo sus saldos.
        await entry("OPENING", "2026-01-01", [[bank.id, 950, 0], [capital.id, 0, 950]]);
        const key = now.inflation.items[0].key, inflation: YearData["inflation"] = { ...EMPTY_YEAR.inflation, opening: { TRADE: "50.00" }, auto: { [key]: "60.00" } };
        const fixed = await put({ year: 2026, version: now.version, data: { ...DATA, activities: { "691001": 3 }, adjustments: [], suppliers: { "80|30999999995": 0 }, inflation } });
        expect(fixed.status).toBe(200);
        const after = await load();
        expect(after.inflation).toMatchObject({ opening: { CASH: "950.00" }, exposed: "900.00", items: [{ auto: "80.00", used: "60.00", corrected: true }, {}, {}, {}] });
        // La compra personal se propone por el total pagado, con IVA.
        expect(after.inflation.personal).toMatchObject([{ month: "2026-11", amount: "363.00" }, { month: "2026-12" }]);
        expect((await load(2027)).data.inflation).toEqual(EMPTY_YEAR.inflation);
        expect((await put({ year: 2026, version: fixed.body.version, data: DATA })).status).toBe(200);
        await db.journalEntry.deleteMany({ where: scope }); await db.fixedAsset.deleteMany({ where: scope }); await db.chartAccount.deleteMany({ where: scope });
    });
    it("año con cambio de régimen: separa por fecha, suma las compras de 12 meses y no pasa al año siguiente", async () => {
        const old = await db.period.create({ data: { ...scope, year: 2025, month: 12 } });
        const none = { directComputableVatCreditAmount: 0, reportedComputableVatCreditAmount: 0 };
        const extra = [await invoice(old.id, "PURCHASES", 1, "2025-12-02", 400, none), await invoice(old.id, "PURCHASES", 1, "2025-11-30", 9, none), await invoice(old.id, "SALES", 1, "2025-12-03", 8)];
        const { version } = await load();
        const regime: YearData["regime"] = { kind: "TO_GENERAL", from: "2026-12-02", priorPurchases: true };
        const bad = await put({ year: 2026, version, data: { ...DATA, regime: { ...regime, from: "2025-12-02" } } });
        expect(bad.status).toBe(422);
        const saved = await put({ year: 2026, version, data: { ...DATA, regime } });
        expect(saved.status).toBe(200);
        // Venta de 1.000 del 01/12, exenta; queda la nota de crédito. Compras: 400 de 2025 y 300 de noviembre, sin IVA.
        const now = await load();
        expect(now).toMatchObject({ monotributo: false, regime: { split: true, transitionFrom: "2025-12-02" }, summary: { regimeIncome: "1000.00", activities: [{ amount: "-100.00" }], categories: [{ category: 4, income: "-100.00", expense: "700.00" }], transition: { amount: "700.00", priorYear: "400.00" }, monotributoExpenses: "0.00" } });
        expect(now.regime.notes.join()).toContain("letra no coincide");
        expect((await load(2027)).data.regime).toEqual(EMPTY_YEAR.regime);
        expect((await put({ year: 2026, version: saved.body.version, data: DATA })).status).toBe(200);
        await db.invoice.deleteMany({ where: { id: { in: extra.map((i) => i.id) } } });
        await db.period.delete({ where: { id: old.id } });
        expect((await load()).summary.categories[0]).toMatchObject({ income: "900.00", expense: "300.00" });
    });
    it("toma de la contabilidad los gastos, el impuesto al cheque y las amortizaciones, sin duplicar facturas ni cierres", async () => {
        const account = (code: string, name: string, over: object = {}) => db.chartAccount.create({ data: { ...scope, code, name, imputable: true, ...over } });
        for (const [code, name] of [["1", "Activo"], ["1.03", "Créditos fiscales"], ["3", "Patrimonio neto"], ["3.01", "Resultados"], ["5", "Egresos"], ["5.02", "Gastos de administración"]]) await account(code, name, { imputable: false });
        const bank = await account("1.01.01.01", "Banco"), cheque = await account("1.03.09.01", "Ley 25.413 computable", { role: "IDCB_COMPUTABLE" }), retained = await account("3.01.01.01", "Resultados no asignados");
        const fees = await account("5.02.01.01", "Comisiones bancarias"), purchases = await account("5.02.02.01", "Gastos varios"), car = await account("1.02.01.01", "Muebles");
        let number = 0;
        const entry = (kind: string, date: string, lines: [string, number, number][], over: object = {}) => db.journalEntry.create({ data: { ...scope, number: ++number, kind, description: "Sintético", date: new Date(`${date}T00:00:00Z`), ...over, lines: { create: lines.map(([accountId, debit, credit], position) => ({ accountId, debit, credit, position, organizationId: ORG })) } } });
        await entry("BANK_STATEMENT", "2026-06-30", [[fees.id, 70, 0], [cheque.id, 30, 0], [bank.id, 0, 100]]);
        await entry("PURCHASES_BOOK", "2026-06-30", [[purchases.id, 500, 0], [bank.id, 0, 500]]);
        await entry("BANK_STATEMENT", "2025-12-31", [[fees.id, 11, 0], [bank.id, 0, 11]]);
        await entry("BANK_STATEMENT", "2026-06-30", [[fees.id, 13, 0], [bank.id, 0, 13]], { ledger: "ADJUSTED" });
        await entry("MANUAL", "2026-12-31", [[retained.id, 70, 0], [fees.id, 0, 70]]);
        await db.fixedAsset.create({ data: { ...scope, annex: "I", category: "Muebles y útiles", description: "Escritorio", acquisitionDate: new Date("2017-03-01T00:00:00Z"), cost: 1200, usefulLifeYears: 10, assetAccountId: car.id, accumulatedAccountId: car.id, expenseAccountId: purchases.id } });

        const { version } = await load(), key = `A:${fees.id}`;
        const saved = await put({ year: 2026, version, data: DATA });
        expect(saved.status).toBe(200);
        const now = await load();
        // 300 de facturas, 70 del banco y 120 de amortización.
        expect(now.books.items.map((i) => [i.key.slice(0, 1), i.used])).toEqual([["A", "70.00"], ["F", "120.00"]]);
        expect(now.books.bankTax).toBe("30.00");
        expect(Number(now.summary.categories[0].expense) + Number(now.summary.categories[0].expenseAdjustments)).toBe(490);
        expect(now.books.missing.join()).toContain("Hay compras de bienes de uso sin dar de alta");
        const fixed = await put({ year: 2026, version: now.version, data: { ...DATA, books: { [key]: { amount: "50.00" } }, credits: { ...DATA.credits, BANK_TAX: "0.00" } } });
        expect(fixed.status).toBe(200);
        expect((await load()).books.items[0]).toMatchObject({ auto: "70.00", used: "50.00", corrected: true });
        expect((await load(2027)).data.books).toEqual({});
        expect((await put({ year: 2026, version: fixed.body.version, data: { ...DATA, books: { "otra cosa": {} } } })).status).toBe(422);
        expect((await put({ year: 2026, version: fixed.body.version, data: DATA })).status).toBe(200);
        await db.journalEntry.deleteMany({ where: scope }); await db.fixedAsset.deleteMany({ where: scope }); await db.chartAccount.deleteMany({ where: scope });
    });
    it("anticipos y retenciones: los libros en su tramo, lo importado de ARCA primero, y no pasan al año siguiente ni a otro cliente", async () => {
        const account = (code: string, name: string, over: object = {}) => db.chartAccount.create({ data: { ...scope, code, name, imputable: true, ...over } });
        for (const [code, name] of [["1", "Activo"], ["1.01", "Caja y bancos"], ["1.04", "Créditos fiscales"]]) await account(code, name, { imputable: false });
        const bank = await account("1.01.01.01", "Banco"), paid = await account("1.04.03.02", "Anticipos de Impuesto a las Ganancias"), held = await account("1.04.03.04", "Retenciones de Ganancias sufridas");
        let number = 900;
        const entry = (accountId: string, date: string, amount: number, over: object = {}) => db.journalEntry.create({ data: { ...scope, number: ++number, kind: "TAX_PAYMENT", description: "Sintético", date: new Date(`${date}T00:00:00Z`), ...over, lines: { create: [[accountId, amount], [bank.id, -amount]].map(([id, v], position) => ({ accountId: String(id), debit: Math.max(Number(v), 0), credit: Math.max(-Number(v), 0), position, organizationId: ORG })) } } });
        await entry(paid.id, "2026-06-15", 7); await entry(paid.id, "2026-08-14", 100); await entry(paid.id, "2027-02-15", 200); await entry(paid.id, "2027-08-13", 50);
        await entry(paid.id, "2026-12-31", -300); await entry(paid.id, "2026-10-01", 40, { kind: "OPENING" }); await entry(held.id, "2026-05-10", 35);

        const { version } = await load(), saved = await put({ year: 2026, version, data: { ...DATA, credits: {} } });
        expect(saved.status).toBe(200);
        expect((await load()).books.credits).toEqual({ WITHHOLDING: { amount: "35.00", source: "la contabilidad" }, ADVANCE: { amount: "300.00", source: "la contabilidad, pagos del 01/08/2026 al 31/07/2027" } });
        expect((await load()).tax?.balance).toBe("-335.00");
        const imported = await put({ year: 2026, version: saved.body.version, data: { ...DATA, credits: {}, withholdings: [RETENTION] } });
        expect(imported.status).toBe(200);
        expect((await load()).tax?.balance).toBe("-320.00");
        expect((await load(2027)).data.withholdings).toEqual([]);
        // El mismo movimiento no puede ser de dos clientes.
        await db.client.create({ data: { id: "cligan0003", organizationId: ORG, name: "Otro", cuit: "27111111114", condition: "Responsable Inscripto" } });
        const other = (w: Withholding[]) => put({ year: 2026, version: null, data: { ...DATA, withholdings: w } }, OWNER, "cligan0003");
        expect((await other([RETENTION])).body.error.message).toContain("otro cliente");
        expect((await other([{ ...RETENTION, certificate: "2" }])).status).toBe(200);
        await db.client.delete({ where: { id: "cligan0003" } });
        expect((await put({ year: 2026, version: imported.body.version, data: DATA })).status).toBe(200);
        await db.journalEntry.deleteMany({ where: scope }); await db.chartAccount.deleteMany({ where: scope });
    });
    it("tope de compras a monotributistas: factura C, condición de la ficha y elección guardada", async () => {
        const period = await db.period.findFirstOrThrow({ where: { ...scope, year: 2026 } });
        const c = { voucherVariant: null, counterpartyDocNumber: "20999999991", counterpartyName: "Monotributista Sintético", vatAmount: 0, totalAmount: 1000, taxedNetAmount: 0, totalVatAmount: 0, netWithoutVatBreakdownAmount: 1000, directComputableVatCreditAmount: 0, reportedComputableVatCreditAmount: 0, voucherTotalAmount: 1000, vatLines: undefined };
        const bought = await invoice(period.id, "PURCHASES", 11, "2026-12-05", 1000, c);
        const { version } = await load();
        expect((await put({ year: 2026, version, data: DATA })).status).toBe(200);
        const now = await load(), cap = now.summary.cap;
        expect(cap.suppliers).toMatchObject([{ key: "80|20999999991", operations: 1, status: "CAPPED", amount: "1000.00" }]);
        expect(Number(cap.excess)).toBeCloseTo(1000 - Number(cap.base) * 0.02, 2);
        const card = await db.clientCounterparty.create({ data: { ...scope, docType: 80, docNumber: "20999999991", name: "Monotributista Sintético", vatConditionCode: 13 } });
        expect((await load()).summary.cap).toMatchObject({ excess: cap.excess, suppliers: [{ status: "CAPPED" }] });
        await db.clientCounterparty.update({ where: { id: card.id }, data: { vatConditionCode: 16 } });
        expect((await load()).summary.cap).toMatchObject({ excess: "1000.00", suppliers: [{ status: "PROMOTED" }] });
        const saved = await put({ year: 2026, version: now.version, data: { ...DATA, monotributistas: { "80|20999999991": "GOODS" } } });
        expect(saved.status).toBe(200);
        expect((await load()).summary.cap.excess).toBe("1000.00");
        expect((await load(2027)).data.monotributistas).toEqual({ "80|20999999991": "GOODS" });
        await db.clientCounterparty.delete({ where: { id: card.id } });
        await db.invoice.delete({ where: { id: bought.id } });
        expect((await put({ year: 2026, version: saved.body.version, data: DATA })).status).toBe(200);
    });
    it("guarda el patrimonio, calcula el consumo y pasa el cierre como inicio del año siguiente", async () => {
        const { version, wealth: before } = await load();
        expect(before).toMatchObject({ loaded: false, consumed: null, notes: [] });
        const wealth: YearData["wealth"] = { items: [{ kind: "BANK", name: "Banco", opening: "100.00", closing: "300.00" }, { kind: "VEHICLE", name: "Vendido", opening: "50.00", closing: "0.00" }], concepts: [{ kind: "OTHER_IN", amount: "5000.00", note: "" }] };
        const saved = await put({ year: 2026, version, data: { ...DATA, wealth } });
        expect(saved.status).toBe(200);
        const now = await load(), next = await load(2027);
        expect(now).toMatchObject({ data: { wealth }, wealth: { opening: "150.00", closing: "300.00" } });
        expect(Number(now.wealth.consumed)).toBeCloseTo(150 + Number(now.tax!.periodResult) + 5000 - 300, 2);
        expect(next.data.wealth).toEqual({ items: [{ kind: "BANK", name: "Banco", opening: "300.00", closing: "" }], concepts: [] });
        expect(next.wealth.carried).toEqual(next.data.wealth.items);
        expect((await put({ year: 2026, version: saved.body.version, data: DATA })).status).toBe(200);
    });
    it("monotributista: exento lo facturado, y se guardan otras rentas y pérdidas sin pasarlas al año siguiente", async () => {
        const { version } = await load();
        const incomes: YearData["incomes"] = [{ kind: "DIRECTOR", amount: "700.00", expenses: "0.00", note: "Acta" }];
        expect((await put({ year: 2026, version, data: { ...DATA, activities: {}, adjustments: [], incomes, losses: { 2024: "30.00" }, investmentLosses: { 2024: "7.00" }, derivativeLosses: { 2024: "8.00" }, foreignSalesLosses: { 2024: "9.00" } } })).status).toBe(200);
        expect(await loadIncomeTaxYear(db, scope, 2026, "2026-12-24", true)).toMatchObject({ data: { incomes, losses: { 2024: "30.00" }, investmentLosses: { 2024: "7.00" }, derivativeLosses: { 2024: "8.00" }, foreignSalesLosses: { 2024: "9.00" } }, summary: { exempt: "900.00", monotributoExpenses: "300.00" }, tax: { result: "690.00" } });
        expect((await load(2027)).data).toEqual(expect.objectContaining({ incomes: [], losses: {}, investmentLosses: {}, derivativeLosses: {}, foreignSalesLosses: {} }));
    });
    it("no pisa lo que guardó otra persona, ni acepta sociedades, sólo lectura o años futuros", async () => {
        const { version } = await load();
        expect((await put({ year: 2026, version: null, data: DATA })).status).toBe(409);
        expect((await put({ year: 2026, version, data: DATA })).status).toBe(200);
        expect((await put({ year: 2026, version, data: DATA })).status).toBe(409);
        expect((await put({ year: 2026, version: null, data: DATA }, OWNER, COMPANY)).status).toBe(422);
        expect((await put({ year: 2026, version: null, data: DATA }, VIEWER)).status).toBe(403);
        expect((await put({ year: 2099, version: null, data: DATA })).status).toBe(422);
        expect(await db.clientIncomeTaxYear.count({ where: { organizationId: ORG } })).toBe(1);
    });
});
