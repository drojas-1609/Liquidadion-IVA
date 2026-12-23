import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { arcaFetch, BILLING_CIPHERS } from "@/lib/arca-padron/billing-fetch";
import { postSoap } from "@/lib/arca-padron/http";

afterEach(() => vi.restoreAllMocks());
const URL_PROD = "https://servicios1.afip.gov.ar/wsfev1/service.asmx";
const post = () => postSoap({ fetchImpl: arcaFetch, timeoutMs: 1000 }, URL_PROD, "<a/>", "accion");
function answer(status: number, text: string) {
    const sent: string[] = [];
    const spy = vi.spyOn(https, "request").mockImplementation(((_url: URL, _options: https.RequestOptions, done: (res: unknown) => void) => {
        const request = new EventEmitter() as EventEmitter & { end: (body: string) => void };
        request.end = (body) => { sent.push(body); done(Object.assign(Readable.from([Buffer.from(text)]), { statusCode: status, headers: { "content-type": "text/xml" } })); };
        return request;
    }) as never);
    return { spy, sent };
}

describe("conexión con el servidor de facturación de ARCA", () => {
    it("no ofrece DHE ni baja la seguridad", async () => {
        expect(BILLING_CIPHERS).not.toMatch(/SECLEVEL/);
        expect(() => tls.createSecureContext({ ciphers: BILLING_CIPHERS })).not.toThrow();
        const { spy, sent } = answer(200, "<ok/>");
        expect(await post()).toBe("<ok/>");
        const options = spy.mock.calls[0][1] as unknown as https.RequestOptions;
        expect(options).toMatchObject({ method: "POST", ciphers: BILLING_CIPHERS, headers: { soapaction: "accion" } });
        expect(options.rejectUnauthorized).toBeUndefined();
        expect(sent).toEqual(["<a/>"]);
    });
    it("una redirección o un error del servidor no pasan por respuesta válida", async () => {
        answer(302, "");
        await expect(post()).rejects.toMatchObject({ code: "UNAVAILABLE", diagnostic: { httpStatus: 302 } });
    });
    it("conserva el código de la falla de red", async () => {
        vi.spyOn(https, "request").mockImplementation((() => {
            const request = new EventEmitter() as EventEmitter & { end: () => void };
            request.end = () => { request.emit("error", Object.assign(new Error("x"), { code: "ECONNRESET" })); };
            return request;
        }) as never);
        await expect(post()).rejects.toMatchObject({ code: "UNAVAILABLE", diagnostic: { networkCode: "ECONNRESET" } });
    });
    it("los demás servidores siguen por fetch", async () => {
        const request = vi.spyOn(https, "request"), usual = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("<b/>"));
        await arcaFetch("https://wsaa.afip.gov.ar/ws/services/LoginCms");
        expect(usual).toHaveBeenCalledOnce();
        expect(request).not.toHaveBeenCalled();
    });
});
