import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ default: {} }));

import { checkIssuer, parsePoints } from "@/lib/arca-billing/issuer-check";
import { checkMessage } from "@/lib/arca-billing/issuer";
import { TicketUnavailable } from "@/lib/arca-padron/ticket-store";
import { LookupFailure } from "@/lib/arca-padron/http";
import type { LookupDeps } from "@/lib/arca-padron/service";

const soap = (body: string) => `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;
const fe = (inner: string) => soap(`<FEParamGetPtosVentaResponse xmlns="http://ar.gov.afip.dif.FEV1/"><FEParamGetPtosVentaResult>${inner}</FEParamGetPtosVentaResult></FEParamGetPtosVentaResponse>`);
const fex = (inner: string) => soap(`<FEXGetPARAM_PtoVentaResponse xmlns="http://ar.gov.afip.dif.fexv1/"><FEXGetPARAM_PtoVentaResult>${inner}</FEXGetPARAM_PtoVentaResult></FEXGetPARAM_PtoVentaResponse>`);
const p = (n: number, type = "CAE", blocked = "N", ended = "NULL") => `<PtoVenta><Nro>${n}</Nro><EmisionTipo>${type}</EmisionTipo><Bloqueado>${blocked}</Bloqueado><FchBaja>${ended}</FchBaja></PtoVenta>`;
const x = (n: number, blocked = "N", ended = "") => `<ClsFEXResponse_PtoVenta><Pve_Nro>${n}</Pve_Nro><Pve_Bloqueado>${blocked}</Pve_Bloqueado><Pve_FchBaja>${ended}</Pve_FchBaja></ClsFEXResponse_PtoVenta>`;
const err = (code: number) => `<Errors><Err><Code>${code}</Code><Msg>texto</Msg></Err></Errors>`;

describe("respuesta de ARCA sobre los puntos de venta", () => {
    it("facturas A, B y C: sólo puntos CAE, sin bloqueo ni baja", () => {
        expect(parsePoints(fe(`<ResultGet>${p(7)}${p(3)}${p(4, "CAEA")}${p(5, "CAE", "S")}${p(6, "CAE", "N", "20260101")}</ResultGet>`), "WSFE")).toEqual({ kind: "RESULT", status: "OK", points: [3, 7] });
        expect(parsePoints(fe(`<ResultGet>${p(5, "CAE", "S")}</ResultGet>`), "WSFE")).toMatchObject({ status: "NO_POINTS", points: [] });
    });
    it("distingue sin delegación, sin punto de venta y otros errores", () => {
        expect(parsePoints(fe(err(601)), "WSFE")).toMatchObject({ status: "NOT_DELEGATED" });
        expect(parsePoints(fe(err(602)), "WSFE")).toMatchObject({ status: "NO_POINTS" });
        expect(parsePoints(fe(err(600)), "WSFE")).toEqual({ kind: "ERROR", code: "600" });
        expect(parsePoints(fex("<FEXErr><ErrCode>1001</ErrCode><ErrMsg>x</ErrMsg></FEXErr>"), "WSFEX")).toMatchObject({ status: "NOT_DELEGATED" });
        expect(parsePoints(soap("<Otra/>"), "WSFE")).toEqual({ kind: "ERROR", code: "INVALID_RESPONSE" });
    });
    it("factura E: puntos propios de exportación", () => {
        expect(parsePoints(fex(`<FEXResultGet>${x(9)}${x(10, "S")}${x(11, "N", "20260101")}</FEXResultGet><FEXErr><ErrCode>0</ErrCode><ErrMsg>OK</ErrMsg></FEXErr>`), "WSFEX")).toEqual({ kind: "RESULT", status: "OK", points: [9] });
    });
});

describe("consulta", () => {
    const ticket = { token: "T<1", sign: "S", expiresAt: 9e12 };
    const deps = (fetchImpl: typeof fetch) => ({ fetchImpl, timeoutMs: 1000, nowMs: () => 0, config: { configured: true, environment: "produccion", cuitRepresentada: "20111111112", signer: async () => "AA", ticketScope: "a".repeat(64) } }) as unknown as LookupDeps;
    const store = (scopes: string[]) => (scope: string) => { scopes.push(scope); return { getOrIssue: async () => ticket, reject: async () => { throw Error("no debe descartar el permiso del estudio"); } }; };

    it("consulta en nombre del cliente, sin pedir CAE y con un permiso distinto por servicio", async () => {
        const calls: { url: string; body: string }[] = [], scopes: string[] = [];
        const d = deps((async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return new Response(url.includes("fexv1") ? fex(`<FEXResultGet>${x(9)}</FEXResultGet>`) : fe(err(601))); }) as never);
        expect(await checkIssuer({ cuit: "27222222223", service: "WSFE" }, d, store(scopes))).toMatchObject({ status: "NOT_DELEGATED" });
        expect(await checkIssuer({ cuit: "27222222223", service: "WSFEX" }, d, store(scopes))).toMatchObject({ status: "OK", points: [9] });
        expect(calls.map((c) => c.url)).toEqual(["https://servicios1.afip.gov.ar/wsfev1/service.asmx", "https://servicios1.afip.gov.ar/wsfexv1/service.asmx"]);
        expect(calls[0].body).toContain("<Token>T&lt;1</Token><Sign>S</Sign><Cuit>27222222223</Cuit>");
        expect(calls.some((c) => /FECAESolicitar|FEXAuthorize/.test(c.body))).toBe(false);
        expect(new Set(scopes).size).toBe(2);
    });
    it("explica la espera, el certificado sin asociar y la falta de configuración", async () => {
        const failing = (error: Error) => () => ({ getOrIssue: async () => { throw error; }, reject: async () => {} });
        const d = deps(vi.fn() as never);
        const wait = await checkIssuer({ cuit: "1", service: "WSFE" }, d, failing(new TicketUnavailable(7_200_000)));
        expect(wait).toEqual({ kind: "RETRY_LATER", seconds: 7200 }); expect(checkMessage(wait as never)).toMatch(/en 2 horas/);
        expect(await checkIssuer({ cuit: "1", service: "WSFE" }, d, failing(new LookupFailure("AUTH")))).toEqual({ kind: "CERTIFICATE" });
        expect(await checkIssuer({ cuit: "1", service: "WSFE" }, d, failing(new LookupFailure("TIMEOUT")))).toEqual({ kind: "ERROR", code: "TIMEOUT" });
        expect(await checkIssuer({ cuit: "1", service: "WSFE" }, { ...d, config: { configured: false, reason: "DISABLED", missing: [] } })).toEqual({ kind: "NOT_CONFIGURED" });
    });
});
