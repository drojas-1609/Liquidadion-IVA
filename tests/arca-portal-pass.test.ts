import { afterEach, describe, expect, it, vi } from "vitest";
import { portalPass } from "@/lib/arca-sync/portal-pass";
import { fakeArcaLogin, type LoginEnd } from "./helpers/fake-arca-login";

const CUIT = "20111111112", PASSWORD = "clave & de+prueba";
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
afterEach(() => { warn.mockClear(); vi.unstubAllGlobals(); });
const enter = async (end: LoginEnd, password = PASSWORD, cuit = CUIT) => {
    const fake = fakeArcaLogin(CUIT, PASSWORD, () => end);
    vi.stubGlobal("fetch", fake.handler);
    return { result: await portalPass({ cuit, password }), sent: fake.sent, log: warn.mock.calls.flat().join("\n") };
};

describe("pase del portal de ARCA", () => {
    it("entra con un solo intento y devuelve los campos firmados, sin la clave", async () => {
        const { result, sent } = await enter("pass");
        expect(result).toEqual({ ok: true, action: "https://portalcf.cloud.afip.gob.ar/portal/login", fields: [["token", 'PASE"1+/='], ["sign", "FIRMA"]] });
        expect(sent).toHaveLength(3);
        expect(sent[2].cookie).toBe("JSESSIONID=s1");
        expect(sent[2].body).not.toContain("username");
    });
    it.each([["rejected", "REJECTED", 3], ["change", "CHANGE", 3], ["captcha", "VERIFICATION", 2], ["elsewhere", "UNAVAILABLE", 3], ["unknown", "UNAVAILABLE", 3]] as const)("%s: informa %s y no reintenta", async (end, error, calls) => {
        const { result, sent, log } = await enter(end);
        expect(result).toEqual({ ok: false, error });
        expect(sent).toHaveLength(calls);
        for (const secret of [PASSWORD, encodeURIComponent(PASSWORD), CUIT, "secreto"]) expect(log).not.toContain(secret);
    });
    it("un CUIT que ARCA no reconoce no llega a mandar la clave", async () => {
        const { result, sent } = await enter("pass", PASSWORD, "20222222223");
        expect([result, sent.length, sent.some((s) => s.body.includes("password"))]).toEqual([{ ok: false, error: "REJECTED" }, 2, false]);
    });
});
