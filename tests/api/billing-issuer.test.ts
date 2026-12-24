import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ claims: null as unknown, db: null as unknown, verify: vi.fn(), choose: vi.fn(), enable: vi.fn(), suggest: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => H.claims }));
vi.mock("@/lib/prisma", () => ({ get default() { return H.db; } }));
vi.mock("@/lib/arca-billing/issuer", () => ({ verifyIssuer: H.verify, chooseIssuerPoint: H.choose, issuerViews: async () => [], setIssuerEnabled: H.enable }));
vi.mock("@/lib/arca-billing/print-suggestion", () => ({ suggestPrint: H.suggest }));

import { claimsFor, freshDbMock, freshRecorder, makeWorld, SUB_ACCOUNTANT_A, SUB_ADMIN_A, SUB_OWNER_A, SUB_OWNER_B, SUB_VIEWER_A, wireDb } from "./_harness";
import { GET, PATCH, POST, PUT } from "@/app/api/clients/[id]/billing-issuer/route";

const call = (handler: typeof POST, body: unknown, id = "c_a") => handler(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

let world: ReturnType<typeof makeWorld>;
beforeEach(() => {
    const db = freshDbMock();
    world = makeWorld();
    wireDb(db, world, freshRecorder());
    H.db = db;
    H.claims = claimsFor(SUB_OWNER_A);
    H.verify.mockReset();
    H.choose.mockReset();
    H.enable.mockReset();
});

describe("alta de emisores: quién puede", () => {
    it.each([["titular", SUB_OWNER_A], ["administrador", SUB_ADMIN_A]])("%s comprueba y elige el punto", async (_, sub) => {
        H.claims = claimsFor(sub);
        expect((await call(POST, { service: "WSFE" })).status).toBe(200);
        expect((await call(PUT, { service: "WSFEX", point: 7 })).status).toBe(200);
        expect(H.verify).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c_a", targetCuit: expect.stringMatching(/^\d{11}$/) }), sub, "WSFE");
        expect(H.choose).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c_a" }), sub, "WSFEX", 7);
    });
    it("Operador: sólo en sus clientes asignados", async () => {
        const member = world.memberships.find((m) => m.profileId === SUB_ACCOUNTANT_A)!;
        Object.assign(member, { role: "OPERATOR", clientScope: "SELECTED", modules: ["IVA"], clientIds: ["c_a"] });
        H.claims = claimsFor(SUB_ACCOUNTANT_A);
        expect((await call(POST, { service: "WSFE" })).status).toBe(200);
        member.clientIds = [];
        expect((await call(POST, { service: "WSFE" })).status).toBe(404);
        expect(H.verify).toHaveBeenCalledTimes(1);
    });
    it.each([["sólo lectura", SUB_VIEWER_A, 403], ["otra organización", SUB_OWNER_B, 404], ["sin sesión", null, 401]] as const)("%s: no", async (_, sub, status) => {
        H.claims = claimsFor(sub);
        expect((await call(POST, { service: "WSFE" })).status).toBe(status);
        expect((await call(PUT, { service: "WSFE", point: 1 })).status).toBe(status);
        expect(H.verify).not.toHaveBeenCalled();
        expect(H.choose).not.toHaveBeenCalled();
    });
    it("sólo el titular activa la emisión real, del país o de exportación", async () => {
        H.claims = claimsFor(SUB_ADMIN_A);
        expect((await call(PATCH, { service: "WSFE", enabled: true })).status).toBe(403);
        H.claims = claimsFor(SUB_OWNER_A);
        expect((await call(PATCH, { service: "WSFEX" })).status).toBe(422);
        expect(H.enable).not.toHaveBeenCalled();
        expect((await call(PATCH, { service: "WSFE", enabled: true, print: {} })).status).toBe(200);
        expect((await call(PATCH, { service: "WSFEX", enabled: true, print: {} })).status).toBe(200);
        expect(H.enable.mock.calls.map((c) => c[2])).toEqual(["WSFE", "WSFEX"]);
    });
    it("los datos impresos se proponen sólo al titular", async () => {
        H.suggest.mockReset().mockResolvedValue({ grossIncome: "", activityStart: "2025-03-01", note: "" });
        const get = (id = "c_a") => GET(new Request("http://localhost/x"), { params: Promise.resolve({ id }) });
        for (const [sub, status] of [[SUB_ADMIN_A, 403], [SUB_VIEWER_A, 403], [SUB_OWNER_B, 404]] as const) { H.claims = claimsFor(sub); expect((await get()).status).toBe(status); }
        expect(H.suggest).not.toHaveBeenCalled();
        H.claims = claimsFor(SUB_OWNER_A);
        expect(await (await get()).json()).toMatchObject({ activityStart: "2025-03-01" });
        expect(H.suggest).toHaveBeenCalledWith(expect.objectContaining({ clientId: "c_a", targetCuit: expect.stringMatching(/^\d{11}$/) }));
    });
    it("rechaza un servicio desconocido", async () => {
        expect((await call(POST, { service: "wsfe" })).status).toBe(422);
        expect((await call(POST, null)).status).toBe(422);
    });
});
