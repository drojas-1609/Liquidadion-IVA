import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { proxy } from "@/proxy";
import { driveCronPath, driveAuthorized } from "@/lib/drive/cron-auth";

// La tarea programada no tiene sesión de usuario: el proxy no debe ni consultarla.
const resolveProxySession = vi.hoisted(() => vi.fn(async () => ({ response: NextResponse.next(), isAuthenticated: false })));
vi.mock("@/lib/supabase/proxy-session", () => ({ resolveProxySession }));
afterEach(() => { vi.unstubAllEnvs(); resolveProxySession.mockClear(); });

const TOKEN = "t".repeat(40);
const call = (authorization?: string) =>
    proxy(new NextRequest(`https://app.example.invalid${driveCronPath}`, { method: "POST", headers: authorization ? { authorization } : {} }));

describe("respaldo a Drive · tarea programada a través del proxy", () => {
    it("con el token correcto pasa a la ruta sin sesión de usuario", async () => {
        vi.stubEnv("DRIVE_BACKUP_CRON_TOKEN", TOKEN);
        const res = await call(`Bearer ${TOKEN}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("x-middleware-next")).toBe("1");
        expect(resolveProxySession).not.toHaveBeenCalled();
    });
    it("sin token, con otro token o sin token configurado: 401", async () => {
        vi.stubEnv("DRIVE_BACKUP_CRON_TOKEN", TOKEN);
        expect((await call()).status).toBe(401);
        expect((await call(`Bearer ${"x".repeat(40)}`)).status).toBe(401);
        vi.stubEnv("DRIVE_BACKUP_CRON_TOKEN", "corto");
        expect((await call("Bearer corto")).status).toBe(401);
    });
    it("el chequeo exige POST, 32 caracteres o más y el token exacto", () => {
        vi.stubEnv("DRIVE_BACKUP_CRON_TOKEN", TOKEN);
        const req = (authorization?: string, method = "POST") => new Request(`https://app.example.invalid${driveCronPath}`, { method, headers: authorization ? { authorization } : {} });
        expect(driveAuthorized(req(`Bearer ${TOKEN}`))).toBe(true);
        expect(driveAuthorized(req(`Bearer ${TOKEN}x`))).toBe(false);
        expect(driveAuthorized(req())).toBe(false);
        expect(driveAuthorized(req(`Bearer ${TOKEN}`, "GET"))).toBe(false);
    });
});
