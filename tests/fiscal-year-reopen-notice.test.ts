import { describe, it, expect, vi } from "vitest";
import { noticeRecipientAllowed, sendNotice } from "@/lib/mail/notice-mailer";
import { parseReopenReason, reopenNotice } from "@/lib/accounting/fiscal-year-reopen";
import { ValidationError } from "@/lib/auth/errors";

const ENV = { NOTICE_EMAIL_API_KEY: "clave-sintetica", NOTICE_EMAIL_FROM: "Estudio <avisos@example.test>", NOTICE_EMAIL_ALLOWLIST: "*@example.test" };
const N = { to: "firmante@example.test", subject: "s", text: "línea <b>\notra" };

describe("aviso por correo (Resend)", () => {
    it("sin clave o remitente no envía; fuera de la lista tampoco", async () => {
        const f = vi.fn();
        expect(await sendNotice(N, { ...ENV, NOTICE_EMAIL_API_KEY: "" }, f)).toBe("NOT_CONFIGURED");
        expect(await sendNotice(N, { ...ENV, NOTICE_EMAIL_FROM: undefined }, f)).toBe("NOT_CONFIGURED");
        expect(await sendNotice({ ...N, to: "otro@example.invalid" }, ENV, f)).toBe("BLOCKED_RECIPIENT");
        expect(await sendNotice(N, { ...ENV, NOTICE_EMAIL_ALLOWLIST: "" }, f)).toBe("BLOCKED_RECIPIENT");
        expect(f).not.toHaveBeenCalled();
        expect(noticeRecipientAllowed("A+x@EXAMPLE.test", { NOTICE_EMAIL_ALLOWLIST: "a+*@example.test" })).toBe(true);
    });
    it("envía con la clave en el encabezado y el HTML escapado; un error del proveedor es FAILED", async () => {
        const f = vi.fn().mockResolvedValue({ ok: true });
        expect(await sendNotice(N, ENV, f)).toBe("SENT");
        const [url, init] = f.mock.calls[0];
        expect(url).toBe("https://api.resend.com/emails");
        expect(init.headers.Authorization).toBe("Bearer clave-sintetica");
        const body = JSON.parse(init.body);
        expect(body).toMatchObject({ from: ENV.NOTICE_EMAIL_FROM, to: [N.to], subject: "s", text: N.text });
        expect(body.html).toContain("línea &lt;b&gt;");
        expect(await sendNotice(N, ENV, vi.fn().mockResolvedValue({ ok: false }))).toBe("FAILED");
        expect(await sendNotice(N, ENV, vi.fn().mockRejectedValue(new Error("red")))).toBe("FAILED");
    });
});

describe("reapertura: motivo y texto del aviso", () => {
    it("el motivo es obligatorio (10 a 1000 caracteres)", () => {
        expect(() => parseReopenReason({ reason: "corto" })).toThrow(ValidationError);
        expect(() => parseReopenReason({ reason: "x".repeat(1001) })).toThrow(ValidationError);
        expect(() => parseReopenReason(null)).toThrow(ValidationError);
        expect(parseReopenReason({ reason: "  falta una factura de diciembre  " })).toBe("falta una factura de diciembre");
    });
    it("el aviso dice cliente, ejercicio, quién, cuándo y por qué; sin importes", () => {
        const n = reopenNotice({
            to: "firmante@example.test", auditorName: "Contadora Sintética", clientName: "CLIENTE SINTETICO", clientCuit: "20700000134",
            fyName: "Ejercicio 1993", startDate: new Date("1993-01-01T00:00:00Z"), endDate: new Date("1993-12-31T00:00:00Z"),
            actor: "Usuario Sintético", reopenedAt: new Date("1994-03-10T15:30:00Z"), reason: "falta una factura de diciembre",
        });
        expect(n.subject).toBe("Reapertura del ejercicio «Ejercicio 1993» · CLIENTE SINTETICO");
        for (const t of ["Contadora Sintética:", "CUIT 20700000134", "del 01/01/1993 al 31/12/1993", "Reabierto por: Usuario Sintético", "falta una factura de diciembre", "10/3/94"]) expect(n.text).toContain(t);
        expect(n.text).not.toMatch(/\$|\d+,\d{2}/);
    });
});
