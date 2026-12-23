/**
 * Ingreso directo a ARCA desde la app: el servidor inicia la sesión con la clave guardada y devuelve sólo el pase
 * (los campos firmados que ARCA le entrega al navegador para entrar al portal). La clave nunca sale del servidor.
 * Un único intento, sin reintentos: ARCA bloquea la clave por ingresos fallidos.
 */
import type { FiscalCredential } from "./credential-crypto";

export const ARCA_LOGIN = "https://auth.afip.gob.ar/contribuyente_/login.xhtml";
const AUTH = "https://auth.afip.gob.ar", PORTAL = "https://portalcf.cloud.afip.gob.ar";

export type PassError = "REJECTED" | "CHANGE" | "VERIFICATION" | "UNAVAILABLE";
export type PortalPass = { ok: true; action: string; fields: Array<[string, string]> } | { ok: false; error: PassError };

type Input = { name: string; type: string; value: string; disabled: boolean };
type Form = { action: string; inputs: Input[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string) => text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex, dec, name) =>
    name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)));
const attributes = (tag: string) => Object.fromEntries([...tag.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)]
    .slice(1).map((m) => [m[1].toLowerCase(), decode(m[2] ?? m[3] ?? m[4] ?? "")]));

export function readForms(html: string, base: string): Form[] {
    return [...html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)].map((m) => ({
        action: new URL(attributes(m[0].slice(0, m[0].indexOf(">") + 1)).action || base, base).href,
        inputs: [...m[1].matchAll(/<(?:input|button)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)].map(([tag]) => {
            const a = attributes(tag);
            return { name: a.name ?? "", type: (a.type ?? (/^<button/i.test(tag) ? "submit" : "text")).toLowerCase(), value: a.value ?? "", disabled: "disabled" in a };
        }),
    }));
}

const REFUSED = /(clave|usuario|contraseña|cui[tl])[^.]{0,60}(incorrect|inválid|bloquead|suspendid)/i;
const visibleText = (html: string) => decode(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");

export async function portalPass(credential: FiscalCredential, signal = AbortSignal.timeout(20_000)): Promise<PortalPass> {
    const cookies = new Map<string, string>();
    /** Sólo habla con el ingreso de ARCA: una redirección a otro sitio se devuelve sin seguirla. */
    const send = async (url: string, body?: URLSearchParams) => {
        for (let hop = 0; hop < 6; hop++) {
            if (new URL(url).origin !== AUTH) return { url, status: 302, html: "" };
            const res: Response = await fetch(url, {
                method: body ? "POST" : "GET", body, redirect: "manual", signal,
                headers: { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
            });
            for (const cookie of res.headers.getSetCookie()) { const [, k, v] = /^([^=;]+)=([^;]*)/.exec(cookie) ?? []; if (k) cookies.set(k.trim(), v); }
            const location = res.headers.get("location");
            if (res.status < 300 || res.status >= 400 || !location) return { url, status: res.status, html: await res.text() };
            url = new URL(location, url).href; body = undefined;
        }
        throw new Error("ARCA_REDIRECTS");
    };
    const submit = (form: Form, button: RegExp, filled: (input: Input) => string | undefined) => {
        const body = new URLSearchParams();
        for (const input of form.inputs) {
            if (!input.name || input.disabled || (input.type === "submit" && !button.test(`${input.name} ${input.value}`)) || ["button", "reset", "image"].includes(input.type)) continue;
            body.append(input.name, filled(input) ?? input.value);
        }
        return send(form.action, body);
    };
    const stop = (error: PassError, step: string, page: { url: string; status: number; html: string }): PortalPass => {
        // Sólo la estructura de la pantalla: nunca valores, textos ni parámetros.
        const where = new URL(page.url), forms = readForms(page.html, page.url).map((f) => `${new URL(f.action).host}${new URL(f.action).pathname.split(";")[0]}[${f.inputs.map((i) => `${i.name}:${i.type}`).join(",")}]`);
        console.warn(`[arca-login] ${error} step=${step} status=${page.status} at=${where.host}${where.pathname.split(";")[0]} forms=${forms.join(" ").slice(0, 600)}`);
        return { ok: false, error };
    };

    const first = await send(ARCA_LOGIN), user = readForms(first.html, first.url).find((f) => f.inputs.some((i) => i.name === "F1:username"));
    if (!user || new URL(user.action).origin !== AUTH) return stop("UNAVAILABLE", "cuit", first);
    const second = await submit(user, /siguiente/i, (i) => i.name === "F1:username" ? credential.cuit : undefined);
    const access = readForms(second.html, second.url).find((f) => f.inputs.some((i) => i.type === "password"));
    if (!access || new URL(access.action).origin !== AUTH) return stop(REFUSED.test(visibleText(second.html)) ? "REJECTED" : "UNAVAILABLE", "clave", second);
    if (access.inputs.some((i) => /captcha/i.test(i.name) && i.type !== "hidden")) return stop("VERIFICATION", "clave", second);
    const last = await submit(access, /ingresar/i, (i) => i.type === "password" ? credential.password : undefined);

    const pass = readForms(last.html, last.url).find((f) => new URL(f.action).origin === PORTAL);
    const fields = pass?.inputs.filter((i) => i.name && i.type === "hidden").map((i): [string, string] => [i.name, i.value]) ?? [];
    if (pass && fields.length) return { ok: true, action: pass.action, fields };
    const text = visibleText(last.html);
    if (REFUSED.test(text)) return stop("REJECTED", "ingreso", last);
    if (/captcha|segundo factor|token de seguridad|código de verificación/i.test(text)) return stop("VERIFICATION", "ingreso", last);
    if (/(cambi|modific|actualiz)\w*\s+(la|tu|su)\s+(clave|contraseña)/i.test(text)) return stop("CHANGE", "ingreso", last);
    return stop("UNAVAILABLE", "ingreso", last);
}
