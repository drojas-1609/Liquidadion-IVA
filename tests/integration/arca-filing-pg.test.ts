import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHash, createHmac, randomUUID } from "node:crypto";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));

import { POST as PREVIEW } from "@/app/api/periods/[id]/libro-iva-import/preview/route";
import { POST as CONFIRM } from "@/app/api/periods/[id]/libro-iva-import/confirm/route";
import { GET, POST, PATCH } from "@/app/api/periods/[id]/arca-filing/route";
import { DELETE as UNDISPATCH, GET as DISPATCHED, POST as DISPATCH } from "@/app/api/periods/[id]/client-dispatch/route";
import { POST as DERO } from "@/app/api/internal/dero/envios/route";
import { PDFDocument } from "pdf-lib";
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
        H.sub = OPERATOR;
        expect((await PATCH(req("/x", { enabled: true }), ctx(period))).status).toBe(403);
        H.sub = OWNER;
        expect((await PATCH(req("/x", { enabled: true }), ctx(period))).status).toBe(200);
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
        expect((await start(OWNER)).status).toBe(202);
        await worker({ action: "finish", lines: lines("304.05"), screenshot: JPEG });
        const { run } = (await read()).body;
        expect([run.status, run.lines[3].ok]).toEqual(["DIFFERENCES", false]);
    });

    it("guarda el motivo con que ARCA rechazó un archivo, y no admite texto en un renglón que coincide", async () => {
        await start(OWNER);
        const rejected = { label: "IVA_SIMPLE_DEBITO_FISCAL.csv", app: "Enviado", arca: "Archivo inválido Fila 2 - Campo 6", ok: false };
        expect((await worker({ action: "finish", lines: [{ ...rejected, ok: true }], screenshot: JPEG })).status).toBe(400);
        expect((await worker({ action: "finish", lines: [...lines().slice(0, 2), rejected], screenshot: JPEG })).status).toBe(200);
        const { run } = (await read()).body;
        expect([run.status, run.lines[2]]).toEqual(["DIFFERENCES", rejected]);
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
            info: [{ name: "LIBRO_IVA_DIGITAL_VENTAS_TURIVA_CBTE.txt", records: 1 }], emptyPurchases: 0, creditProrationMode: "NONE", adjustments: [], creditArt91Applied: 0, proration: null,
        });
        expect(plan.salesTurIva?.records).toBe(1);
        expect(plan.expected.credit).toBe("242.00");
    });
    describe("presentación completa confirmada", () => {
        const present = async (as: string, body: unknown) => { H.sub = as; const res = await POST(req("/x", body), ctx(period)); return { status: res.status, body: await res.json() }; };
        const confirmation = async () => {
            await start(OWNER);
            await worker({ action: "finish", lines: lines(), screenshot: JPEG });
            return { submit: "IVA", confirmed: true, contentHash: (await read()).body.run.contentHash as string };
        };
        const reserve = (target: string, compared: unknown = lines()) => worker({ action: "reserve", target, lines: compared });
        const submitted = (target: string) => worker({ action: "submitted", target });
        const row = (label: string, amount: string, arca = amount) => ({ label, app: amount, arca, ok: true, money: true });
        // Débito 210, crédito 304,04, sin retenciones, percepciones ni saldos anteriores: queda 94,04 de saldo técnico a favor.
        const declared = (technical = "94.04") => [...lines(), row("Retenciones", "0.00"), row("Percepciones impositivas", "0.00"),
            row("Débito fiscal de la declaración", "210.00"), row("Crédito fiscal de la declaración", "304.04"), row("Saldo técnico anterior", "0.00"), row("Reducción del saldo técnico (Ley 27.618, art. 12)", "0.00"), row("Saldo técnico a favor de ARCA", "0.00"),
            row("Saldo técnico a favor del contribuyente", "94.04", technical), row("Libre disponibilidad anterior", "0.00"), row("Retenciones y percepciones del período", "0.00"),
            row("Saldo de impuesto a favor de ARCA", "0.00"), row("Libre disponibilidad a favor", "0.00")];
        const clean = () => db.arcaFilingRun.deleteMany({ where: { action: { not: "LOAD" } } });
        const change = async (purchaseCreditConcept: "GOODS" | "SERVICES") => { await db.invoice.updateMany({ where: { periodId: period, category: "PURCHASES" }, data: { purchaseCreditConcept } }); };

        it("exige rol, confirmación completa, habilitación del cliente y el período sin cambios", async () => {
            const body = await confirmation();
            expect((await present(OPERATOR, body)).status).toBe(403);
            expect((await present(FOREIGN, body)).status).toBe(404);
            for (const wrong of [{ ...body, confirmed: false }, { ...body, submit: "BOOK" }, { ...body, contentHash: "" }, {}, "x"]) expect((await present(OWNER, wrong)).status).toBe(422);
            expect((await present(OWNER, { ...body, contentHash: "b".repeat(64) })).status).toBe(409);
            await db.client.update({ where: { id: CLIENT }, data: { arcaSubmissionEnabled: false } });
            expect((await present(OWNER, body)).status).toBe(409);
            await db.client.update({ where: { id: CLIENT }, data: { arcaSubmissionEnabled: true } });
            expect(await db.arcaFilingRun.count({ where: { action: "BOOK" } })).toBe(0);
        });

        it("una carga común no puede reservar ningún clic", async () => {
            await start(OWNER);
            for (const target of ["BOOK", "F2051"]) expect((await reserve(target)).status).toBe(409);
            expect((await worker({ action: "task" })).body.declaration).toBeNull();
            await worker({ action: "finish", errorCode: "ARCA_PAGE" });
        });

        it("el servidor no reserva si falta un control, difiere un centavo, el importe no es el de la app o el período cambió", async () => {
            expect((await present(OWNER, await confirmation())).status).toBe(202);
            const stale = lines().map((l) => l.label === "Total del Débito Fiscal" ? { ...l, app: "211.00", arca: "211.00" } : l);
            for (const wrong of [lines("304.05"), lines().slice(1), stale]) expect((await reserve("BOOK", wrong)).status).toBe(409);
            expect((await reserve("OTRO")).status).toBe(400);
            await change("GOODS");
            expect((await reserve("BOOK")).status).toBe(409);
            await change("SERVICES");
            await worker({ action: "finish", errorCode: "ARCA_FILING_CHANGED" });
            expect((await read()).body.run).toMatchObject({ action: "BOOK", status: "FAILED", declaration: null });
        });

        it("una presentación interrumpida antes del clic permite volver a empezar", async () => {
            expect((await present(OWNER, await confirmation())).status).toBe(202);
            await db.arcaFilingRun.updateMany({ where: { status: "RUNNING" }, data: { leaseUntil: new Date(Date.now() - 1000) } });
            expect((await reserve("BOOK")).status).toBe(409);
            expect((await start(OWNER)).status).toBe(202);
            await worker({ action: "finish", errorCode: "ARCA_PAGE" });
        });

        it("reserva y confirma el Libro y la declaración una sola vez cada uno, en ese orden", async () => {
            const body = await confirmation();
            expect((await present(OWNER, body)).status).toBe(202);
            expect((await submitted("BOOK")).status).toBe(409);
            expect((await reserve("F2051", declared())).status).toBe(409);
            expect((await Promise.all([reserve("BOOK"), reserve("BOOK")])).map((r) => r.status).sort()).toEqual([200, 409]);
            expect((await read()).body.run).toMatchObject({ status: "VERIFY_IN_ARCA", active: true, declaration: null, lines: lines() });
            // Sin la confirmación del Libro no se presenta la declaración.
            expect((await reserve("F2051", declared())).status).toBe(409);
            expect((await submitted("BOOK")).status).toBe(200);
            expect((await submitted("BOOK")).status).toBe(200);
            expect((await submitted("F2051")).status).toBe(409);
            for (const wrong of [lines(), declared("94.05")]) expect((await reserve("F2051", wrong)).status).toBe(409);
            expect((await Promise.all([reserve("F2051", declared()), reserve("F2051", declared())])).map((r) => r.status).sort()).toEqual([200, 409]);
            expect((await read()).body.run).toMatchObject({ status: "SUBMITTED", declaration: "VERIFY_IN_ARCA" });
            const pdf = (text: string) => Buffer.from(`%PDF-1.4 ${text}`).toString("base64");
            const receipt = (kind: string, content = pdf(kind)) => worker({ action: "receipt", kind, content, transaction: "900000001" });
            const query = async (search: string, as = OWNER) => { H.sub = as; return GET(new Request(`http://localhost/x?${search}`), ctx(period)); };
            // Sin la declaración confirmada no se guarda su acuse.
            expect((await receipt("FORM")).status).toBe(409);
            expect((await submitted("F2051")).status).toBe(200);
            for (const wrong of [await receipt("OTRO"), await receipt("FORM", Buffer.from("no es un PDF").toString("base64"))]) expect(wrong.status).toBe(400);
            for (const kind of ["BOOK", "F2051", "FORM", "FORM"]) expect((await receipt(kind)).status).toBe(200);
            expect((await read()).body.run.receipts.map((r: { kind: string }) => r.kind)).toEqual(["BOOK", "F2051", "FORM"]);
            const downloaded = await query("receipt=FORM");
            expect(downloaded.headers.get("Content-Disposition")).toContain("formulario-2051-202703.pdf");
            const bytes = Buffer.from(await downloaded.arrayBuffer());
            expect(bytes.toString()).toBe("%PDF-1.4 FORM");
            expect((await query("receipt=OTRO")).status).toBe(404);
            for (const search of ["receipt=FORM", "declared=1"]) expect((await query(search, FOREIGN)).status).toBe(404);
            expect(await (await query("declared=1")).json()).toEqual({ declared: {
                sha256: createHash("sha256").update(bytes).digest("hex"), values: { "IVA a pagar": "0.00", "IVA libre": "0.00", "IVA técnico a favor": "94.04" },
            } });
            expect((await worker({ action: "finish", lines: declared(), screenshot: JPEG })).status).toBe(200);
            expect((await read()).body.run).toMatchObject({ action: "BOOK", status: "SUBMITTED", active: false, errorCode: null, declaration: "SUBMITTED", lines: declared() });
            expect((await start(OWNER)).status).toBe(409);
            expect((await present(OWNER, body)).status).toBe(409);
            // Volver a bajar los comprobantes: abre la corrida presentada, que nunca puede reservar un clic.
            expect((await present(OPERATOR, { receipts: true })).status).toBe(403);
            const again = await present(OWNER, { receipts: true });
            expect([again.status, again.body.run.active, again.body.run.declaration]).toEqual([202, true, "SUBMITTED"]);
            expect((await present(OWNER, { receipts: true })).status).toBe(409);
            const receiptsTask = (await worker({ action: "task" })).body;
            expect(receiptsTask).toMatchObject({ receipts: true, cuit: CUIT, year: 2027, month: 3 });
            expect(receiptsTask.saved.sort()).toEqual(["BOOK", "F2051", "FORM"]);
            expect(receiptsTask).not.toHaveProperty("sales");
            for (const target of ["BOOK", "F2051"]) expect((await reserve(target, declared())).status).toBe(409);
            expect((await receipt("F2051")).status).toBe(200);
            expect((await worker({ action: "release" })).status).toBe(200);
            expect((await worker({ action: "release" })).status).toBe(409);
            expect((await receipt("F2051")).status).toBe(409);
            expect((await read()).body.run).toMatchObject({ status: "SUBMITTED", active: false, errorCode: null, declaration: "SUBMITTED", lines: declared() });
            status = 500;
            expect((await present(OWNER, { receipts: true })).status).toBe(409);
            expect((await read()).body.run).toMatchObject({ active: false, declaration: "SUBMITTED" });
            status = 202;
            // Aviso al cliente: se arma con lo presentado, lo retira Dero Gestión por el canal firmado e informa el resultado.
            const KEY = "cd".repeat(32);
            vi.stubEnv("DERO_SALES_KEY", KEY);
            vi.stubEnv("DERO_ORG_ID", ORG);
            const page = async () => { const doc = await PDFDocument.create(); doc.addPage(); return Buffer.from(await doc.save()); };
            for (const kind of ["F2051", "FORM"]) await db.arcaFilingReceipt.update({ where: { periodId_organizationId_kind: { periodId: period, organizationId: ORG, kind } }, data: { content: await page() } });
            await db.arcaFilingReceipt.deleteMany({ where: { periodId: period, kind: "BOOK" } });
            const send = async (search = "", as = OWNER) => { H.sub = as; const res = await DISPATCH(new Request(`http://localhost/x?tax=IVA${search}`, { method: "POST" }), ctx(period)); return { status: res.status, body: await res.json() }; };
            const dero = async (body: object, key = KEY) => {
                const text = JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
                const res = await DERO(new Request("http://localhost/x", { method: "POST", body: text, headers: { "Content-Type": "application/json", "X-Dero-Time": ts, "X-Dero-Signature": createHmac("sha256", Buffer.from(key, "hex")).update(`${ts}.${text}`).digest("hex") } }));
                return { status: res.status, body: await res.json() };
            };
            expect((await send("", OPERATOR)).status).toBe(403);
            expect((await send("", FOREIGN)).status).toBe(404);
            const seen = (await send()).body;
            expect(seen).toMatchObject({ attached: ["Acuse de la declaración", "Formulario de la declaración (F.2051)"], missing: ["Acuse del Libro IVA", "Formulario del Libro IVA (F.2083)"] });
            expect(seen.message).toMatch(/^Hola Cliente Sintetico:\n\nTe informamos que presentamos la declaración jurada de IVA de 03\/2027\. /);
            expect(await db.clientDispatch.count()).toBe(0);
            expect((await send("&digest=otro")).status).toBe(409);
            expect((await send(`&digest=${seen.digest}`)).body.last.status).toBe("PENDING");
            expect((await send(`&digest=${seen.digest}`)).status).toBe(409);
            expect((await dero({ action: "next" }, "ef".repeat(32))).status).toBe(401);
            const job = (await dero({ action: "next" })).body.dispatch;
            expect(job).toMatchObject({ cuit: CUIT, tax: "IVA", message: seen.message, fileName: "IVA-202703-comprobantes.pdf" });
            const joined = Buffer.from(job.content, "base64");
            expect(createHash("sha256").update(joined).digest("hex")).toBe(job.sha256);
            expect((await PDFDocument.load(joined)).getPageCount()).toBe(2);
            // Cancelado antes de retirarlo: Dero Gestión no debe enviarlo.
            H.sub = OWNER;
            expect((await UNDISPATCH(new Request("http://localhost/x?tax=IVA", { method: "DELETE" }), ctx(period))).status).toBe(200);
            expect((await dero({ action: "take", id: job.id })).body).toEqual({ ok: false });
            expect((await dero({ action: "next" })).body).toEqual({ dispatch: null });
            await send(`&digest=${seen.digest}`);
            const { id } = (await dero({ action: "next" })).body.dispatch;
            for (let i = 0; i < 2; i++) expect((await dero({ action: "take", id })).body).toEqual({ ok: true });
            expect((await UNDISPATCH(new Request("http://localhost/x?tax=IVA", { method: "DELETE" }), ctx(period))).status).toBe(409);
            const results = [{ channel: "mail", ok: true, detail: "cliente@example.invalid" }, { channel: "whatsapp", ok: false, detail: "sin WhatsApp" }];
            expect((await dero({ action: "result", id, results: [{ channel: "fax", ok: true, detail: "" }], done: true })).status).toBe(400);
            expect((await dero({ action: "result", id, results: results.slice(0, 1), done: false })).body).toEqual({ ok: true });
            expect((await dero({ action: "result", id, results, done: true })).body).toEqual({ ok: true });
            H.sub = OPERATOR;
            expect((await (await DISPATCHED(new Request("http://localhost/x?tax=IVA"), ctx(period))).json())).toMatchObject({ enabled: true, last: { status: "DONE", results } });
            expect((await send(`&digest=${seen.digest}`)).status).toBe(409);
            expect((await send(`&digest=${seen.digest}&again=1`)).status).toBe(202);
            vi.stubEnv("DERO_ORG_ID", OTHER);
            expect((await dero({ action: "next" })).body).toEqual({ dispatch: null });
            // IIBB: el PDF tiene que ser del cliente y del período.
            H.sub = OWNER;
            expect((await DISPATCH(new Request("http://localhost/x?tax=IIBB", { method: "POST", body: "no es un PDF" }), ctx(period))).status).toBe(422);
            const audit = await db.auditLog.findMany({ where: { organizationId: ORG, action: "vat.filing.submit" }, orderBy: { createdAt: "asc" } });
            expect(audit.slice(-6).map((a) => { const m = a.metadata as { status: string; target?: string }; return `${m.target ?? ""} ${m.status}`; }))
                .toEqual(["BOOK RUNNING", "BOOK VERIFY_IN_ARCA", "BOOK SUBMITTED", "F2051 VERIFY_IN_ARCA", "F2051 SUBMITTED", "BOOK SUBMITTED"]);
            expect(JSON.stringify(audit)).not.toContain(CUIT);
            await clean();
        });

        it("con el Libro presentado y la declaración distinta, queda el detalle y la declaración sin presentar", async () => {
            await present(OWNER, await confirmation());
            await reserve("BOOK");
            await submitted("BOOK");
            expect((await worker({ action: "finish", lines: declared("90.00"), screenshot: JPEG })).status).toBe(200);
            const { run } = (await read()).body;
            expect(run).toMatchObject({ status: "SUBMITTED", declaration: null, errorCode: null });
            expect(run.lines.filter((l: { ok: boolean }) => !l.ok)).toHaveLength(1);
            await clean();
        });

        it("retoma la declaración en borrador y la presenta una sola vez", async () => {
            const body = await confirmation();
            const resume = async (as = OWNER) => present(as, { submit: "F2051", confirmed: true, contentHash: (await read()).body.run.contentHash });
            const own = declared().slice(4);
            expect((await resume()).status).toBe(409);
            await present(OWNER, body);
            await reserve("BOOK");
            // Con el Libro sin confirmar no se retoma; con la corrida del Libro viva, tampoco.
            expect((await resume()).status).toBe(409);
            await submitted("BOOK");
            expect((await resume()).status).toBe(409);
            await worker({ action: "finish", errorCode: "ARCA_TIMEOUT_DECLARATION" });
            expect((await read()).body.run).toMatchObject({ status: "SUBMITTED", declaration: null, errorCode: "ARCA_TIMEOUT_DECLARATION" });
            expect((await start(OWNER)).status).toBe(409);
            expect((await present(OWNER, body)).status).toBe(409);
            expect((await resume(OPERATOR)).status).toBe(403);

            expect((await resume()).status).toBe(202);
            expect((await worker({ action: "task" })).body).toMatchObject({ resume: true, declaration: { taxesTotal: "0.00" } });
            expect((await reserve("BOOK")).status).toBe(409);
            expect((await read()).body.run).toMatchObject({ status: "SUBMITTED", active: true, declaration: "RUNNING" });
            await worker({ action: "finish", lines: declared("94.05").slice(4), screenshot: JPEG });
            const differs = (await read()).body.run;
            expect(differs).toMatchObject({ status: "SUBMITTED", active: false, declaration: "DIFFERENCES" });
            expect(differs.screenshotId).not.toBe(differs.id);

            expect((await resume()).status).toBe(202);
            for (const wrong of [own.slice(1), declared("94.05").slice(4)]) expect((await reserve("F2051", wrong)).status).toBe(409);
            expect((await Promise.all([reserve("F2051", own), reserve("F2051", own)])).map((r) => r.status).sort()).toEqual([200, 409]);
            expect((await submitted("BOOK")).status).toBe(409);
            expect((await submitted("F2051")).status).toBe(200);
            await worker({ action: "finish", lines: own, screenshot: JPEG });
            expect((await read()).body.run).toMatchObject({ action: "BOOK", status: "SUBMITTED", active: false, declaration: "SUBMITTED", lines: own });
            expect((await resume()).status).toBe(409);
            const loads = await db.auditLog.findMany({ where: { organizationId: ORG, action: "vat.filing.submit" }, orderBy: { createdAt: "desc" }, take: 4 });
            expect(loads.map((a) => { const m = a.metadata as { status: string; target: string }; return `${m.target} ${m.status}`; })).toEqual(["F2051 SUBMITTED", "F2051 SUBMITTED", "F2051 VERIFY_IN_ARCA", "F2051 RUNNING"]);
            await clean();
        });

        it("un error después de un clic nunca figura como «no presentado»", async () => {
            await present(OWNER, await confirmation());
            await reserve("BOOK");
            expect((await worker({ action: "finish", errorCode: "ARCA_TIMEOUT_SUBMIT" })).status).toBe(200);
            expect((await read()).body.run).toMatchObject({ status: "VERIFY_IN_ARCA", active: false, errorCode: "ARCA_TIMEOUT_SUBMIT", declaration: null });
            expect((await start(OWNER)).status).toBe(409);
            // Sólo se destraba cuando alguien con permiso verificó en ARCA; queda auditado y vuelve a pedir confirmación.
            expect((await present(OPERATOR, { notSubmitted: true })).status).toBe(403);
            expect((await present(OWNER, { notSubmitted: true })).body.run).toMatchObject({ status: "FAILED", errorCode: "NOT_SUBMITTED" });
            expect((await present(OWNER, { notSubmitted: true })).status).toBe(409);
            await present(OWNER, await confirmation());
            expect((await present(OWNER, { notSubmitted: true })).status).toBe(409);
            await reserve("BOOK");
            expect((await present(OWNER, { notSubmitted: true })).status).toBe(409);
            await clean();
            await present(OWNER, await confirmation());
            await reserve("BOOK");
            await submitted("BOOK");
            await reserve("F2051", declared());
            await worker({ action: "finish", errorCode: "ARCA_TIMEOUT_DECLARE" });
            expect((await read()).body.run).toMatchObject({ status: "SUBMITTED", declaration: "VERIFY_IN_ARCA", lines: declared() });
            await clean();
        });
    });

    it("una presentación con el clic reservado bloquea una nueva carga aunque la lease haya vencido", async () => {
        await db.arcaFilingRun.create({ data: { periodId: period, organizationId: ORG, clientId: CLIENT, actorProfileId: OWNER,
            contentHash: "a".repeat(64), action: "BOOK", status: "VERIFY_IN_ARCA", clickReservedAt: new Date(), leaseUntil: new Date(0) } });
        expect((await start(OWNER)).status).toBe(409);
        expect(await db.arcaFilingRun.count({ where: { periodId: period, status: "VERIFY_IN_ARCA" } })).toBe(1);
    });
});
