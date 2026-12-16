import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_BYTES = 8192;

// El proxy sólo comprueba el formato y la vigencia. Nunca consume ni clona
// el flujo que se reenvía a la función. Esto por sí solo NO autentica.
export function deroEnvelope(request: Request, now = Date.now()) {
    const headers = request.headers;
    const length = headers.get("content-length");
    const ts = headers.get("x-dero-time") ?? "";
    return request.method === "POST"
        && /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(headers.get("content-type") ?? "")
        && (length === null || (/^\d+$/.test(length) && Number(length) > 0 && Number(length) <= MAX_BYTES))
        && /^\d{10}$/.test(ts) && Math.abs(now - Number(ts) * 1000) <= 120000
        && /^[a-f0-9]{64}$/.test(headers.get("x-dero-signature") ?? "");
}

export function deroSignature(headers: Headers, body: string | Uint8Array, now = Date.now()) {
    const key = process.env.DERO_SALES_KEY ?? "";
    const ts = headers.get("x-dero-time") ?? "";
    const sig = headers.get("x-dero-signature") ?? "";
    if (!/^[a-f0-9]{64}$/i.test(key) || !/^\d{10}$/.test(ts)
        || Math.abs(now - Number(ts) * 1000) > 120000 || !/^[a-f0-9]{64}$/.test(sig)) return false;
    const expected = createHmac("sha256", Buffer.from(key, "hex")).update(ts + ".").update(body).digest();
    return timingSafeEqual(expected, Buffer.from(sig, "hex"));
}

function fail(code: "ENVELOPE" | "NO_STREAM" | "SIZE" | "EMPTY" | "KEY" | "SIGNATURE" | "READ") {
    console.warn("[dero] body " + code);
    return null;
}

// Único punto de autenticación del POST, antes de interpretar JSON o consultar la base.
export async function deroBody(request: Request) {
    if (!deroEnvelope(request)) return fail("ENVELOPE");
    if (!request.body || request.bodyUsed || request.body.locked) return fail("NO_STREAM");
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > MAX_BYTES) {
                await reader.cancel();
                return fail("SIZE");
            }
            chunks.push(value);
        }
        if (!size) return fail("EMPTY");
        if (!/^[a-f0-9]{64}$/i.test(process.env.DERO_SALES_KEY ?? "")) return fail("KEY");
        const bytes = Buffer.concat(chunks);
        if (!deroSignature(request.headers, bytes)) return fail("SIGNATURE");
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return fail("READ");
    } finally {
        reader.releaseLock();
    }
}
