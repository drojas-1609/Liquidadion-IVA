/** «Entrar con Face ID»: cliente real de Supabase contra un servidor simulado. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ jar: new Map<string, string>(), claims: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({
  getAll: () => [...H.jar].map(([name, value]) => ({ name, value })),
  set: (name: string, value: string) => { if (value) H.jar.set(name, value); else H.jar.delete(name); },
}) }));
vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
vi.mock("@/lib/auth/claims", () => ({ getAuthClaims: async () => H.claims }));

import { finishPasskeyLogin, startPasskeyLogin } from "@/app/login/actions";
import { finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from "@/app/(app)/settings/face-id/actions";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u1", exp: 4102444800 })}.${b64("firma")}`;
const session = (id = "u1") => ({ access_token: token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, user: { id, email: "a@example.invalid" } });
const calls: { path: string; body: unknown; auth: string | null }[] = [];
let answer: Record<string, [number, unknown]> = {};
const credential = { id: "c" } as never;

beforeEach(() => {
  H.jar.clear(); H.claims = { sub: "u1", email: "a@example.invalid" }; calls.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://prueba.example.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "clave-publica-sintetica-000");
  answer = {
    "/passkeys/authentication/options": [200, { challenge_id: "d1", options: { challenge: "AA" }, expires_at: 1 }],
    "/passkeys/authentication/verify": [200, session()],
    "/passkeys/registration/options": [200, { challenge_id: "d2", options: { challenge: "BB" }, expires_at: 1 }],
    "/passkeys/registration/verify": [200, { id: "k1", created_at: "2026-12-23T00:00:00Z" }],
    "/token": [200, session()],
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace("/auth/v1", "");
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init.headers).get("authorization") });
    const [status, body] = answer[path] ?? [404, { code: "not_found", msg: "x" }];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("ingreso", () => {
  it("crea la sesión recién cuando Supabase verifica la firma, y sólo vuelve a direcciones propias", async () => {
    expect(await startPasskeyLogin()).toEqual({ error: null, challengeId: "d1", options: { challenge: "AA" } });
    expect(H.jar.size).toBe(0);
    expect(await finishPasskeyLogin("d1", credential, "/clients")).toEqual({ error: null, next: "/clients" });
    expect(calls.at(-1)?.body).toEqual({ challenge_id: "d1", credential: { id: "c" } });
    expect([...H.jar.keys()].some((k) => k.includes("auth-token"))).toBe(true);
    expect((await finishPasskeyLogin("d1", credential, "https://malo.example")).next).toBe("/");
  });

  it("firma rechazada o función apagada: sin sesión y con un mensaje claro", async () => {
    answer["/passkeys/authentication/verify"] = [400, { code: "webauthn_verification_failed", message: "x" }];
    const bad = await finishPasskeyLogin("d1", credential, "/");
    expect(bad.error).toMatch(/contraseña/); expect(bad.next).toBeUndefined(); expect(H.jar.size).toBe(0);
    answer["/passkeys/authentication/options"] = [404, { code: "passkey_disabled", message: "x" }];
    expect((await startPasskeyLogin()).error).toMatch(/todavía no está habilitado/);
  });
});

describe("activación", () => {
  it("exige sesión y la contraseña de esa misma persona antes de pedir el desafío", async () => {
    const asked = () => calls.some((c) => c.path.startsWith("/passkeys/"));
    H.claims = null;
    expect((await startPasskeyRegistration("x")).error).toMatch(/sesión/);
    expect((await finishPasskeyRegistration("d2", credential)).error).toMatch(/sesión/);
    expect((await removePasskey("k1")).error).toMatch(/sesión/);
    H.claims = { sub: "u1", email: "a@example.invalid" };
    answer["/token"] = [400, { code: "invalid_credentials", message: "x" }];
    expect((await startPasskeyRegistration("mala")).error).toBe("La contraseña no es correcta.");
    answer["/token"] = [200, session("otra")];
    expect((await startPasskeyRegistration("x")).error).toBe("La contraseña no es correcta.");
    expect(asked()).toBe(false);
  });

  it("con la contraseña correcta registra el acceso con la sesión de la persona", async () => {
    expect(await startPasskeyRegistration("buena")).toMatchObject({ error: null, challengeId: "d2" });
    expect(await finishPasskeyRegistration("d2", credential)).toEqual({ error: null });
    expect(calls.at(-1)).toMatchObject({ path: "/passkeys/registration/verify", auth: `Bearer ${token}` });
  });
});
