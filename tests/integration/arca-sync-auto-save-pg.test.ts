import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { PrismaClient } from "@prisma/client";

const H = vi.hoisted(() => ({ db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => null }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

import { POST as CALLBACK } from "@/app/api/internal/arca-sync/route";
import { cuit } from "../helpers/libro-iva-synth";

// Retenciones y percepciones de ARCA que se guardan solas, contra PostgreSQL LOCAL y con datos SINTÉTICOS.
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw && !["127.0.0.1", "localhost"].includes(new URL(raw).hostname)) throw Error("sólo PostgreSQL local");
const ORG = "org_auto", OWNER = "33f33f33-0000-4000-8000-0000000000c1", TOKEN = "t".repeat(48);
const AGENT = cuit("3070000000"), CUITS = { c_auto1: cuit("2070000003"), c_auto2: cuit("2070000004") };
const line = (date: string, nro: string, amount: string) => `493;0;${AGENT};;${date};1;${nro};${amount}\n`;

describe.skipIf(!raw)("guardado automático de percepciones (PostgreSQL)", () => {
    let db: PrismaClient;
    const periods: Record<string, string> = {};
    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } });
        H.db.current = db;
        vi.stubEnv("ARCA_SYNC_CONNECTOR_TOKEN", TOKEN);
        await db.organization.create({ data: { id: ORG, name: "Estudio sintético automático" } });
        await db.profile.create({ data: { id: OWNER, email: "auto@example.invalid" } });
        await db.membership.create({ data: { profileId: OWNER, organizationId: ORG, role: "OWNER" } });
        for (const [id, c] of Object.entries(CUITS)) {
            await db.client.create({ data: { id, organizationId: ORG, name: id, cuit: c, condition: "Responsable Inscripto" } });
            periods[id] = (await db.period.create({ data: { clientId: id, organizationId: ORG, month: 10, year: 2027 } })).id;
        }
    });
    afterAll(async () => { vi.unstubAllEnvs(); await db?.$disconnect(); });

    let run = 0;
    async function arrive(clientId: keyof typeof CUITS, content: string) {
        const lease = new Date(Date.now() + 60000);
        const task = await db.arcaSyncTask.create({ data: { clientId, periodId: periods[clientId], organizationId: ORG, actorProfileId: OWNER, runKey: `r${++run}`, source: "PERCEPTIONS", status: "RUNNING", leaseUntil: lease } });
        const res = await CALLBACK(new Request("http://localhost/api/internal/arca-sync", {
            method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
            body: JSON.stringify({ action: "import", targetCuit: CUITS[clientId], taskId: task.id, lease: lease.toISOString(), files: [{ file: Buffer.from(content).toString("base64") }] }),
        }));
        return { status: res.status, task: await db.arcaSyncTask.findUniqueOrThrow({ where: { id: task.id } }), files: await db.arcaSyncFile.count({ where: { taskId: task.id } }), saved: await db.taxRecord.count({ where: { periodId: periods[clientId] } }) };
    }
    const good = line("2027-10-15", "0000700000012345", "100.50") + line("2027-10-16", "0000700000012346", "20.25");

    it("sin observaciones se guardan solas, con auditoría; repetir la corrida no duplica", async () => {
        const first = await arrive("c_auto1", good);
        expect(first).toMatchObject({ status: 200, files: 0, saved: 2, task: { status: "DONE", imported: 2, pending: 0, preview: { confirmed: { imported: 2, automatic: true } } } });
        expect(await db.auditLog.findFirst({ where: { action: "taxrecord.import", targetId: periods.c_auto1 } })).toMatchObject({ actorProfileId: OWNER });
        expect(await arrive("c_auto1", good)).toMatchObject({ saved: 2, task: { status: "DONE", imported: 0, duplicates: 2 } });
    });
    it("con una fila para revisar no guarda nada y espera la confirmación", async () => {
        const mixed = line("2027-10-17", "0000700000012347", "10.00") + line("2027-09-30", "0000700000012348", "5.00");
        expect(await arrive("c_auto1", mixed)).toMatchObject({ status: 200, files: 1, saved: 2, task: { status: "PREVIEW", imported: null, pending: 1 } });
    });
    it("con filas que ya son de otro cliente no guarda nada y lo informa", async () => {
        expect(await arrive("c_auto2", good)).toMatchObject({ status: 422, files: 0, saved: 0, task: { status: "FAILED", errorCode: "IMPORT_OTHER_CLIENT" } });
    });
});
