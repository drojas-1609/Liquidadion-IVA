import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";

const H = vi.hoisted(() => ({ jar: new Map<string, string>(), sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (H.jar.has(n) ? { value: H.jar.get(n) } : undefined), delete: ({ name }: { name: string }) => H.jar.delete(name) }) }));
import { PUT } from "@/app/api/clients/[id]/income-tax/route";
import { loadCompanyTax, loadPartnerShares } from "@/lib/income-tax/company-store";
import { EMPTY_COMPANY, type CompanyData } from "@/lib/income-tax/company-types";
import { loadIncomeTaxYear } from "@/lib/income-tax/store";

/** Ganancias de sociedades en PostgreSQL local, desde los libros y con datos sintéticos. */
const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
const ORG = "org_ganso", SAS = "cliganso01", SIMPLE = "cliganso02", PERSON = "cliganso03", OWNER = "eeeeeeee-0000-4000-8000-0000000000b1", VIEWER = "eeeeeeee-0000-4000-8000-0000000000b2";
const CUIT = "20-12345678-6", MONTHS = { "2023-12": 90, "2025-12": 160, "2026-06": 160, "2026-12": 200 };
const day = (s: string) => new Date(`${s}T00:00:00Z`);

describe.skipIf(!local)("Ganancias de sociedades en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    const load = async (clientId: string) => (await db.$transaction((tx) => loadCompanyTax(tx, { organizationId: ORG, clientId }, `fy_${clientId}`)))!;
    const put = async (body: object, id: string, sub = OWNER) => {
        H.sub = sub;
        const res = await PUT(new Request("http://localhost/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
        return res.status;
    };
    const save = async (id: string, data: CompanyData) => put({ fiscalYearId: `fy_${id}`, version: (await load(id)).version, data }, id);
    const clean = async () => {
        await db.journalEntry.deleteMany({ where: { organizationId: ORG } });
        await db.invoice.deleteMany({ where: { organizationId: ORG } });
        await db.period.deleteMany({ where: { organizationId: ORG } });
        await db.auditLog.deleteMany({ where: { organizationId: ORG } });
        await db.client.deleteMany({ where: { organizationId: ORG } });
        await db.organization.deleteMany({ where: { id: ORG } });
        await db.profile.deleteMany({ where: { id: { in: [OWNER, VIEWER] } } });
        await db.facpceIndex.deleteMany({ where: { importId: "imp_ganso" } });
        await db.facpceIndexImport.deleteMany({ where: { id: "imp_ganso" } });
    };
    /** Asiento con importes por código de cuenta: positivo al debe. */
    let n = 0;
    let previous: { month: string; value: Prisma.Decimal }[] = [];
    const entry = (clientId: string, date: string, kind: string, amounts: Record<string, number>, over: object = {}) => db.journalEntry.create({ data: {
        organizationId: ORG, clientId, number: ++n, date: day(date), kind, description: `Asiento ${kind}`, ...over,
        lines: { create: Object.entries(amounts).map(([code, v], position) => ({ organizationId: ORG, accountId: `${clientId}_${code}`, position, debit: Math.max(v, 0), credit: Math.max(-v, 0) })) },
    } });
    const PLAN = [["1.01.01.01", "Caja", "CASH_BANKS"], ["1.02.01.01", "Rodados", "FIXED_ASSETS"], ["2.01.01.01", "Proveedores", "TRADE_PAYABLES"], ["3.01.01.01", "Capital", "EQ_CAPITAL"], ["3.02.01.01", "Resultados no asignados", "EQ_RETAINED"], ["4.01.01.01", "Ventas", "RESULT", "SALES"], ["5.01.01.01", "Gastos", "RESULT", "ADMIN"], ["5.02.01.01", "Impuesto a las ganancias", "RESULT", "INCOME_TAX"], ["5.03.01.01", "RECPAM", "RESULT", "FIN_HOLDING"]];
    const [CASH, CAR, SUPPLIERS, CAPITAL, RETAINED, SALES, COSTS, TAX, RECPAM] = PLAN.map((p) => p[0]);

    beforeAll(async () => {
        H.db.current = db;
        await clean();
        await db.organization.create({ data: { id: ORG, name: "Sintética" } });
        for (const [id, role] of [[OWNER, "OWNER"], [VIEWER, "VIEWER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId: ORG, role, clientScope: "ALL" } });
        }
        await db.facpceIndexImport.create({ data: { id: "imp_ganso", trigger: "SCHEDULED", status: "OK", added: 4 } });
        previous = await db.facpceIndex.findMany({ where: { month: { in: Object.keys(MONTHS) } }, select: { month: true, value: true } });
        for (const [month, value] of Object.entries(MONTHS)) await db.facpceIndex.upsert({ where: { month }, create: { month, value, importId: "imp_ganso" }, update: { value } });
        for (const [id, cuit] of [[SAS, "30-99999999-5"], [SIMPLE, "30-88888888-0"], [PERSON, CUIT]]) await db.client.create({ data: { id, organizationId: ORG, name: `Sintético ${id}`, cuit, condition: "Responsable Inscripto" } });
        for (const id of [SAS, SIMPLE]) {
            await db.clientCorporate.create({ data: { clientId: id, organizationId: ORG, legalForm: id === SAS ? "SAS" : "SECTION_IV" } });
            await db.fiscalYear.create({ data: { id: `fy_${id}`, organizationId: ORG, clientId: id, name: "2026", startDate: day("2026-01-01"), endDate: day("2026-12-31"), status: "CLOSED" } });
            await db.chartAccount.createMany({ data: PLAN.map(([code, name, eeccEspGroup, eeccErGroup]) => ({ id: `${id}_${code}`, organizationId: ORG, clientId: id, code, name, imputable: true, eeccEspGroup, eeccErGroup })) });
            await entry(id, "2026-01-01", "OPENING", { [CASH]: 5000, [CAR]: 3000, [SUPPLIERS]: -1000, [CAPITAL]: -4000, [RETAINED]: -3000 }, { sourceKey: `OPENING:fy_${id}:HISTORIC`, fiscalYearId: `fy_${id}` });
            await entry(id, "2026-06-10", "MANUAL", { [CASH]: 10000, [SALES]: -10000 });
            await entry(id, "2026-06-11", "MANUAL", { [COSTS]: 2000, [CASH]: -2000 });
            await entry(id, "2026-06-12", "MANUAL", { [CAR]: 800, [CASH]: -800 });
            await entry(id, "2026-06-13", "MANUAL", { [RETAINED]: 400, [CASH]: -400 });
            await entry(id, "2026-06-14", "MANUAL", { [RETAINED]: 500, [CAPITAL]: -500 });
        }
        await entry(SAS, "2026-12-31", "MANUAL", { [TAX]: 1500, [SUPPLIERS]: -1500 });
        await entry(SAS, "2026-12-31", "AXI", { [RECPAM]: 700, [CAPITAL]: -700 }, { ledger: "ADJUSTED", sourceKey: `AXI:fy_${SAS}`, fiscalYearId: `fy_${SAS}` });
        await db.clientPartner.createMany({ data: [{ organizationId: ORG, clientId: SIMPLE, fullName: "Persona Uno", cuit: CUIT, sharePercent: 40 }, { organizationId: ORG, clientId: SIMPLE, fullName: "Persona Dos", cuit: "27-11111111-4", sharePercent: 60 }] });
    }, 60_000);
    afterAll(async () => {
        for (const { month, value } of previous) await db.facpceIndex.update({ where: { month }, data: { value } });
        await clean();
        await db.$disconnect();
    });

    it("parte del balance, saca impuesto y ajuste contable, y calcula el impositivo", async () => {
        const v = await load(SAS), amounts = Object.fromEntries(v.tax.steps.map((s) => [s.label, s.amount]));
        // Expuesto 5.000 − 1.000 = 4.000; por 25 % de inflación, pierde 1.000. Compra de 800 y dividendos de 400, de junio, entran solos: 25 % de 1.200.
        expect(amounts).toMatchObject({ "Resultado del ejercicio según el balance": "5800.00", "Impuesto a las ganancias registrado": "1500.00", "Se saca el ajuste por inflación contable": "700.00", "Ajuste por inflación impositivo: estático": "-1000.00", "Ajuste por inflación impositivo: dinámico": "300.00", "Resultado impositivo": "7300.00", "Impuesto determinado": "1825.00" });
        expect(v).toMatchObject({ saved: false, version: null, unclassified: [], fiscalYear: { closed: true } });
    });
    it("propone compras y dividendos; un pase dentro del patrimonio no cuenta", async () => {
        expect((await load(SAS)).suggested.movements.map((m) => [m.kind, m.month, m.amount]).sort()).toEqual([["DIVIDEND", "2026-06", "400.00"], ["PURCHASE", "2026-06", "800.00"]]);
    });
    it("la corrección de un movimiento se guarda y manda; el asiento de cierre no se toma como aporte", async () => {
        const closing = await entry(SAS, "2026-06-30", "MANUAL", { [SALES]: 100, [RETAINED]: -100 });
        const v = await load(SAS), dividend = v.auto.items.find((i) => i.auto === "400.00")!;
        expect(v.auto.items.map((i) => [i.auto, i.used]).sort()).toEqual([["100.00", "0.00"], ["400.00", "400.00"], ["800.00", "800.00"]]);
        const before = Number(v.tax.result);
        expect(await save(SAS, { ...EMPTY_COMPANY, auto: { [dividend.key]: "0.00" } })).toBe(200);
        const now = await load(SAS);
        expect(Number(now.tax.result) - before).toBe(-100);
        expect(now.auto.items.find((i) => i.key === dividend.key)).toMatchObject({ auto: "400.00", used: "0.00", corrected: true });
        await db.journalEntry.delete({ where: { id: closing.id } });
        await db.clientIncomeTaxYear.deleteMany({ where: { clientId: SAS } });
    });
    it("guarda por ejercicio, sin pisar a otra persona ni aceptar datos cruzados", async () => {
        const data: CompanyData = { ...EMPTY_COMPANY, movements: [{ kind: "PURCHASE", month: "2026-06", amount: "800.00", note: "" }], credits: { ADVANCE: "50.00" } };
        expect(await save(SAS, data)).toBe(200);
        expect(await load(SAS)).toMatchObject({ saved: true, data, tax: { result: "7300.00", tax: "1825.00", balance: "1775.00" } });
        expect(await put({ fiscalYearId: `fy_${SAS}`, version: null, data }, SAS)).toBe(409);
        expect(await put({ fiscalYearId: `fy_${SIMPLE}`, version: null, data }, SAS)).toBe(404);
        expect(await put({ fiscalYearId: `fy_${SAS}`, version: null, data }, PERSON)).toBe(422);
        expect(await put({ fiscalYearId: `fy_${SAS}`, version: null, data }, SAS, VIEWER)).toBe(403);
    });
    it("otro ejercicio que cierra el mismo año no pisa al primero", async () => {
        await db.clientIncomeTaxYear.updateMany({ where: { clientId: SAS }, data: { data: { company: { fy_otro: EMPTY_COMPANY, [`fy_${SAS}`]: EMPTY_COMPANY } } as object } });
        expect(await save(SAS, { ...EMPTY_COMPANY, donations: "1.00" })).toBe(200);
        const row = await db.clientIncomeTaxYear.findFirst({ where: { clientId: SAS } });
        expect(Object.keys((row!.data as { company: object }).company).sort()).toEqual([`fy_${SAS}`, "fy_otro"].sort());
    });
    it("propone los rodados del cuadro de bienes de uso y los sueldos de los libros", async () => {
        const detail = (assetId: string, description: string, dep: string, restated: string) => ({ assetId, annex: "I", category: "General", description, acquisitionDate: "2025-03-01", usefulLifeYears: 5, historic: { depreciation: dep }, restated: { depreciation: restated } });
        await db.eeccFixedAssetRun.create({ data: { organizationId: ORG, fiscalYearId: `fy_${SAS}`, status: "POSTED", fingerprint: "0".repeat(64), blocked: false, computedById: OWNER, postedAt: new Date(), postedById: OWNER, paper: { details: [detail("fa1", "Auto sintético", "6000.00", "9000.00"), detail("fa2", "Escritorio", "100.00", "150.00")] } } });
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { name: "Sueldos y jornales" } });
        expect((await load(SAS)).suggested).toMatchObject({ wages: "2000.00", representation: "0.00", assets: [{ id: "fa1", car: true, years: 5, depreciation: "6000.00", update: "3000.00" }, { id: "fa2", car: false, update: "50.00" }] });
        // El tope indicado en el bien se aplica sin cargar el auto en el papel: 2.000 de amortización por encima.
        await db.fixedAsset.create({ data: { id: "fa1", organizationId: ORG, clientId: SAS, annex: "I", category: "Rodados", description: "Auto sintético", acquisitionDate: day("2025-03-01"), cost: 30000, usefulLifeYears: 5, assetAccountId: `${SAS}_${CAR}`, accumulatedAccountId: `${SAS}_${CAR}`, expenseAccountId: `${SAS}_${COSTS}`, carCap: false } });
        const free = await load(SAS);
        await db.fixedAsset.update({ where: { id: "fa1" }, data: { carCap: true } });
        const capped = await load(SAS);
        expect([free.auto.waiting, capped.auto.waiting, capped.data.cars]).toEqual([[], [], []]);
        // Sin tope además se actualiza por IPC: 3.000 menos de ganancia.
        expect(Number(capped.tax.result) - Number(free.tax.result)).toBe(5000);
        await db.fixedAsset.deleteMany({ where: { organizationId: ORG } });
        const before = Number((await load(SAS)).tax.result), data: CompanyData = { ...EMPTY_COMPANY, cars: [{ assetId: "fa1", name: "Auto sintético", depreciation: "6000.00", years: 5, expenses: "7300.00" }], representation: { amount: "50.00", wages: "2000.00" } };
        expect(await save(SAS, data)).toBe(200);
        const v = await load(SAS);
        expect(v.data).toMatchObject({ cars: data.cars, representation: data.representation });
        // 2.000 de amortización, 100 de gastos y 20 de representación; el papel anterior sumaba $ 1 de donaciones, dentro del tope.
        expect(Number(v.tax.result) - before).toBe(2120);
        await db.eeccFixedAssetRun.deleteMany({ where: { organizationId: ORG } });
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { name: "Gastos" } });
    });
    it("venta y reemplazo: propone las bajas y sigue la opción en el ejercicio siguiente", async () => {
        const before = Number((await load(SAS)).tax.result);
        await db.fixedAsset.create({ data: { id: "fa3", organizationId: ORG, clientId: SAS, annex: "I", category: "Rodados", description: "Camión sintético", acquisitionDate: day("2024-05-02"), cost: 1000, usefulLifeYears: 5, assetAccountId: `${SAS}_${CAR}`, accumulatedAccountId: `${SAS}_${CAR}`, expenseAccountId: `${SAS}_${COSTS}`, disposalDate: day("2026-06-20") } });
        expect((await load(SAS)).suggested.disposed).toEqual([{ id: "fa3", name: "Camión sintético", property: false, acquired: "2024-05-02", cost: "1000.00", years: 5, sold: "2026-06-20", residual: "600.00", price: null, invoiced: "0.00", auto: false }]);
        // Con el precio cargado en el bien, la venta entra sola: 800 menos 600 de costo, lo mismo que ya tiene el balance.
        await db.fixedAsset.update({ where: { id: "fa3" }, data: { disposalPrice: 800 } });
        const sold = await load(SAS);
        expect(sold).toMatchObject({ data: { sales: [] }, suggested: { disposed: [{ auto: true, price: "800.00" }] }, tax: { sales: { results: [{ id: "fa3" }], lines: [{ label: "Venta: Camión sintético" }] } } });
        // El año pasado vendió con ganancia de 30.000 (50.000 − 2/10 de 100.000) y este año compró el reemplazo.
        const sales: CompanyData["sales"] = [{ id: "v1", name: "Camión viejo", acquired: "2017-05-01", cost: "100000.00", years: 10, sold: "2025-07-01", price: "50000.00", booked: "", category: 3, from: "", replace: true, property: null, replacement: { name: "Camión nuevo", acquired: "2026-06-12", cost: "200000.00", years: 5, car: false, property: null } }];
        await db.fiscalYear.create({ data: { id: "fy25_ganso", organizationId: ORG, clientId: SAS, name: "2025", startDate: day("2025-01-01"), endDate: day("2025-12-31"), status: "CLOSED" } });
        expect(await put({ fiscalYearId: "fy25_ganso", version: null, data: { ...EMPTY_COMPANY, sales } }, SAS)).toBe(200);
        const load25 = () => db.$transaction((tx) => loadCompanyTax(tx, { organizationId: ORG, clientId: SAS }, "fy25_ganso"));
        const v = await load(SAS);
        expect(v.data.sales).toEqual([]);
        // Puede ser el reemplazo de aquél: no se suma sola.
        expect(v.suggested.disposed[0].auto).toBe(false);
        expect(v.auto.missing.join()).toContain("puede haber reemplazado a otro bien");
        // 30.000 / 5, por 200/160.
        expect(Number(v.tax.result) - before).toBe(7500);
        // Lo mismo con un inmueble: el edificio nuevo se amortiza por trimestre.
        const property: CompanyData["sales"] = [{ id: "h1", name: "Local viejo", acquired: "2017-01-05", cost: "10000.00", years: 50, sold: "2025-12-03", price: "50000.00", booked: "", category: 3, from: "", replace: true, property: { land: "5000.00", used: "2017-01-05", works: [] }, replacement: { name: "Depósito nuevo", acquired: "2026-06-12", cost: "100000.00", years: 50, car: false, property: { land: "0.00", building: null } } }];
        const { version } = (await load25())!;
        expect(await put({ fiscalYearId: "fy25_ganso", version, data: { ...EMPTY_COMPANY, sales: property } }, SAS)).toBe(200);
        expect((await load25())!.data.sales).toEqual(property);
        // Costo 5.000 + 5.000 × 165/200 = 9.125; ganancia 40.875 × 3/200 × 200/160.
        expect(Number((await load(SAS)).tax.result) - before).toBeCloseTo(766.41, 2);
        await db.fixedAsset.deleteMany({ where: { organizationId: ORG } });
        await db.clientIncomeTaxYear.deleteMany({ where: { clientId: SAS, year: 2025 } });
        await db.fiscalYear.delete({ where: { id: "fy25_ganso" } });
    });
    it("propone la cuenta de títulos con su signo y guarda la pérdida específica", async () => {
        const before = Number((await load(SAS)).tax.result);
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { name: "Resultado por venta de bonos" } });
        expect((await load(SAS)).suggested.securities).toEqual([{ note: "Resultado por venta de bonos", booked: "-2000.00" }]);
        const specific: CompanyData["specific"] = { items: [{ kind: "SECURITIES", note: "Bonos", result: "-2500.00", booked: "-2000.00" }], losses: { SECURITIES: { "2024-12": "10.00" }, DERIVATIVES: {} } };
        const { data } = await load(SAS);
        expect(await save(SAS, { ...data, specific })).toBe(200);
        const v = await load(SAS);
        expect(v.data.specific).toEqual(specific);
        // Sale del resultado la pérdida registrada, 2.000; los 2.500 impositivos quedan para su clase.
        expect(Number(v.tax.result) - before).toBe(2000);
        expect(await save(SAS, data)).toBe(200);
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { name: "Gastos" } });
    });
    it("suma solo lo que pasa el tope de compras a monotributistas del ejercicio", async () => {
        const before = await load(SAS), scope = { organizationId: ORG, clientId: SAS }, period = await db.period.create({ data: { ...scope, year: 2026, month: 12 } });
        const zero = { vatAmount: 0, taxedNetAmount: 0, totalVatAmount: 0, directComputableVatCreditAmount: 0, reportedComputableVatCreditAmount: 0, nonTaxedAmount: 0, exemptAmount: 0, vatPerceptionAmount: 0, nationalPerceptionAmount: 0, iibbPerceptionAmount: 0, municipalPerceptionAmount: 0, internalTaxesAmount: 0, otherTaxesAmount: 0 };
        for (const [number, date] of [[1, before.fiscalYear.endDate], [2, `${Number(before.fiscalYear.endDate.slice(0, 4)) + 1}-12-31`]] as const) await db.invoice.create({ data: { ...scope, ...zero, periodId: period.id, category: "PURCHASES", source: "MANUAL", pointOfSale: 1, number, voucherCode: 11, voucherDate: day(date), counterpartyDocType: 80, counterpartyDocNumber: "20999999991", counterpartyName: "Monotributista Sintético", currencyCode: "PES", exchangeRate: 1, netAmount: 1000, totalAmount: 1000, netWithoutVatBreakdownAmount: 1000, voucherTotalAmount: 1000 } });
        const now = await load(SAS);
        expect(now.cap).toMatchObject({ base: "1000.00", one: "20.00", excess: "980.00", suppliers: [{ operations: 1 }] });
        expect(Number(now.tax.result) - Number(before.tax.result)).toBe(980);
        await db.invoice.deleteMany({ where: scope });
        await db.period.delete({ where: { id: period.id } });
    });
    it("cuentas sin rubro: las informa", async () => {
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { eeccEspGroup: null, eeccErGroup: null } });
        expect((await load(SAS)).unclassified).toEqual([`${COSTS} Gastos`]);
        await db.chartAccount.update({ where: { id: `${SAS}_${COSTS}` }, data: { eeccEspGroup: "RESULT", eeccErGroup: "ADMIN" } });
    });
    it("la parte del socio pasa a su Ganancias personal, sólo si quien consulta ve la sociedad", async () => {
        const shares = (visible: object) => db.$transaction((tx) => loadPartnerShares(tx, ORG, CUIT, 2026, visible));
        expect(await shares({ organizationId: ORG })).toMatchObject({ shares: [], alerts: [expect.stringContaining("falta completar y guardar")] });
        expect(await save(SIMPLE, { ...EMPTY_COMPANY, withdrawals: { [CUIT]: "100.00" } })).toBe(200);
        expect((await load(SIMPLE)).tax).toMatchObject({ simple: true, tax: null, result: "7300.00" });
        const { shares: mine, alerts } = await shares({ organizationId: ORG });
        expect(alerts).toEqual([]);
        expect(mine).toMatchObject([{ amount: "3020.00", withholding: "0.00" }]);
        const person = await loadIncomeTaxYear(db, { organizationId: ORG, clientId: PERSON }, 2026, "2026-12-31", false, mine);
        expect(person).toMatchObject({ data: { incomes: [] }, tax: { result: "3020.00" } });
        const hidden = await shares({ organizationId: ORG, id: PERSON });
        expect(hidden.shares).toEqual([]);
        expect(hidden.alerts.join()).not.toContain("Sintético");
    });
    it("al socio le llegan también exterior, retenciones, percepciones, impuesto a los débitos y donaciones", async () => {
        const foreign = { items: [{ note: "Dividendos", income: "400.00", expenses: "0.00", tax: "60.00", booked: "-1.00", securities: false }, { note: "Venta de acciones", income: "150.00", expenses: "0.00", tax: "0.00", booked: "0.00", securities: true }], losses: { "2024-12": "10.00" }, securitiesLosses: { "2024-12": "50.00" }, credits: { "2024-12": "5.00" } };
        expect(await save(SIMPLE, { ...EMPTY_COMPANY, foreign, donations: "9.00", credits: { WITHHOLDING: "100.00", PERCEPTION: "50.00", BANK_TAX: "10.00" } })).toBe(200);
        const v = await load(SIMPLE);
        expect(v.data.foreign).toEqual(foreign);
        expect(v.tax.result).toBe("7310.00");
        const { shares, alerts } = await db.$transaction((tx) => loadPartnerShares(tx, ORG, CUIT, 2026, { organizationId: ORG }));
        expect(alerts).toEqual([]);
        expect(shares).toEqual([expect.objectContaining({ amount: "2924.00", foreign: "160.00", foreignSales: "40.00", foreignTax: "24.00", withholding: "40.00", perception: "20.00", bankTax: "4.00", donations: "3.60" })]);
        const person = await loadIncomeTaxYear(db, { organizationId: ORG, clientId: PERSON }, 2026, "2026-12-31", false, shares);
        // No llega a pagar impuesto: las retenciones vuelven como saldo a favor y el impuesto a los débitos no se usa.
        expect(person).toMatchObject({ data: { credits: {} }, shareBankTax: [{ used: "0.00", excess: "4.00" }], tax: { balance: "-60.00", foreignCreditsLeft: { 2026: "24.00" } } });
        expect(await save(SIMPLE, EMPTY_COMPANY)).toBe(200);
    });
    it("los anticipos toman la base y el saldo a favor del papel guardado del ejercicio anterior", async () => {
        await db.fiscalYear.create({ data: { id: "fy_ganso_prev", organizationId: ORG, clientId: SAS, name: "2025", startDate: day("2025-01-01"), endDate: day("2025-12-31"), status: "CLOSED" } });
        expect((await load(SAS)).advances).toMatchObject({ prior: null });
        const data: CompanyData = { ...EMPTY_COMPANY, adjustments: [{ kind: "OTHER", sign: "ADD", amount: "1000000.00", note: "" }], credits: { WITHHOLDING: "50000.00", ADVANCE: "210000.00" } };
        expect(await put({ fiscalYearId: "fy_ganso_prev", version: null, data }, SAS)).toBe(200);
        // Impuesto 250.000 − retenciones 50.000; el saldo a favor de 10.000 no baja la base.
        const { advances } = await load(SAS);
        expect(advances!.prior).toEqual({ name: "2025", closed: true, base: "200000.00", favor: "10000.00" });
        expect(advances!.rows).toHaveLength(9);
        // CUIT terminado en 5: 14/06 es domingo, 15/06 feriado y el 16 es del primer grupo.
        expect(advances!.rows![0]).toMatchObject({ amount: "22220.00", dueDate: "2026-06-17" });
        const used = { ...EMPTY_COMPANY, advances: { base: "", paid: { 1: { PRIOR_BALANCE: "10000.00", PAID: "12220.00" } } }, credits: { PRIOR_BALANCE: "10000.00" } };
        expect(await save(SAS, used)).toBe(200);
        const v = await load(SAS);
        expect(v.data.advances).toEqual(used.advances);
        expect(v.tax.steps.find((s) => s.label === "Anticipos pagados")!.amount).toBe("-22220.00");
        expect(v.advances!.notes).toEqual([expect.stringContaining("sobran $ 10.000,00")]);
    });
    it("los anticipos salen de los libros, desde el sexto mes, y el impuesto al cheque usado en ellos no se repite", async () => {
        const [ADVANCES, CHEQUE] = ["1.04.03.02", "1.04.03.03"];
        for (const [code, name, role] of [[ADVANCES, "Anticipos de Impuesto a las Ganancias", null], [CHEQUE, "Impuesto computable", "IDCB_COMPUTABLE"]]) await db.chartAccount.create({ data: { id: `${SAS}_${code}`, organizationId: ORG, clientId: SAS, code: code!, name: name!, role, imputable: true, eeccEspGroup: "TAX_CREDITS" } });
        await entry(SAS, "2026-03-31", "BANK_STATEMENT", { [CHEQUE]: 90, [CASH]: -90 });
        await entry(SAS, "2026-05-15", "TAX_PAYMENT", { [ADVANCES]: 11, [CASH]: -11 });
        await entry(SAS, "2026-06-16", "TAX_PAYMENT", { [ADVANCES]: 100, [CASH]: -70, [CHEQUE]: -30 });
        await entry(SAS, "2027-02-15", "TAX_PAYMENT", { [ADVANCES]: 60, [CASH]: -60 });
        expect(await save(SAS, { ...EMPTY_COMPANY })).toBe(200);
        const v = await load(SAS);
        expect(v.auto).toMatchObject({ bankTax: "60.00", credits: { ADVANCE: { amount: "160.00", source: "la contabilidad, pagos del 01/06/2026 al 31/05/2027" } } });
        expect(v.tax.steps.find((s) => s.label === "Anticipos pagados")!.amount).toBe("-160.00");
    });
});
