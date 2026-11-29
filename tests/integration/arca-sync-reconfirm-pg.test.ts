import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

const H = vi.hoisted(() => ({
    sub: null as string | null,
    db: { current: null as unknown },
    /** Llamadas del conector al importador, tal como se enviaron (para reenviar la misma confirmación). */
    calls: [] as Array<{ call: string; body: Record<string, unknown> }>,
}));
vi.mock("@/lib/auth/claims", () => ({
    getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null),
}));
vi.mock("@/lib/prisma", () => ({
    get default() {
        return H.db.current;
    },
}));
vi.mock("next/server", async (original) => ({
    ...await original<typeof import("next/server")>(),
    after: vi.fn(),
}));
// Pasa cada llamada al importador real sin cambios y la registra.
vi.mock("@/lib/arca-sync/importer-invoke", async (original) => {
    const actual = await original<typeof import("@/lib/arca-sync/importer-invoke")>();
    return {
        importerInvoke: (baseUrl: string, periodId: string) => {
            const invoke = actual.importerInvoke(baseUrl, periodId);
            return async (call: Parameters<typeof invoke>[0], body: Parameters<typeof invoke>[1]) => {
                H.calls.push({ call, body: structuredClone(body) as Record<string, unknown> });
                return invoke(call, body);
            };
        },
    };
});

import { POST as SYNC_CALLBACK } from "@/app/api/internal/arca-sync/route";
import { POST as SYNC_DECISION } from "@/app/api/periods/[id]/arca-sync/decision/route";
import { POST as PREVIEW } from "@/app/api/periods/[id]/libro-iva-import/preview/route";
import { POST as CONFIRM } from "@/app/api/periods/[id]/libro-iva-import/confirm/route";
import { cuit } from "../helpers/libro-iva-synth";

/**
 * Regresión (revisión de #55, H1): el identificador de cada confirmación del
 * conector tiene que distinguir un REINTENTO de la misma confirmación (debe
 * ser idempotente) de la confirmación de una VISTA PREVIA NUEVA (debe
 * incorporar), aunque las correcciones elegidas sean idénticas o no haya
 * ninguna. PostgreSQL LOCAL con datos SINTÉTICOS.
 */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw) {
    const u = new URL(raw);
    if (!["127.0.0.1", "localhost"].includes(u.hostname) || /supabase|pooler|bqqruaikbqculvmtirvy|esyfpakajthdifhnhcew/i.test(raw)) throw Error("sólo PostgreSQL local");
}
const ORG = "org_rc_a";
const OWNER = "44f44f44-0000-4000-8000-0000000000a1";
const CLIENT_ID = "c_rc";
const CLIENT_CUIT = cuit("2070000005"), SELLER = cuit("3071111129");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const H_RECIBIDOS = '"Fecha de Emisión";"Tipo de Comprobante";"Punto de Venta";"Número Desde";"Número Hasta";"Cód. Autorización";"Tipo Doc. Emisor";"Nro. Doc. Emisor";"Denominación Emisor";"Tipo Doc. Receptor";"Nro. Doc. Receptor";"Tipo Cambio";"Moneda";"Imp. Neto Gravado IVA 0%";"IVA 2,5%";"Imp. Neto Gravado IVA 2,5%";"IVA 5%";"Imp. Neto Gravado IVA 5%";"IVA 10,5%";"Imp. Neto Gravado IVA 10,5%";"IVA 21%";"Imp. Neto Gravado IVA 21%";"IVA 27%";"Imp. Neto Gravado IVA 27%";"Imp. Neto Gravado Total";"Imp. Neto No Gravado";"Imp. Op. Exentas";"Otros Tributos";"Total IVA";"Imp. Total"';
const recibido = (nro: number, code = 1) => ["2029-03-03", code, 7, nro, nro, "71234567890123", 80, SELLER, "PROVEEDOR SINTETICO RC SRL", 80, CLIENT_CUIT, "1,00", "$", "", "", "", "", "", "", "", "210,00", "1000,00", "", "", "1000,00", "0,00", "0,00", "0,00", "210,00", "1210,00"].join(";");

async function json(res: Response) {
    return (await res.json().catch(() => null)) as Record<string, unknown> & { token?: string; replayed?: boolean; imported?: number };
}

describe.skipIf(!raw)("conector de ARCA: reconfirmar una fuente con pendientes (PostgreSQL)", () => {
    let db: PrismaClient;
    let period: string;
    const token = "t".repeat(48);

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        await db.organization.create({ data: { id: ORG, name: "Estudio sintético RC" } });
        await db.profile.create({ data: { id: OWNER, email: `${OWNER}@example.invalid` } });
        await db.membership.create({ data: { profileId: OWNER, organizationId: ORG, role: "OWNER" } });
        await db.client.create({ data: { id: CLIENT_ID, organizationId: ORG, name: "CLIENTE SINTETICO RC", cuit: `${CLIENT_CUIT.slice(0, 2)}-${CLIENT_CUIT.slice(2, 10)}-${CLIENT_CUIT[10]}`, condition: "Responsable Inscripto" } });
        period = (await db.period.create({ data: { clientId: CLIENT_ID, organizationId: ORG, month: 3, year: 2029 } })).id;
    });
    afterAll(async () => { await db?.$disconnect(); });

    const decide = (body: Record<string, unknown>) => SYNC_DECISION(new Request(`http://localhost/api/periods/${period}/arca-sync/decision`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), ctx(period));
    const invoiceNumbers = async () => (await db.invoice.findMany({ where: { periodId: period }, select: { number: true }, orderBy: { number: "asc" } })).map((i) => i.number);
    const task = () => db.arcaSyncTask.findFirstOrThrow({ where: { periodId: period, source: "PURCHASES" } });
    const lastConfirm = () => H.calls.filter((c) => c.call === "INVOICE_CONFIRM").at(-1)!;

    it("una vista previa nueva con las mismas correcciones incorpora sus filas, y reenviar la misma confirmación no duplica", async () => {
        vi.stubEnv("ARCA_SYNC_CONNECTOR_TOKEN", token);
        try {
            // B (402) ya está en el libro por otra carga: en la descarga aparece como duplicado.
            H.sub = OWNER;
            const onlyB = { clientId: CLIENT_ID, category: "PURCHASES", format: "MIS_COMPROBANTES", vouchersFile: b64([H_RECIBIDOS, recibido(402)].join("\n") + "\n") };
            const pv = await json(await PREVIEW(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(onlyB) }), ctx(period)));
            const loaded = await CONFIRM(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...onlyB, token: pv.token, acceptPartial: true, operationId: randomUUID() }) }), ctx(period));
            expect(loaded.status).toBe(201);
            expect(await invoiceNumbers()).toEqual([402]);

            // Descarga del conector: A (401) incorporable, B duplicado, C (403, tipo 064) pendiente.
            H.sub = null;
            const lease = new Date(Date.now() + 60000);
            const created = await db.arcaSyncTask.create({ data: {
                clientId: CLIENT_ID, periodId: period, organizationId: ORG, actorProfileId: OWNER, runKey: "reconfirm",
                source: "PURCHASES", status: "RUNNING", leaseUntil: lease,
            } });
            const file = b64([H_RECIBIDOS, recibido(401), recibido(402), recibido(403, 64)].join("\n") + "\n");
            const callback = await SYNC_CALLBACK(new Request("http://localhost/api/internal/arca-sync", {
                method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ action: "import", targetCuit: CLIENT_CUIT, taskId: created.id, lease: lease.toISOString(), files: [{ format: "MIS_COMPROBANTES", file }] }),
            }));
            expect(callback.status).toBe(200);
            expect((await task()).preview).toMatchObject({ counts: { OK: 1, DUPLICATE: 1, REVIEW: 1, ERROR: 0 } });

            // Primera confirmación, sin correcciones: incorpora A; C deja la fuente en revisión.
            H.sub = OWNER;
            expect((await decide({ source: "PURCHASES", action: "confirm" })).status).toBe(200);
            expect(await task()).toMatchObject({ status: "REVIEW", imported: 1, pending: 1 });
            expect(await invoiceNumbers()).toEqual([401, 402]);
            const first = lastConfirm();

            // REINTENTO de la misma confirmación (p. ej. se cortó la respuesta): idempotente, no duplica.
            const replay = await CONFIRM(new Request("http://localhost/api/arca-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(first.body) }), ctx(period));
            expect(replay.status).toBe(200);
            expect(await json(replay)).toMatchObject({ replayed: true, imported: 1 });
            expect(await invoiceNumbers()).toEqual([401, 402]);

            // B sale del libro (borrado sin marca de importación eliminada): vuelve a ser incorporable.
            const b = await db.invoice.findFirstOrThrow({ where: { periodId: period, number: 402 } });
            await db.invoiceVatLine.deleteMany({ where: { invoiceId: b.id } });
            await db.invoice.delete({ where: { id: b.id } });
            expect(await invoiceNumbers()).toEqual([401]);

            // VISTA PREVIA NUEVA con las mismas correcciones (ninguna): B incorporable, A duplicado.
            expect((await decide({ source: "PURCHASES", action: "revise", corrections: {} })).status).toBe(200);
            expect((await task()).preview).toMatchObject({ counts: { OK: 1, DUPLICATE: 1, REVIEW: 1, ERROR: 0 }, importedBefore: 1 });
            expect((await decide({ source: "PURCHASES", action: "confirm" })).status).toBe(200);

            // B quedó escrita en el libro y el contador coincide con lo que el conector incorporó (A y B).
            expect(await invoiceNumbers()).toEqual([401, 402]);
            expect(await task()).toMatchObject({ status: "REVIEW", imported: 2, pending: 1 });
            // Es otra operación del importador, no un reintento de la primera.
            expect(lastConfirm().body.operationId).not.toBe(first.body.operationId);
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
