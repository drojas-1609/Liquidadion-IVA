import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@prisma/client";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
import { GET as PUBLIC_GET, POST as PUBLIC_POST } from "@/app/api/comprobante/route";
import { POST as DERO } from "@/app/api/internal/dero/envios/route";
import { POST as PAY } from "@/app/api/clients/[id]/journal/tax-payment/route";
import { POST as DISPATCH } from "@/app/api/periods/[id]/client-dispatch/route";
import { GET as FILE, POST as ACTION, PUT as VEP } from "@/app/api/periods/[id]/tax-due/route";
import { chartModelAccounts } from "@/lib/accounting/chart-models";
import { receiptAction } from "@/lib/accounting/receipts";
import { today } from "@/lib/client-dispatch";
import { pendingDues, queueDueReminders, registerClosing } from "@/lib/tax-due";

/** Cierre → asiento → VEP → aviso → comprobante del cliente → pago, por sus rutas, en PostgreSQL local y con datos sintéticos. */
const url = process.env.PR17_LOCAL_PG_URL;
const local = url && /@(127\.0\.0\.1|localhost)[:/]/.test(url) ? url : null;
const ORG = "org_due", OTHER = "org_due_b", CLIENT = "clidue000001", PERIOD = "perdue000001", KEY = "ab".repeat(32), CUIT = "20700000010";
const OWNER = "dddddddd-0000-4000-8000-0000000000a1", OPERATOR = "dddddddd-0000-4000-8000-0000000000a2", VIEWER = "dddddddd-0000-4000-8000-0000000000a3", FOREIGN = "dddddddd-0000-4000-8000-0000000000b1";
const D = (v: string) => new Prisma.Decimal(v), scope = { organizationId: ORG, periodId: PERIOD, clientId: CLIENT };

describe.skipIf(!local)("pagos pendientes en PostgreSQL", () => {
    const db = new PrismaClient({ datasources: { db: { url: local ?? "postgresql://x" } } });
    const ctx = { params: Promise.resolve({ id: PERIOD }) };
    const pdf = async (...lines: string[]) => {
        const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), page = doc.addPage();
        lines.forEach((line, i) => page.drawText(line, { x: 40, y: 700 - i * 20, size: 11, font }));
        return Buffer.from(await doc.save());
    };
    const day = (plus: number) => new Date(Date.parse(today()) + plus * 86_400_000).toISOString().slice(0, 10);
    const noon = (plus = 0) => new Date(`${day(plus)}T15:00:00Z`);
    const act = async (as: string, body: object, tax = "IVA") => { H.sub = as; const res = await ACTION(new Request(`http://localhost/x?tax=${tax}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ctx); return { status: res.status, body: await res.json() }; };
    const vep = async (as: string, file: Buffer, dueDate: string) => { H.sub = as; const form = new FormData(); form.append("pdf", new File([new Uint8Array(file)], "vep.pdf")); form.append("dueDate", dueDate); const res = await VEP(new Request("http://localhost/x?tax=IVA", { method: "PUT", body: form }), ctx); return { status: res.status, body: await res.json() }; };
    const dero = async (body: object) => {
        const text = JSON.stringify(body), ts = String(Math.floor(Date.now() / 1000));
        const res = await DERO(new Request("http://localhost/x", { method: "POST", body: text, headers: { "Content-Type": "application/json", "X-Dero-Time": ts, "X-Dero-Signature": createHmac("sha256", Buffer.from(KEY, "hex")).update(`${ts}.${text}`).digest("hex") } }));
        return res.json();
    };
    const upload = async (token: string, data: Buffer) => (await PUBLIC_POST(new Request("http://localhost/x", { method: "POST", headers: { "x-comprobante": token }, body: new Uint8Array(data) }))).status;
    const rows = () => pendingDues(ORG, { id: CLIENT });
    const clean = async () => {
        for (const organizationId of [ORG, OTHER]) {
            const where = { organizationId };
            await db.paymentReceipt.deleteMany({ where }); await db.documentBackup.deleteMany({ where }); await db.journalEntry.deleteMany({ where }); await db.invoice.deleteMany({ where });
            await db.periodLiquidationVersion.deleteMany({ where }); await db.period.deleteMany({ where }); await db.client.deleteMany({ where }); await db.auditLog.deleteMany({ where });
            await db.organization.deleteMany({ where: { id: organizationId } });
        }
        await db.profile.deleteMany({ where: { id: { in: [OWNER, OPERATOR, VIEWER, FOREIGN] } } });
    };

    beforeAll(async () => {
        H.db.current = db;
        vi.stubEnv("DERO_SALES_KEY", KEY);
        vi.stubEnv("DERO_ORG_ID", ORG);
        await clean();
        for (const id of [ORG, OTHER]) await db.organization.create({ data: { id, name: "Sintética" } });
        for (const [id, organizationId, role] of [[OWNER, ORG, "OWNER"], [OPERATOR, ORG, "OPERATOR"], [VIEWER, ORG, "VIEWER"], [FOREIGN, OTHER, "OWNER"]] as const) {
            await db.profile.create({ data: { id, email: `${id}@example.invalid` } });
            await db.membership.create({ data: { profileId: id, organizationId, role, clientScope: "ALL" } });
        }
        await db.client.create({ data: { id: CLIENT, organizationId: ORG, name: "CLIENTE SINTETICO", cuit: CUIT, condition: "Responsable Inscripto" } });
        await db.period.create({ data: { id: PERIOD, organizationId: ORG, clientId: CLIENT, month: 11, year: 2026, status: "CLOSED", closedAt: new Date(), closedById: OWNER } });
        const date = new Date("2026-11-10");
        await db.invoice.create({ data: {
            id: "invdue000001", ...scope, category: "SALES", pointOfSale: 7, number: 1, date, voucherDate: date, voucherCode: 1, counterpartyDocType: 80, counterpartyDocNumber: "20111111112", counterpartyName: "COMPRADOR SINTETICO",
            netAmount: D("2000"), vatAmount: D("420"), totalAmount: D("2420"), taxedNetAmount: D("2000"), totalVatAmount: D("420"), netWithoutVatBreakdownAmount: D("0"), voucherTotalAmount: D("2420"), directComputableVatCreditAmount: D("0"), grossIncomeTaxBaseAmount: D("2000"),
        } });
    }, 60_000);
    afterAll(async () => { vi.unstubAllEnvs(); await clean(); await db.$disconnect(); });

    it("sin plan de cuentas el cierre avisa qué falta; con el plan registra el asiento y aparece el pago pendiente", async () => {
        expect(await registerClosing(scope, OWNER)).toEqual([expect.stringMatching(/^Asiento de IVA sin registrar: El plan de cuentas no tiene asignado/)]);
        expect(await db.taxDue.count({ where: { organizationId: ORG } })).toBe(0);
        await db.chartAccount.createMany({ data: chartModelAccounts("SERVICES").map((a) => ({ organizationId: ORG, clientId: CLIENT, code: a.code, name: a.name, imputable: /^\d\.\d{2}\.\d{2}\.\d{2}$/.test(a.code), role: a.role ?? null })) });
        expect(await registerClosing(scope, OWNER)).toEqual([]);
        expect(await rows()).toEqual([expect.objectContaining({ tax: "IVA", period: "11/2026", pending: "420.00", hasVep: false, uploads: [], last: null })]);
        // Cerrar de nuevo conserva el número del asiento.
        expect(await registerClosing(scope, OWNER)).toEqual([]);
        expect(await db.journalEntry.count({ where: { organizationId: ORG } })).toBe(1);
        expect(await pendingDues(OTHER, {})).toEqual([]);
    });

    it("un asiento modificado a mano no se reemplaza", async () => {
        const { number } = await db.journalEntry.findFirstOrThrow({ where: { organizationId: ORG } });
        const mark = await db.auditLog.create({ data: { organizationId: ORG, actorProfileId: OWNER, action: "journal.entry_update", targetType: "Client", targetId: CLIENT, metadata: { kind: "VAT_POSITION", number, lines: 2 } } });
        expect(await registerClosing(scope, OWNER)).toEqual([expect.stringMatching(/se modificó a mano y no se reemplazó/)]);
        await db.auditLog.delete({ where: { id: mark.id } });
    });

    it("el VEP exige permiso, fecha y el CUIT del cliente, y avisa si el importe no es el saldo", async () => {
        const good = await pdf(`CUIT CONTRIBUYENTE: ${CUIT}`, "IMPORTE TOTAL: 420,00");
        expect((await vep(VIEWER, good, day(2))).status).toBe(403);
        expect((await vep(FOREIGN, good, day(2))).status).toBe(404);
        expect((await vep(OPERATOR, good, "2026-02-31")).status).toBe(422);
        expect((await vep(OPERATOR, Buffer.from("no es pdf"), day(2))).status).toBe(422);
        expect((await vep(OPERATOR, await pdf("CUIT CONTRIBUYENTE: 20111111112"), day(2))).status).toBe(422);
        expect((await vep(OPERATOR, await pdf("IMPORTE TOTAL: 400,00"), day(2))).body.warning).toMatch(/\$400,00 y el saldo es \$420,00/);
        expect(await vep(OPERATOR, good, day(2))).toEqual({ status: 200, body: { warning: null } });
        expect((await rows())[0]).toMatchObject({ hasVep: true, dueDate: day(2) });
    });

    it("el VEP sale con confirmación, adjunto y enlace firmado, sin chocar con otros avisos", async () => {
        expect((await act(OPERATOR, { action: "notice", kind: "VEP" })).status).toBe(403);
        const { body: draft } = await act(OWNER, { action: "notice", kind: "VEP" });
        expect(draft).toMatchObject({ fileName: "VEP-IVA-202611.pdf", message: expect.stringContaining("[Botón «Subir comprobante»]") });
        expect(draft.message).toMatch(/\$420,00, con vencimiento el [\s\S]* respondé este mensaje con el comprobante adjunto o subilo desde acá/);
        expect(await db.clientDispatch.count({ where: { organizationId: ORG } })).toBe(0);
        expect((await act(OWNER, { action: "notice", kind: "VEP", digest: "otro" })).status).toBe(409);
        expect((await act(OWNER, { action: "notice", kind: "VEP", digest: draft.digest })).status).toBe(200);
        expect((await act(OWNER, { action: "notice", kind: "VEP", digest: draft.digest })).status).toBe(409);
        const { dispatch } = await dero({ action: "next" });
        expect(dispatch.message).toMatch(/Subir comprobante: https:\/\/derocompanygestion\.netlify\.app\/comprobante#\S+/);
        expect(createHash("sha256").update(Buffer.from(dispatch.content, "base64")).digest("hex")).toBe(dispatch.sha256);
        await dero({ action: "take", id: dispatch.id });
        await dero({ action: "result", id: dispatch.id, results: [{ channel: "mail", ok: true, detail: "x" }], done: true });
        expect((await rows())[0].last).toMatchObject({ kind: "VEP", status: "DONE", ok: true });
    });

    it("el recordatorio automático sale una vez, en horario, cerca del vencimiento y no el mismo día que otro aviso", async () => {
        expect(await queueDueReminders(ORG, noon())).toBe(0);
        await db.clientDispatch.updateMany({ where: { organizationId: ORG }, data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
        expect(await queueDueReminders(ORG, new Date(`${day(0)}T08:00:00Z`))).toBe(0);
        expect(await queueDueReminders(ORG, noon(-3))).toBe(0);
        expect(await queueDueReminders(ORG, noon(3))).toBe(0);
        expect(await queueDueReminders(OTHER, noon())).toBe(0);
        expect(await Promise.all([queueDueReminders(ORG, noon()), queueDueReminders(ORG, noon())]).then((n) => n[0] + n[1])).toBe(1);
        expect(await queueDueReminders(ORG, noon())).toBe(0);
        expect(await db.clientDispatch.findFirst({ where: { organizationId: ORG, kind: "REMINDER" } })).toMatchObject({ message: expect.stringContaining("todavía no recibimos el comprobante"), fileName: "VEP-IVA-202611.pdf" });
    });

    it("el cliente sube su comprobante con el enlace; frena el recordatorio y espera la revisión", async () => {
        const { dispatch } = await dero({ action: "next" });
        const token = /comprobante#(\S+)/.exec(dispatch.message)![1];
        const info = async (value: string) => { const res = await PUBLIC_GET(new Request("http://localhost/x", { headers: { "x-comprobante": value } })); return { status: res.status, body: await res.json() }; };
        expect(await info(token)).toEqual({ status: 200, body: { tax: "IVA", period: "11/2026", open: true } });
        expect((await info(token.slice(0, -3) + "AAA")).status).toBe(404);
        expect(await upload("x", await pdf("a"))).toBe(404);
        expect(await upload(token, Buffer.from("<html>"))).toBe(422);
        const photo = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#fff" } }).jpeg().toBuffer();
        expect([await upload(token, photo), await upload(token, photo)]).toEqual([201, 201]);
        const [{ uploads }] = await rows();
        expect(uploads).toHaveLength(1);
        await db.taxDue.updateMany({ where: { organizationId: ORG }, data: { remindedAt: null } });
        await db.clientDispatch.deleteMany({ where: { organizationId: ORG } });
        expect(await queueDueReminders(ORG, noon())).toBe(0);
        H.sub = FOREIGN;
        expect((await FILE(new Request(`http://localhost/x?tax=IVA&upload=${uploads[0].id}`), ctx)).status).toBe(404);
        expect((await act(VIEWER, { action: "discard", upload: uploads[0].id })).status).toBe(403);
        expect((await act(OPERATOR, { action: "discard", upload: uploads[0].id })).status).toBe(200);
        expect((await rows())[0].uploads).toEqual([]);
        for (let i = 0; i < 5; i++) expect(await upload(token, await pdf(`archivo ${i}`))).toBe(201);
        expect(await upload(token, await pdf("archivo 6"))).toBe(409);
    });

    it("registrar el pago con el archivo del cliente cierra el pendiente y el enlace", async () => {
        const [row] = await rows();
        H.sub = OPERATOR;
        const res = await FILE(new Request(`http://localhost/x?tax=IVA&upload=${row.uploads[0].id}`), ctx);
        expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
        const file = Buffer.from(await res.arrayBuffer()).toString("base64");
        const obligation = await db.journalEntry.findFirstOrThrow({ where: { organizationId: ORG, kind: "VAT_POSITION" } });
        const account = await db.chartAccount.findFirstOrThrow({ where: { organizationId: ORG, imputable: true, code: { startsWith: "1.01." } } });
        const pay = (amount: string, reference: string, content = file) => receiptAction({ organizationId: ORG, clientId: CLIENT, profileId: OWNER }, { operation: "registerReceipt", pdf: content, obligationId: obligation.id, date: "2026-12-18", amount, reference, accountId: account.id, confirmed: true });
        await pay("100.00", "VEP0001");
        const [partial] = await rows();
        expect(partial.pending).toBe("320.00");
        expect(partial.uploads.map((u) => u.id)).not.toContain(row.uploads[0].id);
        await pay("320.00", "VEP0002", (await pdf("otro")).toString("base64"));
        expect(await rows()).toEqual([]);
        const due = await db.taxDue.findFirstOrThrow({ where: { organizationId: ORG } });
        const mac = createHmac("sha256", Buffer.from(KEY, "hex")).update(`comprobante:${due.id}`).digest("base64url");
        expect((await (await PUBLIC_GET(new Request("http://localhost/x", { headers: { "x-comprobante": `${due.id}.${mac}` } }))).json()).open).toBe(false);
        expect(await upload(`${due.id}.${mac}`, await pdf("tarde"))).toBe(409);
        expect((await act(OWNER, { action: "notice", kind: "REMINDER" })).status).toBe(409);
    });

    it("con intereses, sin comprobante, con foto o ya contabilizado: siempre descuenta la deuda y nunca repite el asiento", async () => {
        const scope = { organizationId: ORG, clientId: CLIENT }, actor = { ...scope, profileId: OWNER };
        const reset = async () => { await db.paymentReceipt.deleteMany({ where: scope }); await db.journalEntry.deleteMany({ where: { ...scope, kind: "TAX_PAYMENT" } }); };
        const { id: obligationId } = await db.journalEntry.findFirstOrThrow({ where: { ...scope, kind: "VAT_POSITION" } });
        const { id: accountId } = await db.chartAccount.findFirstOrThrow({ where: { ...scope, role: "WALLET" } });
        const base = { obligationId, date: "2026-12-22", amount: "420,00", reference: "VEP0100", accountId, confirmed: true };
        const act = (operation: string, extra: object = {}) => receiptAction(actor, { operation, ...base, ...extra });
        const post = async (body: object) => { H.sub = OWNER; const res = await PAY(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: CLIENT }) }); return { status: res.status, body: await res.json() }; };
        await reset();

        // Sin comprobante, con intereses e impuesto a los débitos.
        await expect(act("registerReceipt", { confirmed: false })).rejects.toThrow(/Confirmá/);
        await expect(act("registerReceipt", { amount: "421" })).rejects.toThrow(/supera el saldo/);
        await expect(act("registerReceipt", { interest: "-1" })).rejects.toThrow(/Importe inválido/);
        await act("registerReceipt", { interest: "10,00", idcb: "2,58" });
        expect(await rows()).toEqual([]);
        const entry = await db.journalEntry.findFirstOrThrow({ where: { ...scope, kind: "TAX_PAYMENT" }, include: { lines: { include: { account: true } }, receipt: true } });
        expect(entry.receipt).toMatchObject({ backupId: null });
        expect(entry.receipt!.amount.toFixed(2)).toBe("420.00");
        expect(entry.lines.find((l) => l.accountId === accountId)!.credit.toFixed(2)).toBe("432.58");
        expect(entry.lines.find((l) => l.account.role === "TAX_INTEREST")!.debit.toFixed(2)).toBe("10.00");
        await expect(act("registerReceipt", { reference: "VEP0101" })).rejects.toThrow(/supera el saldo/);

        // El formulario suelto no deja pagar un saldo que está en la lista.
        await reset();
        const loose = { tax: "VAT", date: "2026-12-22", capital: "420", interest: "", idcb: "", paymentAccountId: accountId, reference: "" };
        expect(await post(loose)).toMatchObject({ status: 422, body: { error: { message: expect.stringMatching(/Registrar pago/) } } });

        // Asiento cargado antes sin vincular: se detecta, exige elegir y no genera otro.
        expect((await post({ ...loose, capital: "419" })).status).toBe(200);
        const { id: postedId, number } = await db.journalEntry.findFirstOrThrow({ where: { ...scope, kind: "TAX_PAYMENT" } });
        expect(await act("findMovement", { amount: "419" })).toMatchObject({ posted: [{ id: postedId, number, date: "2026-12-22" }] });
        await expect(act("registerReceipt", { amount: "419" })).rejects.toThrow(/Ya hay un asiento/);
        const photo = (await sharp({ create: { width: 50, height: 40, channels: 3, background: "#eee" } }).jpeg().toBuffer()).toString("base64");
        expect(await act("previewReceipt", { pdf: photo, text: "Fecha de pago: 22/12/2026 Importe total $ 419,00 VEP 55667788" })).toMatchObject({ image: true, date: "2026-12-22", amount: "419.00", reference: "55667788" });
        await expect(act("previewReceipt", { pdf: photo, text: "Pago rechazado" })).rejects.toThrow(/no fue realizado/);
        await expect(act("previewReceipt", { pdf: Buffer.from("<html>").toString("base64") })).rejects.toThrow(/PDF o una foto/);
        expect(await act("registerReceipt", { amount: "419", pdf: photo, postedId })).toEqual({ number, linked: true });
        expect(await db.journalEntry.count({ where: { ...scope, kind: "TAX_PAYMENT" } })).toBe(1);
        expect((await rows())[0].pending).toBe("1.00");
        await expect(act("registerReceipt", { amount: "1", reference: "VEP0102", pdf: photo })).rejects.toThrow(/ya fue registrado/);
        await reset();
    });

    it("marcarla como pagada la saca de la lista y del recordatorio; reabrir y cerrar la vuelve a mostrar", async () => {
        await db.paymentReceipt.deleteMany({ where: { organizationId: ORG } });
        await db.journalEntry.deleteMany({ where: { organizationId: ORG, kind: "TAX_PAYMENT" } });
        expect((await act(OPERATOR, { action: "settle" })).status).toBe(403);
        expect((await act(OWNER, { action: "settle" })).status).toBe(200);
        expect(await rows()).toEqual([]);
        await db.period.update({ where: { id: PERIOD }, data: { status: "OPEN", closedAt: null, closedById: null } });
        expect(await rows()).toEqual([]);
        await db.period.update({ where: { id: PERIOD }, data: { status: "CLOSED", closedAt: new Date(), closedById: OWNER } });
        expect(await registerClosing(scope, OWNER)).toEqual([]);
        expect(await rows()).toHaveLength(1);
        const audit = await db.auditLog.findMany({ where: { organizationId: ORG, action: "tax.due.update" } });
        expect(new Set(audit.map((a) => (a.metadata as { change: string }).change))).toEqual(new Set(["vep", "discard", "settled"]));
    });

    it("IVA presentado a mano: el aviso adjunta los PDF subidos y toma los saldos del cierre", async () => {
        const send = async (...files: Buffer[]) => { H.sub = OWNER; const form = new FormData(); files.forEach((f) => form.append("pdf", new File([new Uint8Array(f)], "x.pdf"))); const res = await DISPATCH(new Request("http://localhost/x?tax=IVA", { method: "POST", body: form }), ctx); return { status: res.status, body: await res.json() }; };
        const acuse = await pdf("Acuse sintético");
        expect((await send(acuse)).status).toBe(422);
        await db.periodLiquidationVersion.create({ data: { organizationId: ORG, periodId: PERIOD, version: 1, closedAt: new Date(), closedById: OWNER, engineVersion: "test", contentHash: "c".repeat(64), summary: { filing: { values: { "IVA a pagar": "420.00", "IVA técnico a favor": "0.00", "IVA libre": "0.00" } } } } });
        expect(await send(acuse, await pdf("Formulario sintético"))).toMatchObject({ status: 200, body: { attached: ["Los 2 PDF que elegiste"], message: expect.stringContaining("$420,00") } });
        expect((await send(Buffer.from("no es pdf"))).status).toBe(422);
        expect((await send(...Array(6).fill(acuse))).status).toBe(422);
    });
});
