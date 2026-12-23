import "server-only";
import { createHash, X509Certificate } from "node:crypto";
import { LookupFailure, postSoap } from "../arca-padron/http";
import { defaultLookupDeps, issueTicket, type LookupDeps } from "../arca-padron/service";
import { postgresTicketStore, TicketStoreFailure, TicketUnavailable, type SharedTicketStore } from "../arca-padron/ticket-store";
import { child, childText, childrenNamed, escapeXml, find, parseXml, soapBody, XmlParseError, SOAP_NAMESPACE } from "../arca-padron/xml";
import type { ArcaEnvironment } from "../arca-padron/padron";
import type { BillingService } from "./services";

/**
 * Comprueba si un cliente ya habilitó al estudio para facturar en su nombre: pide a ARCA sus puntos de venta.
 * Sólo consulta; no solicita CAE. Fuentes: manual WSFEv1 v4.8 (códigos 600, 601 y 602; FEParamGetPtosVenta)
 * y manual WSFEXv1 v3.1.1 (códigos 1000 y 1001; FEXGetPARAM_PtoVenta).
 */
const SERVICES = {
    WSFE: { wsaa: "wsfe", ns: "http://ar.gov.afip.dif.FEV1/", path: "wsfev1", method: "FEParamGetPtosVenta", list: "ResultGet", row: "PtoVenta", nro: "Nro", blocked: "Bloqueado", ended: "FchBaja" },
    WSFEX: { wsaa: "wsfex", ns: "http://ar.gov.afip.dif.fexv1/", path: "wsfexv1", method: "FEXGetPARAM_PtoVenta", list: "FEXResultGet", row: "ClsFEXResponse_PtoVenta", nro: "Pve_Nro", blocked: "Pve_Bloqueado", ended: "Pve_FchBaja" },
} as const;
const HOSTS: Readonly<Record<ArcaEnvironment, string>> = { homologacion: "https://wswhomo.afip.gov.ar", produccion: "https://servicios1.afip.gov.ar" };

export type IssuerStatus = "OK" | "NO_POINTS" | "NOT_DELEGATED";
export type IssuerCheck =
    | { kind: "RESULT"; status: IssuerStatus; points: number[] }
    | { kind: "NOT_CONFIGURED" }
    /** ARCA no dio el permiso para este servicio: el certificado del estudio todavía no lo tiene asociado. */
    | { kind: "CERTIFICATE" }
    | { kind: "RETRY_LATER"; seconds: number }
    | { kind: "ERROR"; code: string };

/** CUIT titular del certificado: a quien delegan los clientes. */
export function certificateCuit(certPem: string | undefined = process.env.ARCA_WSAA_CERT_PEM): string | null {
    try { return /^serialNumber=CUIT (\d{11})$/m.exec(new X509Certificate(certPem ?? "").subject)?.[1] ?? null; } catch { return null; }
}

export function parsePoints(xml: string, service: BillingService): Extract<IssuerCheck, { kind: "RESULT" | "ERROR" }> {
    const s = SERVICES[service];
    const response = child(soapBody(parseXml(xml)), `${s.method}Response`);
    const result = child(response, `${s.method}Result`);
    if (!result || response?.namespaceUri !== s.ns) return { kind: "ERROR", code: "INVALID_RESPONSE" };
    const code = childText(service === "WSFE" ? find(child(result, "Errors"), "Err") : child(result, "FEXErr"), service === "WSFE" ? "Code" : "ErrCode");
    if (code === "601" || code === "1001") return { kind: "RESULT", status: "NOT_DELEGATED", points: [] };
    if (code !== null && code !== "0" && code !== "602") return { kind: "ERROR", code: /^\d{1,6}$/.test(code) ? code : "INVALID_RESPONSE" };
    const points = childrenNamed(child(result, s.list), s.row)
        // ARCA informa la baja como fecha; sin baja viene vacía o con el texto «NULL».
        .filter((p) => childText(p, s.blocked) === "N" && /^(NULL)?$/i.test(childText(p, s.ended) ?? "") && (service === "WSFEX" || /^CAE(?!A)/.test(childText(p, "EmisionTipo") ?? "")))
        .map((p) => Number(childText(p, s.nro)))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 99998);
    const unique = [...new Set(points)].sort((a, b) => a - b);
    return { kind: "RESULT", status: unique.length ? "OK" : "NO_POINTS", points: unique };
}

export async function checkIssuer(
    input: { cuit: string; service: BillingService },
    deps: LookupDeps = defaultLookupDeps(),
    storeFor?: (scope: string) => SharedTicketStore,
): Promise<IssuerCheck> {
    const { config } = deps;
    if (!config.configured || !config.ticketScope || !(storeFor || config.cacheKeys)) return { kind: "NOT_CONFIGURED" };
    const s = SERVICES[input.service];
    let stage: "TICKET" | "SERVICE" = "TICKET";
    try {
        const scope = createHash("sha256").update(`${config.ticketScope}|${s.wsaa}`).digest("hex");
        const store = storeFor ? storeFor(scope) : postgresTicketStore(scope, config.cacheKeys!);
        const ticket = await store.getOrIssue(() => issueTicket(deps, config, s.wsaa));
        stage = "SERVICE";
        const auth = `<Auth><Token>${escapeXml(ticket.token)}</Token><Sign>${escapeXml(ticket.sign)}</Sign><Cuit>${input.cuit}</Cuit></Auth>`;
        const xml = await postSoap(deps, `${HOSTS[config.environment]}/${s.path}/service.asmx`, `<?xml version="1.0" encoding="UTF-8"?><Envelope xmlns="${SOAP_NAMESPACE}"><Body><${s.method} xmlns="${s.ns}">${auth}</${s.method}></Body></Envelope>`, s.ns + s.method);
        return parsePoints(xml, input.service);
    } catch (error) {
        if (error instanceof TicketUnavailable) return { kind: "RETRY_LATER", seconds: Math.max(1, Math.ceil((error.retryAt - deps.nowMs()) / 1000)) };
        // Sólo etapa y códigos: sin esto una falla de conexión no deja rastro.
        if (error instanceof LookupFailure) console.warn("[arca-billing] check failure", { service: input.service, stage, code: error.code, ...error.diagnostic });
        if (error instanceof LookupFailure) return stage === "TICKET" && error.code === "AUTH" ? { kind: "CERTIFICATE" } : { kind: "ERROR", code: error.code };
        if (error instanceof XmlParseError) return { kind: "ERROR", code: "INVALID_RESPONSE" };
        if (error instanceof TicketStoreFailure) return { kind: "ERROR", code: "STORE_UNAVAILABLE" };
        throw error;
    }
}
