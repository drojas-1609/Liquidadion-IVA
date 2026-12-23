import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { fakeArcaLogin, type LoginEnd } from "../helpers/fake-arca-login";
import { cuit } from "../helpers/libro-iva-synth";

const H = vi.hoisted(() => ({ sub: null as string | null, db: { current: null as unknown } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => (H.sub ? { sub: H.sub, email: `${H.sub}@example.invalid`, authRole: "authenticated", raw: {} } : null) }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db.current; } }));
import { POST } from "@/app/api/clients/[id]/arca-login/route";
import { sealCredential } from "@/lib/arca-sync/credential-crypto";
import { loadSidebarData } from "@/lib/navigation/sidebar-data";

/** Ingreso directo a ARCA: permisos, auditoría y rechazo, contra PostgreSQL LOCAL y un ARCA simulado. Datos sintéticos. */
const raw = process.env.PR17_LOCAL_PG_URL;
if (raw && !["127.0.0.1", "localhost"].includes(new URL(raw).hostname)) throw Error("sólo PostgreSQL local");
const ORG = "org_alog", OTHER = "org_alog_b", KEY = "ab".repeat(32), PASSWORD = "clave-de-prueba", LOGIN = "20111111112";
const id = (n: string) => `44a44a44-0000-4000-8000-0000000000${n}`;
const OWNER = id("a1"), OPERATOR = id("a2"), VIEWER = id("a3"), ACCOUNTANT = id("a4"), FOREIGN = id("b1");

describe.skipIf(!raw)("ingreso directo a ARCA (PostgreSQL)", () => {
    let db: PrismaClient, end: LoginEnd = "pass";
    const fake = fakeArcaLogin(LOGIN, PASSWORD, () => end);
    const CUITS = { c_alog_1: cuit("3070000031"), c_alog_2: cuit("3070000032"), c_alog_3: cuit("3070000033") };
    const seal = (clientId: keyof typeof CUITS, password = PASSWORD) => sealCredential({ cuit: LOGIN, password }, { clientId, organizationId: ORG, targetCuit: CUITS[clientId] }, Buffer.from(KEY, "hex"));
    const enter = async (as: string, client: string, site = "same-origin") => {
        H.sub = as; const before = fake.sent.length;
        const res = await POST(new Request("http://localhost/x", { method: "POST", headers: { "Sec-Fetch-Site": site } }), { params: Promise.resolve({ id: client }) });
        return { status: res.status, html: await res.text(), cache: res.headers.get("cache-control"), calls: fake.sent.length - before };
    };
    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: raw! } } }); H.db.current = db;
        vi.stubEnv("ARCA_CLIENT_CREDENTIAL_KEY", KEY); vi.stubGlobal("fetch", fake.handler);
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await db.organization.createMany({ data: [{ id: ORG, name: "Estudio" }, { id: OTHER, name: "Otro" }] });
        for (const [clientId, value] of Object.entries(CUITS)) await db.client.create({ data: { id: clientId, organizationId: ORG, name: clientId, cuit: value, condition: "Responsable Inscripto" } });
        for (const clientId of ["c_alog_1", "c_alog_2"] as const) await db.arcaClientCredential.create({ data: { clientId, organizationId: ORG, targetCuit: CUITS[clientId], envelope: seal(clientId) } });
        for (const [profileId, organizationId, role, clientScope] of [[OWNER, ORG, "OWNER", "ALL"], [OPERATOR, ORG, "OPERATOR", "SELECTED"], [VIEWER, ORG, "VIEWER", "ALL"], [ACCOUNTANT, ORG, "ACCOUNTANT", "ALL"], [FOREIGN, OTHER, "OWNER", "ALL"]] as const) {
            await db.profile.create({ data: { id: profileId, email: `${profileId}@example.invalid` } });
            const member = await db.membership.create({ data: { profileId, organizationId, role, clientScope } });
            if (role === "OPERATOR") await db.membershipClient.create({ data: { membershipId: member.id, clientId: "c_alog_1", organizationId } });
        }
    });
    afterAll(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); await db?.$disconnect(); });

    it("titular y operador asignado reciben sólo el pase; nadie más llega a ARCA", async () => {
        for (const as of [OWNER, OPERATOR]) {
            const ok = await enter(as, "c_alog_1");
            expect([ok.status, ok.cache, ok.calls]).toEqual([200, "private, no-store", 3]);
            expect(ok.html).toContain('action="https://portalcf.cloud.afip.gob.ar/portal/login"');
            expect(ok.html).toContain('name="token" value="PASE&quot;1+/="');
            expect(ok.html).not.toContain(PASSWORD);
        }
        expect(await enter(OPERATOR, "c_alog_2")).toMatchObject({ status: 404, calls: 0 });
        expect(await enter(VIEWER, "c_alog_1")).toMatchObject({ status: 403, calls: 0 });
        expect(await enter(ACCOUNTANT, "c_alog_1")).toMatchObject({ status: 403, calls: 0 });
        expect(await enter(FOREIGN, "c_alog_1")).toMatchObject({ status: 404, calls: 0 });
        expect(await enter(OWNER, "c_alog_1", "cross-site")).toMatchObject({ status: 403, calls: 0 });
        expect(await enter(OWNER, "c_alog_3")).toMatchObject({ status: 409, calls: 0 });
    });
    it("el botón se ofrece sólo a quien puede y con clave guardada", async () => {
        const offered = async (as: string) => { H.sub = as; return (await loadSidebarData())!.clients.map((c) => [c.id, c.arca]); };
        expect(await offered(OWNER)).toEqual([["c_alog_1", true], ["c_alog_2", true], ["c_alog_3", false]]);
        expect(await offered(OPERATOR)).toEqual([["c_alog_1", true]]);
        expect((await offered(VIEWER)).some(([, arca]) => arca)).toBe(false);
    });
    it("una clave rechazada no se vuelve a probar hasta que se cambia, y la auditoría no guarda secretos", async () => {
        end = "rejected";
        expect(await enter(OWNER, "c_alog_2")).toMatchObject({ status: 502, calls: 3 });
        end = "pass";
        expect(await enter(OWNER, "c_alog_2")).toMatchObject({ status: 409, calls: 0 });
        await db.arcaClientCredential.updateMany({ where: { clientId: "c_alog_2" }, data: { envelope: seal("c_alog_2") } });
        expect(await enter(OWNER, "c_alog_2")).toMatchObject({ status: 200, calls: 3 });
        const audit = await db.auditLog.findMany({ where: { organizationId: ORG, action: "client.arca_login" }, orderBy: { createdAt: "asc" } });
        expect(audit.map((a) => [a.actorProfileId, a.targetId, (a.metadata as { status: string }).status])).toEqual([[OWNER, "c_alog_1", "OK"], [OPERATOR, "c_alog_1", "OK"], [OWNER, "c_alog_2", "REJECTED"], [OWNER, "c_alog_2", "OK"]]);
        for (const secret of [PASSWORD, LOGIN, "PASE", "FIRMA"]) expect(JSON.stringify(audit)).not.toContain(secret);
    });
});
