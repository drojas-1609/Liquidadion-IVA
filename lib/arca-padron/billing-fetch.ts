import https from "node:https";
import { Readable } from "node:stream";

/**
 * El servidor de facturación de producción de ARCA elige, si se lo ofrecen, un intercambio DHE de 1024 bits que
 * OpenSSL 3 rechaza (ERR_SSL_DH_KEY_TOO_SMALL, visto el 23/12/2026). También acepta AES-GCM sin DHE: se ofrece
 * sólo eso. El nivel de seguridad y la validación del certificado quedan como vienen.
 */
const HOST = "servicios1.afip.gov.ar";
export const BILLING_CIPHERS = "ECDHE+AESGCM:RSA+AESGCM";

export const arcaFetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.host !== HOST) return fetch(input, init);
    return new Promise((resolve, reject) => {
        // Misma forma que fetch: postSoap lee el código de red en «cause».
        const failed = (cause: Error) => reject(new TypeError("fetch failed", { cause }));
        const request = https.request(url, {
            method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), signal: init?.signal ?? undefined, ciphers: BILLING_CIPHERS,
        }, (res) => {
            // https no sigue redirecciones: llegan como respuesta fallida.
            res.on("error", failed);
            resolve(new Response(res.statusCode === 204 ? null : Readable.toWeb(res) as ReadableStream, { status: res.statusCode, headers: { "Content-Type": res.headers["content-type"] ?? "" } }));
        });
        request.on("error", failed);
        request.end(init?.body as string | undefined);
    });
};
