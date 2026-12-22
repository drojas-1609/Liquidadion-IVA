import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { POST as PREVIEW } from "@/app/api/periods/[id]/libro-iva-import/preview/route";
import { POST as CONFIRM } from "@/app/api/periods/[id]/libro-iva-import/confirm/route";
import { GET, POST, PATCH } from "@/app/api/periods/[id]/arca-filing/route";
import { POST as INTERNAL } from "@/app/api/internal/arca-filing/route";
import { ansiFile, cuit, purchaseAliquotLine, purchaseVoucherLine, salesAliquotLine, salesVoucherLine } from "../helpers/libro-iva-synth";

/** Carga del Libro IVA en ARCA: servicio y rutas contra PostgreSQL LOCAL. El robot se simula en `fetch`. Datos sintéticos. */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw && !["127.0.0.1", "localhost"].includes(new URL(raw).hostname)) throw Error("sólo PostgreSQL local");
const ORG = "org_fil", OTHER = "org_fil_b", CLIENT = "c_fil", TOKEN = "t".repeat(40);
const OWNER = "33f33f33-0000-4000-8000-0000000000a1", OPERATOR = "33f33f33-0000-4000-8000-0000000000a2", FOREIGN = "33f33f33-0000-4000-8000-0000000000b1";
const CUIT = cuit("3070000011");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (url: string, body?: unknown, headers: Record<string, string> = {}) => new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

describe.skipIf(!raw)("carga del Libro IVA en ARCA (PostgreSQL)", () => {
    let db: PrismaClient, period: string;
    const dispatched: Array<{ taskId: string; lease: string; filing: boolean }> = [];
    let status = 202;

    const start = async (as: string) => { H.sub = as; const res = await POST(req("/x"), ctx(period)); return { status: res.status, body: await res.json() }; };
    const read = async (as = OWNER) => { H.sub = as; const res = await GET(new Request("http://localhost/x"), ctx(period)); return { status: res.status, body: await res.json() }; };
    const worker = async (body: Record<string, unknown>, token = TOKEN) => { const res = await INTERNAL(req("/api/internal/arca-filing", { ...dispatched.at(-1), ...body }, { Authorization: `Bearer ${token}` })); return { status: res.status, body: await res.json() }; };
    const lines = (credit = "304.04") => [
        { label: "Comprobantes de ventas", app: "2", arca: "2", ok: true }, { label: "Comprobantes de compras", app: "1", arca: "1", ok: true },
        { label: "Total del Débito Fiscal", app: "210.00", arca: "210.00", ok: true, money: true },
        { label: "Total del Crédito Fiscal", app: "304.04", arca: credit, ok: true, money: true },
    ];

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        vi.stubEnv("ARCA_SYNC_APP_ORIGIN", "https://connector.example.test/");
        vi.stubEnv("ARCA_SYNC_CONNECTOR_TOKEN", TOKEN);
        vi.stubEnv("ARCA_CLIENT_CREDENTIAL_KEY", "ab".repeat(32));
        vi.stubGlobal("fetch", async (_url: URL, init: { body: string }) => { dispatched.push(JSON.parse(init.body)); return new Response(null, { status }); });
        await db.organization.createMany({ data: [{ id: ORG, name: "Estudio sintético" }, { id: OTHER, name: "Otro estudio" }], skipDuplicates: true });
        await db.client.create({ data: { id: CLIENT, organizationId: ORG, name: "CLIENTE SINTETICO", cuit: CUIT, condition: "Responsable Inscripto" } });
        await db.arcaClientCredential.create({ data: { clientId: CLIENT, organizationId: ORG, targetCuit: CUIT, envelope: "sobre-sintetico" } });
        await db.clientActivity.create({ data: { organizationId: ORG, clientId: CLIENT, nomenclator: "ARCA", code: "620100", description: "SERVICIOS" } });
        for (const [id, organizationId, role] of [[OWNER, ORG, "OWNER"], [OPERATOR, ORG, "OPERATOR"], [FOREIGN, OTHER, "OWNER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId, role, clientScope: "ALL" } });
        }
        period = (await db.period.create({ data: { clientId: CLIENT, organizationId: ORG, month: 3, year: 2027 } })).id;
        H.sub = OWNER;
        const buyer = cuit("2070000003"), seller = cuit("3071111111");
        const load = async (category: string, vouchers: Uint8Array, aliquots: Uint8Array) => {
            const body = { clientId: CLIENT, category, vouchersFile: b64(vouchers), aliquotsFile: b64(aliquots) };
            const { token } = await (await PREVIEW(req("/x", body), ctx(period))).json();
            expect((await CONFIRM(req("/x", { ...body, token, operationId: randomUUID() }), ctx(period))).status).toBe(201);
        };
        await load("SALES", ansiFile([
            salesVoucherLine({ date: "20270310", code: 1, pos: 4, number: 11, doc: buyer, name: "COMPRADOR", total: "1210.00", aliquotCount: 1 }),
            salesVoucherLine({ date: "20270320", code: 3, pos: 4, number: 2, doc: buyer, name: "COMPRADOR", total: "121.00", aliquotCount: 1 }),
        ]), ansiFile([salesAliquotLine({ code: 1, pos: 4, number: 11, net: "1000.00", rate: 5, vat: "210.00" }), salesAliquotLine({ code: 3, pos: 4, number: 2, net: "100.00", rate: 5, vat: "21.00" })]));
        await load("PURCHASES", ansiFile([purchaseVoucherLine({ date: "20270305", code: 1, pos: 7, number: 31, doc: seller, name: "PROVEEDOR", total: "1210.00", aliquotCount: 1, computableCredit: "210.00" })]),
            ansiFile([purchaseAliquotLine({ code: 1, pos: 7, number: 31, doc: seller, net: "1000.00", rate: 5, vat: "210.00" })]));
        await db.invoice.updateMany({ where: { periodId: period, category: "SALES" }, data: { activityCode: "620100", saleOperationType: "GOODS_SERVICES", buyerType: "RESPONSABLE_INSCRIPTO" } });
        await db.invoice.updateMany({ where: { periodId: period, category: "PURCHASES" }, data: { purchaseCreditConcept: null } });
        await db.periodVatCreditAdjustment.create({ data: { periodId: period, organizationId: ORG, regime: "LEY_27541_ANEXO_I", contributionsAmount: "1000.50", computableAmount: "73.04" } });
    });
    afterEach(() => { status = 202; });
    afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); await db?.$disconnect(); });

    it("no carga un período con bloqueos de exportación", async () => {
        expect((await start(OWNER)).status).toBe(409);
        expect(dispatched).toEqual([]);
        await db.invoice.updateMany({ where: { periodId: period, category: "PURCHASES" }, data: { purchaseCreditConcept: "SERVICES" } });
    });

    it("sólo OWNER o ADMIN de la organización; una carga por vez", async () => {
        expect((await start(OPERATOR)).status).toBe(403);
        expect((await start(FOREIGN)).status).toBe(404);
        expect((await start(OWNER)).status).toBe(202);
        expect((await start(OWNER)).status).toBe(409);
        expect(dispatched).toHaveLength(1);
        expect(dispatched[0].filing).toBe(true);
        expect((await read(OPERATOR)).body.run.status).toBe("RUNNING");
        expect((await read(FOREIGN)).status).toBe(404);
    });

    it("entrega al robot los archivos del período y los totales que ARCA debe mostrar", async () => {
        expect((await worker({ action: "task" }, "x".repeat(40))).status).toBe(401);
        const { body: task } = await worker({ action: "task" });
        expect(task).toMatchObject({
            cuit: CUIT, year: 2027, month: 3, annexI: { contributions: "1000.50", computable: "73.04" }, art91: null,
            // Débito: 210. Crédito: 210 de la compra + 21 de la NC emitida + 73,04 de contribuciones.
            expected: { debit: "210.00", credit: "304.04" }, opening: { creditRestitution: null },
        });
        expect([task.sales.records, task.purchases.records]).toEqual([2, 1]);
        expect(Buffer.from(task.sales.cbte.content, "base64").toString("latin1").split("\r\n")[0]).toHaveLength(266);
        expect((await worker({ action: "task", lease: new Date().toISOString() })).status).toBe(409);
    });

    it("si el período cambió después de iniciar la carga, no entrega nada", async () => {
        const invoice = await db.invoice.findFirstOrThrow({ where: { periodId: period, category: "PURCHASES" }, select: { id: true } });
        await db.invoice.update({ where: { id: invoice.id }, data: { purchaseCreditConcept: "GOODS" } });
        expect((await worker({ action: "task" })).status).toBe(409);
        await db.invoice.update({ where: { id: invoice.id }, data: { purchaseCreditConcept: "SERVICES" } });
        expect((await worker({ action: "task" })).status).toBe(200);
    });

    it("guarda el cotejo, la captura y la auditoría; un resultado repetido no pisa nada", async () => {
        expect((await worker({ action: "progress", stage: "UPLOAD", retry: 0 })).status).toBe(200);
        expect((await worker({ action: "finish", lines: lines(), screenshot: b64(Buffer.from("<html>")) })).status).toBe(400);
        expect((await worker({ action: "finish", lines: lines(), screenshot: JPEG })).status).toBe(200);
        expect((await worker({ action: "finish", errorCode: "ARCA_PAGE" })).status).toBe(409);
        const { run } = (await read()).body;
        expect(run).toMatchObject({ status: "LOADED", errorCode: null, lines: lines() });
        const review = () => GET(new Request("http://localhost/x?review=book"), ctx(period));
        expect((await review()).status).toBe(409);
        H.sub = OPERATOR;
        expect((await PATCH(req("/x", { enabled: true }), ctx(period))).status).toBe(403);
        H.sub = OWNER;
        expect((await PATCH(req("/x", { enabled: true }), ctx(period))).status).toBe(200);
        expect(await (await review()).json()).toMatchObject({ runId: run.id, contentHash: run.contentHash,
            f2051: { perceptions: { count: 0, total: "0.00" }, retentions: { count: 0, total: "0.00" } } });
        H.sub = OPERATOR;
        expect((await review()).status).toBe(403);
        H.sub = OWNER;
        const image = await GET(new Request(`http://localhost/x?screenshot=${run.id}`), ctx(period));
        expect(image.headers.get("content-type")).toBe("image/jpeg");
        const audit = await db.auditLog.findMany({ where: { organizationId: ORG, action: "vat.filing.load" }, orderBy: { createdAt: "asc" } });
        expect(audit.map((a) => (a.metadata as { status: string }).status)).toEqual(["RUNNING", "LOADED"]);
    });

    it("una diferencia queda marcada aunque el robot diga que coincide", async () => {
        await start(OWNER);
        // Con TurIVA y prorrateo global son seis renglones.
        const six = [...lines().slice(0, 2), { label: "Ventas por TurIVA", app: "1", arca: "1", ok: true }, { label: "Crédito Fiscal Computable Global", app: "5.00", arca: "5.00", ok: true, money: true }, ...lines().slice(2)];
        expect((await worker({ action: "finish", lines: six, screenshot: JPEG })).status).toBe(200);
        expect((await read()).body.run.status).toBe("LOADED");
        expect((await GET(new Request("http://localhost/x?review=book"), ctx(period))).status).toBe(409);
        expect((await start(OWNER)).status).toBe(202);
        await worker({ action: "finish", lines: lines("304.05"), screenshot: JPEG });
        const { run } = (await read()).body;
        expect([run.status, run.lines[3].ok]).toEqual(["DIFFERENCES", false]);
    });

    it("una carga interrumpida se informa y permite volver a empezar", async () => {
        await start(OWNER);
        await db.arcaFilingRun.updateMany({ where: { status: "RUNNING" }, data: { leaseUntil: new Date(Date.now() - 1000) } });
        expect((await read()).body.run).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
        status = 500;
        expect((await start(OWNER)).body.run).toMatchObject({ status: "FAILED", errorCode: "DISPATCH_FAILED" });
    });

    it("admite prorrateo global y ventas TurIVA; rechaza compras TurIVA, que no están relevadas", async () => {
        const { filingUnsupported } = await import("@/lib/arca-sync/filing-plan");
        expect(filingUnsupported({ files: [], creditProrationMode: "GLOBAL" })).toBeNull();
        expect(filingUnsupported({ files: [{ name: "LIBRO_IVA_DIGITAL_VENTAS_TURIVA_CBTE.txt" }], creditProrationMode: "NONE" })).toBeNull();
        expect(filingUnsupported({ files: [{ name: "LIBRO_IVA_DIGITAL_COMPRAS_TURIVA_CBTE.txt" }], creditProrationMode: "NONE" })).toMatch(/TurIVA/);
        expect(filingUnsupported({ files: [], creditProrationMode: "NONE" })).toBeNull();
        // ARCA suma al crédito el IVA de las ventas TurIVA (últimas 15 posiciones de la alícuota, en centavos).
        const { filingPlan } = await import("@/lib/arca-sync/filing-plan");
        const aliquot = `${"0".repeat(47)}000000000012100\r\n`;
        const plan = filingPlan({
            files: [{ name: "LIBRO_IVA_DIGITAL_VENTAS_TURIVA_CBTE.txt", data: Buffer.from("x\r\n") }, { name: "LIBRO_IVA_DIGITAL_VENTAS_TURIVA_ALICUOTAS.txt", data: Buffer.from(aliquot + aliquot) }],
            info: [{ name: "LIBRO_IVA_DIGITAL_VENTAS_TURIVA_CBTE.txt", records: 1 }], creditProrationMode: "NONE", adjustments: [], creditArt91Applied: 0, proration: null,
        });
        expect(plan.salesTurIva?.records).toBe(1);
        expect(plan.expected.credit).toBe("242.00");
    });
    describe("presentación confirmada del Libro IVA", () => {
        const present = async (as: string, body: unknown) => { H.sub = as; const res = await POST(req("/x", body), ctx(period)); return { status: res.status, body: await res.json() }; };
        const loaded = async () => {
            expect((await start(OWNER)).status).toBe(202);
            await worker({ action: "finish", lines: lines(), screenshot: JPEG });
            const { run } = (await read()).body;
            return { submit: "BOOK", confirmed: true, runId: run.id as string, contentHash: run.contentHash as string };
        };

        it("exige rol, confirmación completa, habilitación del cliente y la última revisión", async () => {
            const body = await loaded();
            expect((await present(OPERATOR, body)).status).toBe(403);
            expect((await present(FOREIGN, body)).status).toBe(404);
            for (const wrong of [{ ...body, confirmed: false }, { ...body, submit: "F2051" }, {}, "x"]) expect((await present(OWNER, wrong)).status).toBe(422);
            expect((await present(OWNER, { ...body, runId: "otra" })).status).toBe(409);
            expect((await present(OWNER, { ...body, contentHash: "b".repeat(64) })).status).toBe(409);
            await db.client.update({ where: { id: CLIENT }, data: { arcaSubmissionEnabled: false } });
            expect((await present(OWNER, body)).status).toBe(409);
            await db.client.update({ where: { id: CLIENT }, data: { arcaSubmissionEnabled: true } });
            expect(await db.arcaFilingRun.count({ where: { action: "BOOK" } })).toBe(0);
        });

        it("una carga común no puede reservar el clic", async () => {
            await start(OWNER);
            expect((await worker({ action: "reserve" })).status).toBe(409);
            expect((await worker({ action: "task" })).body.declaration).toBeNull();
            await worker({ action: "finish", errorCode: "ARCA_PAGE" });
        });

        it("si el período cambia durante la carga, no reserva y la corrida queda sin presentar", async () => {
            expect((await present(OWNER, await loaded())).status).toBe(202);
            const { body: task } = await worker({ action: "task" });
            expect(task.declaration).toMatchObject({ taxesTotal: "0.00", perceptions: { file: null, total: "0.00" } });
            const invoice = await db.invoice.findFirstOrThrow({ where: { periodId: period, category: "PURCHASES" }, select: { id: true } });
            await db.invoice.update({ where: { id: invoice.id }, data: { purchaseCreditConcept: "GOODS" } });
            expect((await worker({ action: "reserve" })).status).toBe(409);
            await db.invoice.update({ where: { id: invoice.id }, data: { purchaseCreditConcept: "SERVICES" } });
            await worker({ action: "finish", errorCode: "ARCA_FILING_CHANGED" });
            expect((await read()).body.run).toMatchObject({ action: "BOOK", status: "FAILED", errorCode: "ARCA_FILING_CHANGED" });
        });

        it("una presentación interrumpida antes del clic permite volver a cargar", async () => {
            expect((await present(OWNER, await loaded())).status).toBe(202);
            await db.arcaFilingRun.updateMany({ where: { status: "RUNNING" }, data: { leaseUntil: new Date(Date.now() - 1000) } });
            expect((await worker({ action: "reserve" })).status).toBe(409);
            expect((await start(OWNER)).status).toBe(202);
            await worker({ action: "finish", errorCode: "ARCA_PAGE" });
        });

        it("reserva una vez, queda «verificar» hasta la confirmación y después nadie la cambia ni la repite", async () => {
            const body = await loaded();
            expect((await present(OWNER, body)).status).toBe(202);
            expect((await worker({ action: "submitted" })).status).toBe(409);
            const reserves = await Promise.all([worker({ action: "reserve" }), worker({ action: "reserve" })]);
            expect(reserves.map((r) => r.status).sort()).toEqual([200, 409]);
            expect((await read()).body.run).toMatchObject({ status: "VERIFY_IN_ARCA", active: true });
            expect((await worker({ action: "submitted" })).status).toBe(200);
            expect((await worker({ action: "submitted" })).status).toBe(200);
            expect((await worker({ action: "progress", stage: "DECLARATION", retry: 0 })).status).toBe(200);
            const all = [...lines(), { label: "Percepciones impositivas", app: "0.00", arca: "5.00", ok: true, money: true }];
            expect((await worker({ action: "finish", lines: all, screenshot: JPEG })).status).toBe(200);
            const { run } = (await read()).body;
            expect(run).toMatchObject({ status: "SUBMITTED", active: false, errorCode: null });
            expect(run.lines.at(-1).ok).toBe(false);
            expect((await start(OWNER)).status).toBe(409);
            expect((await present(OWNER, body)).status).toBe(409);
            const audit = await db.auditLog.findMany({ where: { organizationId: ORG, action: "vat.filing.submit" }, orderBy: { createdAt: "asc" } });
            expect(audit.slice(-4).map((a) => (a.metadata as { status: string }).status)).toEqual(["RUNNING", "VERIFY_IN_ARCA", "SUBMITTED", "SUBMITTED"]);
            expect(JSON.stringify(audit)).not.toContain(CUIT);
            await db.arcaFilingRun.deleteMany({ where: { action: "BOOK" } });
        });

        it("un error después del clic nunca figura como «no presentado»", async () => {
            await present(OWNER, await loaded());
            await worker({ action: "reserve" });
            expect((await worker({ action: "finish", errorCode: "ARCA_TIMEOUT_SUBMIT" })).status).toBe(200);
            expect((await read()).body.run).toMatchObject({ status: "VERIFY_IN_ARCA", active: false, errorCode: "ARCA_TIMEOUT_SUBMIT" });
            expect((await start(OWNER)).status).toBe(409);
            await db.arcaFilingRun.deleteMany({ where: { action: "BOOK" } });
        });
    });

    it("una presentación con el clic reservado bloquea una nueva carga aunque la lease haya vencido", async () => {
        await db.arcaFilingRun.create({ data: { periodId: period, organizationId: ORG, clientId: CLIENT, actorProfileId: OWNER,
            contentHash: "a".repeat(64), action: "BOOK", status: "VERIFY_IN_ARCA", clickReservedAt: new Date(), leaseUntil: new Date(0) } });
        expect((await start(OWNER)).status).toBe(409);
        expect(await db.arcaFilingRun.count({ where: { periodId: period, status: "VERIFY_IN_ARCA" } })).toBe(1);
    });
});
