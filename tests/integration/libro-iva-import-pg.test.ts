import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

// Sólo se simulan las credenciales de sesión (Supabase) y el cliente Prisma
// apunta a la base LOCAL: autorización, bloqueo, escritura y auditoría son reales.
const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({
    get default() {
        return H.db.current;
    },
}));

import { POST as PREVIEW } from "@/app/api/periods/[id]/libro-iva-import/preview/route";
import { POST as CONFIRM } from "@/app/api/periods/[id]/libro-iva-import/confirm/route";
import { GET as STATUS } from "@/app/api/periods/[id]/libro-iva-import/route";
import { randomUUID } from "node:crypto";
import { computeLiquidation } from "@/lib/liquidation-calc";
import { STALE_PREVIEW_MESSAGE, PARTIAL_IMPORT_MESSAGE, OPERATION_REUSED_MESSAGE } from "@/lib/libro-iva-import/service";
import { ansiFile, cuit, portalCsv, zipOne, purchaseAliquotLine, purchaseVoucherLine, salesAliquotLine, salesVoucherLine } from "../helpers/libro-iva-synth";

/**
 * Importación del Libro IVA Digital por sus rutas, contra PostgreSQL LOCAL y
 * descartable (scripts/pg-local-regression.sh), con datos SINTÉTICOS.
 */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG_A = "org_lid_a", ORG_B = "org_lid_b";
const ACCOUNTANT = "11d11d11-0000-4000-8000-0000000000c1";
const VIEWER = "11d11d11-0000-4000-8000-0000000000c2";
const OTHER_ORG = "11d11d11-0000-4000-8000-0000000000c3";
const BUYER = cuit("2070000003"), BUYER2 = cuit("2071234567"), SELLER = cuit("3071111111");
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

type Files = { category: "SALES" | "PURCHASES"; vouchers: Uint8Array; aliquots: Uint8Array; format?: "PORTAL_CSV" };
async function call(route: typeof PREVIEW, as: string, periodId: string, clientId: string, f: Files, extra: Record<string, unknown> = {}) {
    H.sub = as;
    // Toda confirmación lleva el operationId que genera el navegador.
    if (route === CONFIRM && !("operationId" in extra)) extra = { ...extra, operationId: randomUUID() };
    const req = new Request(`http://localhost/api/periods/${periodId}/libro-iva-import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(f.format === "PORTAL_CSV"
            ? { clientId, category: f.category, format: "PORTAL_CSV", vouchersFile: b64(f.vouchers), ...extra }
            : { clientId, category: f.category, vouchersFile: b64(f.vouchers), aliquotsFile: b64(f.aliquots), ...extra }),
    });
    const res = await route(req, { params: Promise.resolve({ id: periodId }) });
    const json = (await res.json()) as Record<string, unknown> & { error?: { code?: string; message?: string } };
    // La confirmación devuelve además su operationId, las filas guardadas como pendientes y las fichas
    // automáticas: se separan para comparar el resultado.
    const { operationId, pendingSaved, counterparties, ...body } = json;
    return { status: res.status, body: body as typeof json, operationId: operationId as string | undefined, pendingSaved: pendingSaved as number | undefined, counterparties: counterparties as { created: number; arca: { checked: number; stopped: string | null; pending: number } | null } | undefined };
}
async function status(as: string, periodId: string, operationId?: string) {
    H.sub = as;
    const url = `http://localhost/api/periods/${periodId}/libro-iva-import${operationId ? `?operationId=${operationId}` : ""}`;
    const res = await STATUS(new Request(url), { params: Promise.resolve({ id: periodId }) });
    return { status: res.status, body: (await res.json()) as { operation: Record<string, unknown> | null; recent: Record<string, unknown>[]; error?: { code?: string } } };
}

describe.skipIf(!raw)("importación Libro IVA Digital por las rutas, en PostgreSQL", () => {
    let db: PrismaClient;
    let periodA: string, periodTur: string, periodB: string;

    // Ventas: una A con dos alícuotas (21 % y 10,5 %) y una con CUIT inválido.
    const salesFiles = (): Files => ({
        category: "SALES",
        vouchers: ansiFile([
            salesVoucherLine({ date: "20261015", code: 1, pos: 3, number: 101, doc: BUYER, name: "CLIENTE SINTETICO SA", total: "2315.00", aliquotCount: 2 }),
            salesVoucherLine({ date: "20261016", code: 1, pos: 3, number: 102, doc: BUYER.slice(0, 10) + String((Number(BUYER[10]) + 1) % 10), name: "CUIT INVALIDO", total: "1210.00", aliquotCount: 1 }),
        ]),
        aliquots: ansiFile([
            salesAliquotLine({ code: 1, pos: 3, number: 101, net: "1000.00", rate: 5, vat: "210.00" }),
            salesAliquotLine({ code: 1, pos: 3, number: 101, net: "1000.00", rate: 4, vat: "105.00" }),
            salesAliquotLine({ code: 1, pos: 3, number: 102, net: "1000.00", rate: 5, vat: "210.00" }),
        ]),
    });
    const purchaseFiles = (n: number): Files => ({
        category: "PURCHASES",
        vouchers: ansiFile([purchaseVoucherLine({ date: "20261005", code: 1, pos: 7, number: n, doc: SELLER, name: "PROVEEDOR SINTETICO SRL", total: "1210.00", aliquotCount: 1, computableCredit: "210.00" })]),
        aliquots: ansiFile([purchaseAliquotLine({ code: 1, pos: 7, number: n, doc: SELLER, net: "1000.00", rate: 5, vat: "210.00" })]),
    });
    const count = (periodId: string) => db.invoice.count({ where: { periodId } });

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        await db.organization.createMany({ data: [{ id: ORG_A, name: "Estudio sintético LID A" }, { id: ORG_B, name: "Estudio sintético LID B" }], skipDuplicates: true });
        for (const [id, org, role] of [[ACCOUNTANT, ORG_A, "ACCOUNTANT"], [VIEWER, ORG_A, "VIEWER"], [OTHER_ORG, ORG_B, "OWNER"]] as const) {
            await db.profile.upsert({ where: { id }, create: { id, email: `${id}@example.invalid` }, update: {} });
            await db.membership.upsert({ where: { profileId_organizationId: { profileId: id, organizationId: org } }, create: { profileId: id, organizationId: org, role }, update: { role } });
        }
        await db.client.createMany({
            data: [
                { id: "c_lid_a", organizationId: ORG_A, name: "CLIENTE LID A", cuit: cuit("3070000001"), condition: "Responsable Inscripto" },
                { id: "c_lid_a2", organizationId: ORG_A, name: "CLIENTE LID A2", cuit: cuit("3070000002"), condition: "Responsable Inscripto" },
                { id: "c_lid_b", organizationId: ORG_B, name: "CLIENTE LID B", cuit: cuit("3070000004"), condition: "Responsable Inscripto" },
            ],
            skipDuplicates: true,
        });
        periodA = (await db.period.create({ data: { clientId: "c_lid_a", organizationId: ORG_A, month: 10, year: 2026 } })).id;
        periodTur = (await db.period.create({ data: { clientId: "c_lid_a2", organizationId: ORG_A, month: 10, year: 2026 } })).id;
        periodB = (await db.period.create({ data: { clientId: "c_lid_b", organizationId: ORG_B, month: 10, year: 2026 } })).id;
    });
    afterAll(async () => { await db?.$disconnect(); });

    it("aplica la cuenta aprobada por empresa y proveedor al importar una compra", async () => {
        const account = "Servicios informáticos";
        await db.supplierPurchaseAccount.create({
            data: { organizationId: ORG_A, clientId: "c_lid_a", supplierCuit: SELLER, account },
        });
        try {
            for (const [periodId, clientId, expected] of [
                [periodA, "c_lid_a", account],
                [periodB, "c_lid_b", null],
            ] as const) {
                const actor = periodId === periodA ? ACCOUNTANT : OTHER_ORG;
                const files = purchaseFiles(8261);
                const preview = await call(PREVIEW, actor, periodId, clientId, files);
                expect(preview.status).toBe(200);
                expect((await call(CONFIRM, actor, periodId, clientId, files, { token: preview.body.token })).status).toBe(201);
                const invoice = await db.invoice.findFirstOrThrow({ where: { periodId, number: 8261 } });
                expect(invoice.purchaseAccount).toBe(expected);
                expect(invoice.purchaseCreditConcept).toBeNull();
                await db.invoice.delete({ where: { id: invoice.id } });
                await db.auditLog.deleteMany({ where: { targetId: periodId, action: "invoice.import" } });
            }
        } finally {
            await db.supplierPurchaseAccount.deleteMany({ where: { organizationId: ORG_A, clientId: "c_lid_a", supplierCuit: SELLER } });
        }
    });

    it("organización, cliente y rol: otro cliente u otra organización 404; VIEWER 403", async () => {
        expect((await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a2", salesFiles())).status).toBe(404);
        expect((await call(PREVIEW, ACCOUNTANT, periodB, "c_lid_b", salesFiles())).status).toBe(404);
        expect((await call(PREVIEW, OTHER_ORG, periodA, "c_lid_a", salesFiles())).status).toBe(404);
        expect((await call(PREVIEW, VIEWER, periodA, "c_lid_a", salesFiles())).status).toBe(403);
        expect((await call(CONFIRM, VIEWER, periodA, "c_lid_a", salesFiles(), { token: "a".repeat(64) })).status).toBe(403);
    });

    it("fila inválida: sin aceptar parcial no escribe; aceptando, importa sólo la fila OK con sus dos alícuotas", async () => {
        const pv = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", salesFiles());
        expect(pv.status).toBe(200);
        expect((pv.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["OK", "ERROR"]);
        const rec = pv.body.reconciliation as { byVoucherType: unknown[]; signBridge: unknown };
        expect(rec.byVoucherType).toEqual([{ voucherCode: 1, label: "FC A", sign: 1, rows: 2, importableRows: 1, informedTotal: "3525.00", signedTotal: "2315.00" }]);
        expect(rec.signBridge).toEqual({ unsignedTotal: "2315.00", creditNotesTotal: "0.00", creditNotesCount: 0, signedTotal: "2315.00" });
        const token = pv.body.token as string;
        const refused = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", salesFiles(), { token });
        expect([refused.status, refused.body.error?.message]).toEqual([422, PARTIAL_IMPORT_MESSAGE]);
        expect(await count(periodA)).toBe(0);

        const ok = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", salesFiles(), { token, acceptPartial: true });
        expect([ok.status, ok.body]).toEqual([201, { imported: 1, turiva: 0, duplicates: 0, notImported: 1 }]);
        const inv = await db.invoice.findFirstOrThrow({ where: { periodId: periodA }, include: { vatLines: { orderBy: { vatRateCode: "desc" } } } });
        // Ficha automática: un CUIT nuevo recibe su ficha pendiente de ARCA (sin ARCA configurado, la tanda no consulta).
        if (inv.counterpartyDocType === 80) {
            expect(ok.counterparties?.created).toBe(1);
            expect(ok.counterparties?.arca).toMatchObject({ checked: 0, stopped: "NOT_CONFIGURED", pending: await db.clientCounterparty.count({ where: { clientId: inv.clientId ?? "", arcaStatus: "PENDING" } }) });
            expect(await db.clientCounterparty.count({ where: { clientId: inv.clientId ?? "", docNumber: inv.counterpartyDocNumber ?? "", origin: "IMPORT", arcaStatus: "PENDING" } })).toBe(1);
        } else expect(ok.counterparties?.created).toBe(0);
        expect([inv.source, inv.voucherCode, inv.number, inv.numberTo, inv.lidSection, inv.counterpartyDocNumber, inv.counterpartyVatConditionCode, inv.createdById]).toEqual(["IMPORT", 1, 101, 101, "GENERAL", BUYER, null, ACCOUNTANT]);
        expect([inv.totalVatAmount?.toFixed(2), inv.voucherTotalAmount?.toFixed(2), inv.vatRate]).toEqual(["315.00", "2315.00", null]);
        expect(inv.vatLines.map((l) => [l.vatRateCode, l.netAmount.toFixed(2), l.vatAmount.toFixed(2), l.creditAllocation, l.organizationId])).toEqual([
            [5, "1000.00", "210.00", "NOT_APPLICABLE", ORG_A],
            [4, "1000.00", "105.00", "NOT_APPLICABLE", ORG_A],
        ]);
        const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, action: "invoice.import", targetId: periodA } });
        expect(audit.metadata).toMatchObject({ periodId: periodA, category: "SALES", importedCount: 1, errorCount: 1, reviewCount: 0, duplicateCount: 0 });
        expect(JSON.stringify(audit.metadata)).not.toMatch(new RegExp(`${BUYER}|CLIENTE SINTETICO|2315`));

        // La liquidación vigente toma el débito del comprobante importado.
        const period = await db.period.findFirstOrThrow({ where: { id: periodA }, include: { invoices: { include: { vatLines: true } }, taxRecords: true, client: true, vatSettings: true } });
        expect(computeLiquidation(period).iva.debit.toFixed(2)).toBe("315.00");
    });

    it("segunda carga del mismo archivo: todo duplicado, nada para importar", async () => {
        const pv = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", salesFiles());
        expect((pv.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["DUPLICATE", "ERROR"]);
        const res = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", salesFiles(), { token: pv.body.token, acceptPartial: true });
        expect([res.status, res.body.error?.message]).toEqual([422, "no hay comprobantes para importar"]);
        expect(await count(periodA)).toBe(1);
    });

    it("período cerrado entre la vista previa y la confirmación: 409 PERIOD_CLOSED y nada escrito", async () => {
        const files = purchaseFiles(9001);
        const pv = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", files);
        expect((pv.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["OK"]);
        await db.period.update({ where: { id: periodA }, data: { status: "CLOSED", closedAt: new Date() } });
        try {
            const res = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", files, { token: pv.body.token });
            expect([res.status, res.body.error?.code]).toEqual([409, "PERIOD_CLOSED"]);
            expect(await count(periodA)).toBe(1);
        } finally {
            await db.period.update({ where: { id: periodA }, data: { status: "OPEN", closedAt: null } });
        }
        // Reabierto, la misma vista previa sigue siendo válida.
        expect((await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", files, { token: pv.body.token })).status).toBe(201);
    });

    it("otra carga del mismo comprobante después de la vista previa, o token ajeno: 409 y nada escrito", async () => {
        const files = purchaseFiles(9002);
        const pv = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", files);
        await db.invoice.create({
            data: {
                pointOfSale: 7, number: 9002, netAmount: "1000", vatAmount: "210", totalAmount: "1210", category: "PURCHASES", periodId: periodA,
                organizationId: ORG_A, clientId: "c_lid_a", voucherCode: 1, counterpartyDocType: 80, counterpartyDocNumber: SELLER, source: "MANUAL",
            },
        });
        const before = await count(periodA);
        const res = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", files, { token: pv.body.token });
        expect([res.status, res.body.error?.message]).toEqual([409, STALE_PREVIEW_MESSAGE]);
        const other = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", purchaseFiles(9003), { token: pv.body.token });
        expect(other.status).toBe(409);
        expect(await count(periodA)).toBe(before);
    });

    it("TurIVA: exige la inclusión del período y conserva pestaña y reintegro", async () => {
        const files: Files = {
            category: "SALES",
            vouchers: ansiFile([salesVoucherLine({ date: "20261020", code: 195, pos: 5, number: 1, doc: BUYER2, name: "TURISTA SINTETICO", total: "1210.00", aliquotCount: 1, turivaRefund: "210.00" }, true)]),
            aliquots: ansiFile([salesAliquotLine({ code: 195, pos: 5, number: 1, net: "1000.00", rate: 5, vat: "210.00" })]),
        };
        expect(((await call(PREVIEW, ACCOUNTANT, periodTur, "c_lid_a2", files)).body.rows as { status: string }[])[0].status).toBe("ERROR");
        await db.periodVatSettings.create({ data: { periodId: periodTur, organizationId: ORG_A, turivaIncluded: true } });
        const pv = await call(PREVIEW, ACCOUNTANT, periodTur, "c_lid_a2", files);
        expect((pv.body.reconciliation as { importable: { TURIVA: { turivaRefund: string } } }).importable.TURIVA.turivaRefund).toBe("210.00");
        const res = await call(CONFIRM, ACCOUNTANT, periodTur, "c_lid_a2", files, { token: pv.body.token });
        expect([res.status, res.body]).toEqual([201, { imported: 1, turiva: 1, duplicates: 0, notImported: 0 }]);
        const inv = await db.invoice.findFirstOrThrow({ where: { periodId: periodTur } });
        expect([inv.lidSection, inv.turivaRefundAmount?.toFixed(2), inv.voucherTotalAmount?.toFixed(2)]).toEqual(["TURIVA", "210.00", "1210.00"]);
    });

    it("descarga de Portal IVA (ZIP): lo ya importado por TXT queda «ya cargado»; lo nuevo se importa con formato auditado", async () => {
        const csv = portalCsv("SALES", [
            // Mismo comprobante que la venta 3-101 importada por TXT (notas: la descarga trae las NC en negativo).
            { date: "2026-10-15", code: 1, pos: 3, number: 101, doc: BUYER, name: "CLIENTE SINTETICO SA", total: "2315.00", rates: { "21": ["1000.00", "210.00"], "10,5": ["1000.00", "105.00"] } },
            { date: "2026-10-20", code: 3, pos: 3, number: 7, doc: BUYER, name: "CLIENTE SINTETICO SA", total: "-121.00", rates: { "21": ["-100.00", "-21.00"] } },
        ]);
        const files: Files = { category: "SALES", vouchers: zipOne("comprobantes_periodo_202610_ventas_sintetico (montos expresados en pesos).csv", csv), aliquots: new Uint8Array(0), format: "PORTAL_CSV" };
        const pv = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", files);
        expect(pv.status).toBe(200);
        expect([pv.body.format, (pv.body.rows as { status: string }[]).map((r) => r.status)]).toEqual(["PORTAL_CSV", ["DUPLICATE", "OK"]]);
        const before = await count(periodA);
        const res = await call(CONFIRM, ACCOUNTANT, periodA, "c_lid_a", files, { token: pv.body.token });
        expect([res.status, res.body]).toEqual([201, { imported: 1, turiva: 0, duplicates: 1, notImported: 0 }]);
        expect(await count(periodA)).toBe(before + 1);
        const nc = await db.invoice.findFirstOrThrow({ where: { periodId: periodA, voucherCode: 3, number: 7 } });
        expect([nc.totalVatAmount?.toFixed(2), nc.voucherTotalAmount?.toFixed(2), nc.vatAmount.toFixed(2)]).toEqual(["21.00", "121.00", "-21.00"]);
        const audit = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, action: "invoice.import", targetId: periodA }, orderBy: { createdAt: "desc" } });
        expect(audit.metadata).toMatchObject({ format: "PORTAL_CSV", importedCount: 1, duplicateCount: 1 });
        // Repetir la descarga: todo «ya cargado».
        const again = await call(PREVIEW, ACCOUNTANT, periodA, "c_lid_a", files);
        expect((again.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["DUPLICATE", "DUPLICATE"]);
    });

    it("resolver pendientes: Portal IVA importa las válidas y el TXT con denominación completa sólo las dos pendientes", async () => {
        await db.client.create({ data: { id: "c_lid_a3", organizationId: ORG_A, name: "CLIENTE LID A3", cuit: cuit("3070000005"), condition: "Responsable Inscripto" } });
        const period = (await db.period.create({ data: { clientId: "c_lid_a3", organizationId: ORG_A, month: 10, year: 2026 } })).id;
        const dni = ["30111222", "30111223"];
        // Descarga de Portal IVA: 1 FC A válida y 2 FC B a consumidores con DNI sin denominación.
        const portal: Files = {
            category: "SALES", aliquots: new Uint8Array(0), format: "PORTAL_CSV",
            vouchers: zipOne("comprobantes_periodo_202610_ventas_sintetico.csv", portalCsv("SALES", [
                { date: "2026-10-02", code: 1, pos: 5, number: 35, doc: BUYER, name: "CLIENTE SINTETICO SA", total: "1210.00", rates: { "21": ["1000.00", "210.00"] } },
                { date: "2026-10-03", code: 6, pos: 5, number: 10, docType: 96, doc: dni[0], name: "", total: "121.00", rates: { "21": ["100.00", "21.00"] } },
                { date: "2026-10-04", code: 6, pos: 5, number: 11, docType: 96, doc: dni[1], name: "", total: "242.00", rates: { "21": ["200.00", "42.00"] } },
            ])),
        };
        const pv = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a3", portal);
        expect((pv.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["OK", "REVIEW", "REVIEW"]);
        const out = (pv.body.reconciliation as { notImported: { REVIEW: { count: number; vat: string } } }).notImported.REVIEW;
        expect(out).toMatchObject({ count: 2, vat: "63.00" });
        expect((await call(CONFIRM, ACCOUNTANT, period, "c_lid_a3", portal, { token: pv.body.token, acceptPartial: true })).body).toEqual({ imported: 1, turiva: 0, duplicates: 0, notImported: 2 });

        // TXT del mismo libro, con las denominaciones: la FC A queda «ya cargada» y entran sólo las dos FC B.
        const txt: Files = {
            category: "SALES",
            vouchers: ansiFile([
                salesVoucherLine({ date: "20261002", code: 1, pos: 5, number: 35, doc: BUYER, name: "CLIENTE SINTETICO SA", total: "1210.00", aliquotCount: 1 }),
                salesVoucherLine({ date: "20261003", code: 6, pos: 5, number: 10, docType: 96, doc: dni[0], name: "CONSUMIDOR SINTETICO UNO", total: "121.00", aliquotCount: 1 }),
                salesVoucherLine({ date: "20261004", code: 6, pos: 5, number: 11, docType: 96, doc: dni[1], name: "CONSUMIDOR SINTETICO DOS", total: "242.00", aliquotCount: 1 }),
            ]),
            aliquots: ansiFile([
                salesAliquotLine({ code: 1, pos: 5, number: 35, net: "1000.00", rate: 5, vat: "210.00" }),
                salesAliquotLine({ code: 6, pos: 5, number: 10, net: "100.00", rate: 5, vat: "21.00" }),
                salesAliquotLine({ code: 6, pos: 5, number: 11, net: "200.00", rate: 5, vat: "42.00" }),
            ]),
        };
        const pv2 = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a3", txt);
        expect((pv2.body.rows as { status: string }[]).map((r) => r.status)).toEqual(["DUPLICATE", "OK", "OK"]);
        expect((await call(CONFIRM, ACCOUNTANT, period, "c_lid_a3", txt, { token: pv2.body.token })).body).toEqual({ imported: 2, turiva: 0, duplicates: 1, notImported: 0 });

        const invoices = await db.invoice.findMany({ where: { periodId: period }, orderBy: { number: "asc" }, include: { vatLines: true } });
        expect(invoices.map((i) => [i.voucherCode, i.number, i.counterpartyName])).toEqual([[6, 10, "CONSUMIDOR SINTETICO UNO"], [6, 11, "CONSUMIDOR SINTETICO DOS"], [1, 35, "CLIENTE SINTETICO SA"]]);
        const full = await db.period.findFirstOrThrow({ where: { id: period }, include: { invoices: { include: { vatLines: true } }, taxRecords: true, client: true, vatSettings: true } });
        expect(computeLiquidation(full).iva.debit.toFixed(2)).toBe("273.00");
        // Volver a subir cualquiera de los dos archivos ya no agrega nada.
        expect((((await call(PREVIEW, ACCOUNTANT, period, "c_lid_a3", portal)).body.rows) as { status: string }[]).map((r) => r.status)).toEqual(["DUPLICATE", "DUPLICATE", "DUPLICATE"]);
        expect((((await call(PREVIEW, ACCOUNTANT, period, "c_lid_a3", txt)).body.rows) as { status: string }[]).map((r) => r.status)).toEqual(["DUPLICATE", "DUPLICATE", "DUPLICATE"]);
    });

    describe("resultado de cada confirmación (operationId)", () => {
        let period: string;
        const audits = (operationId: string, action = "invoice.import") =>
            db.auditLog.count({ where: { organizationId: ORG_A, action, targetId: period, metadata: { path: ["operationId"], equals: operationId } } });
        beforeAll(async () => {
            await db.client.create({ data: { id: "c_lid_a4", organizationId: ORG_A, name: "CLIENTE LID A4", cuit: cuit("3070000006"), condition: "Responsable Inscripto" } });
            period = (await db.period.create({ data: { clientId: "c_lid_a4", organizationId: ORG_A, month: 10, year: 2026 } })).id;
        });

        it("aplicada: el reintento de la misma operación devuelve el resultado sin escribir; con otros archivos, 409", async () => {
            const op = randomUUID();
            const files = purchaseFiles(9101);
            const pv = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a4", files);
            const first = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op });
            expect([first.status, first.body, first.operationId]).toEqual([201, { imported: 1, turiva: 0, duplicates: 0, notImported: 0 }, op]);
            const again = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op });
            expect([again.status, again.body]).toEqual([200, { imported: 1, turiva: 0, duplicates: 0, notImported: 0, replayed: true }]);
            expect([await count(period), await audits(op)]).toEqual([1, 1]);

            const otherFiles = purchaseFiles(9102);
            const pv2 = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a4", otherFiles);
            const reused = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", otherFiles, { token: pv2.body.token, operationId: op });
            expect([reused.status, reused.body.error?.message]).toEqual([409, OPERATION_REUSED_MESSAGE]);
            expect(await count(period)).toBe(1);

            const st = await status(ACCOUNTANT, period, op);
            expect(st.status).toBe(200);
            expect(st.body.operation).toMatchObject({ operationId: op, status: "APPLIED", category: "PURCHASES", format: "LID_TXT", result: { imported: 1, turiva: 0, duplicates: 0, notImported: 0 }, failure: null });
            expect(st.body.recent[0]).toMatchObject({ operationId: op, status: "APPLIED" });
            expect(JSON.stringify(st.body)).not.toMatch(new RegExp(`${SELLER}|PROVEEDOR|1210|Sha256`));
            // VIEWER puede consultar; otra organización no ve el período.
            expect((await status(VIEWER, period, op)).body.operation).toMatchObject({ status: "APPLIED" });
            expect((await status(OTHER_ORG, period, op)).status).toBe(404);
            expect((await status(ACCOUNTANT, periodB, op)).status).toBe(404);
            expect((await status(ACCOUNTANT, period, randomUUID())).body.operation).toMatchObject({ status: "NOT_FOUND", result: null });
            expect((await status(ACCOUNTANT, period, "no-es-uuid")).status).toBe(422);
        });

        it("fallida: período cerrado entre la vista previa y la confirmación; el reintento con el mismo id la aplica", async () => {
            const op = randomUUID();
            const attemptId = randomUUID();
            const files = purchaseFiles(9103);
            const pv = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a4", files);
            const before = await count(period);
            await db.period.update({ where: { id: period }, data: { status: "CLOSED", closedAt: new Date() } });
            try {
                const res = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op, attemptId });
                expect([res.status, res.body.error?.code]).toEqual([409, "PERIOD_CLOSED"]);
                expect(await count(period)).toBe(before);
                // La falla queda atribuida a ESE envío: la pantalla sólo da la operación por fallida si fallaron todos.
                expect((await status(ACCOUNTANT, period, op)).body.operation).toMatchObject({ status: "FAILED", result: null, failure: { code: "PERIOD_CLOSED", httpStatus: 409 }, failedAttemptIds: [attemptId] });
                const failed = await db.auditLog.findFirstOrThrow({ where: { organizationId: ORG_A, action: "invoice.import.failed", targetId: period, metadata: { path: ["operationId"], equals: op } } });
                expect(Object.keys(failed.metadata as object).sort()).toEqual(["attemptId", "category", "code", "format", "httpStatus", "operationId", "periodId"]);
                // Sin attemptId (cliente anterior): se registra igual, sin atribuir el envío.
                const op2 = randomUUID();
                await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op2 });
                expect((await status(ACCOUNTANT, period, op2)).body.operation).toMatchObject({ status: "FAILED", failedAttemptIds: [] });
                const bad = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: randomUUID(), attemptId: "x" });
                expect([bad.status, (bad.body as { field?: string }).field]).toEqual([422, "attemptId"]);
            } finally {
                await db.period.update({ where: { id: period }, data: { status: "OPEN", closedAt: null } });
            }
            const retry = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op });
            expect(retry.status).toBe(201);
            expect(await count(period)).toBe(before + 1);
            // APPLIED tiene prioridad sobre el intento fallido.
            expect((await status(ACCOUNTANT, period, op)).body.operation).toMatchObject({ status: "APPLIED", result: { imported: 1 } });
            expect([await audits(op), await audits(op, "invoice.import.failed")]).toEqual([1, 1]);
        });

        it("reintento rechazado por PERIOD_BUSY mientras otro envío tiene el bloqueo: la falla queda en ese envío y la operación se aplica después", async () => {
            const op = randomUUID(), first = randomUUID(), retry = randomUUID();
            const files = purchaseFiles(9105);
            const pv = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a4", files);
            const before = await count(period);
            // Otra escritura retiene el bloqueo del período más que su lock_timeout (3 s).
            let busy: Awaited<ReturnType<typeof call>> | undefined;
            await db.$transaction(async (tx) => {
                await tx.$queryRaw`SELECT id FROM "Period" WHERE id = ${period} FOR UPDATE`;
                busy = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op, attemptId: retry });
            }, { maxWait: 5000, timeout: 15000 });
            expect([busy?.status, busy?.body.error?.code]).toEqual([409, "PERIOD_BUSY"]);
            expect(await count(period)).toBe(before);
            expect((await status(ACCOUNTANT, period, op)).body.operation).toMatchObject({ status: "FAILED", failedAttemptIds: [retry] });
            // Otro envío de la misma operación (el que la pantalla todavía no da por terminado) la aplica.
            const ok = await call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op, attemptId: first });
            expect(ok.status).toBe(201);
            expect((await status(ACCOUNTANT, period, op)).body.operation).toMatchObject({ status: "APPLIED", result: { imported: 1 }, failure: null, failedAttemptIds: [retry] });
            expect([await count(period), await audits(op), await audits(op, "invoice.import.failed")]).toEqual([before + 1, 1, 1]);
        }, 20000);

        it("la misma operación enviada dos veces a la vez: una escribe y la otra devuelve su resultado; sin duplicados", async () => {
            const op = randomUUID();
            const files = purchaseFiles(9104);
            const pv = await call(PREVIEW, ACCOUNTANT, period, "c_lid_a4", files);
            const before = await count(period);
            // Dos clientes de la base para que las transacciones compitan de verdad por el bloqueo.
            const send = () => call(CONFIRM, ACCOUNTANT, period, "c_lid_a4", files, { token: pv.body.token, operationId: op });
            const results = await Promise.all([send(), send()]);
            expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
            expect(results.find((r) => r.status === 200)?.body).toMatchObject({ imported: 1, replayed: true });
            expect([await count(period), await audits(op)]).toEqual([before + 1, 1]);
        });
    });
});
