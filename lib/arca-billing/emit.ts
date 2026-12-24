import "server-only";
import { LookupFailure, postSoap } from "../arca-padron/http";
import type { ArcaEnvironment } from "../arca-padron/padron";
import type { WsaaTicket } from "../arca-padron/wsaa";
import { child, childText, childrenNamed, escapeXml, parseXml, soapBody, SOAP_NAMESPACE, XmlParseError, type XmlElement } from "../arca-padron/xml";
import { D } from "../decimal";
import type { BillingService } from "./services";
import { argentinaDay, checkIdentified, VoucherError, type Currency, type Voucher } from "./voucher";

/**
 * Pide el CAE a ARCA. El ambiente lo decide quien llama y es obligatorio: el ensayo pasa homologación y la app, el de su
 * certificado (lib/arca-billing/issue, que además exige que el titular haya activado al cliente).
 *
 * Contra duplicados, primero se reserva el número y después se pide el CAE. Si la respuesta se pierde, se consulta ese
 * mismo número; si no se puede confirmar, el error lleva la reserva y el reintento tiene que usarla, nunca una nueva.
 */
const HOSTS: Readonly<Record<ArcaEnvironment, string>> = { homologacion: "https://wswhomo.afip.gov.ar", produccion: "https://servicios1.afip.gov.ar" };
const WS = {
    WSFE: { path: "wsfev1", ns: "http://ar.gov.afip.dif.FEV1/" },
    WSFEX: { path: "wsfexv1", ns: "http://ar.gov.afip.dif.fexv1/" },
} as const;

export interface EmitDeps { environment: ArcaEnvironment; fetchImpl: typeof fetch; timeoutMs: number; nowMs: () => number; ticket: (service: "wsfe" | "wsfex") => Promise<WsaaTicket> }
/** `id`: identificador del pedido en WSFEX; repetirlo devuelve la misma autorización. */
export interface Reservation { number: number; id: number; rate: string }
export interface Authorization { number: number; cae: string; caeDue: string; rate: string; recovered: boolean }
export interface ArcaMessage { code: string; text: string }

/** ARCA contestó que no: no hay comprobante. */
export class RejectedError extends Error { constructor(readonly messages: ArcaMessage[]) { super(messages.map((m) => `${m.code}: ${m.text}`).join(" · ") || "ARCA rechazó el comprobante."); this.name = "RejectedError"; } }
/** No se sabe si ARCA lo autorizó: reintentar sólo con esta reserva. */
export class UncertainError extends Error { constructor(readonly reservation: Reservation) { super("No se pudo confirmar si ARCA autorizó el comprobante. Consultalo antes de emitir otro."); this.name = "UncertainError"; } }

const ymd = (iso: string) => iso.replaceAll("-", "");
const tag = (name: string, value: string | number) => `<${name}>${escapeXml(String(value))}</${name}>`;

function messages(result: XmlElement, ws: BillingService): ArcaMessage[] {
    const read = (e: XmlElement, code: string, msg: string) => ({ code: childText(e, code) ?? "", text: childText(e, msg) ?? "" });
    return ws === "WSFE"
        ? childrenNamed(child(result, "Errors"), "Err").map((e) => read(e, "Code", "Msg"))
        : childrenNamed(result, "FEXErr").map((e) => read(e, "ErrCode", "ErrMsg")).filter((m) => m.code !== "" && m.code !== "0");
}

async function call(deps: EmitDeps, ws: BillingService, method: string, cuit: string, args = "", authArgs = ""): Promise<XmlElement> {
    const { path, ns } = WS[ws];
    const ticket = await deps.ticket(ws === "WSFE" ? "wsfe" : "wsfex");
    const auth = `<Auth>${tag("Token", ticket.token)}${tag("Sign", ticket.sign)}${tag("Cuit", cuit)}${authArgs}</Auth>`;
    const xml = await postSoap(deps, `${HOSTS[deps.environment]}/${path}/service.asmx`, `<?xml version="1.0" encoding="UTF-8"?><Envelope xmlns="${SOAP_NAMESPACE}"><Body><${method} xmlns="${ns}">${auth}${args}</${method}></Body></Envelope>`, ns + method);
    const response = child(soapBody(parseXml(xml)), `${method}Response`);
    const result = child(response, `${method}Result`);
    if (!result || response?.namespaceUri !== ns) throw new LookupFailure("INVALID_RESPONSE");
    return result;
}

async function query(...args: Parameters<typeof call>): Promise<XmlElement> {
    const result = await call(...args);
    const found = messages(result, args[1]);
    if (found.length) throw new RejectedError(found);
    return result;
}

export interface ForeignTables { countries: { code: number; name: string }[]; kinds: { doc: string; name: string }[] }
/** Países de destino y «CUIT país» (uno por país y tipo de cliente) que acepta la factura E. */
export async function foreignTables(deps: EmitDeps, cuit: string): Promise<ForeignTables> {
    const read = async (method: string, row: string, key: string, valid: RegExp) => {
        const rows = childrenNamed(child(await query(deps, "WSFEX", method, cuit), "FEXResultGet"), row).map((r) => ({ key: childText(r, key)?.trim() ?? "", name: childText(r, "DST_Ds")?.trim() ?? "" })).filter((r) => valid.test(r.key) && r.name);
        if (!rows.length) throw new LookupFailure("INVALID_RESPONSE");
        return rows.sort((a, b) => a.name.localeCompare(b.name, "es"));
    };
    const [countries, kinds] = await Promise.all([read("FEXGetPARAM_DST_pais", "ClsFEXResponse_DST_pais", "DST_Codigo", /^\d{1,3}$/), read("FEXGetPARAM_DST_CUIT", "ClsFEXResponse_DST_cuit", "DST_CUIT", /^\d{11}$/)]);
    return { countries: countries.map((r) => ({ code: Number(r.key), name: r.name })), kinds: kinds.map((r) => ({ doc: r.key, name: r.name })) };
}

const integer = (value: string | null, max: number) => {
    if (value === null || !/^\d{1,15}$/.test(value) || Number(value) > max) throw new LookupFailure("INVALID_RESPONSE");
    return Number(value);
};

/**
 * Cotización oficial del día hábil anterior a la emisión, o a hoy si el comprobante lleva fecha futura
 * (RG 5616/2024; validaciones 10038 y 2053). Si ese día no tuvo cotización, retrocede hasta encontrarla.
 */
export async function officialRate(deps: EmitDeps, ws: BillingService, cuit: string, currency: Currency, date: string): Promise<string> {
    if (currency === "PES") return "1";
    const today = argentinaDay(deps.nowMs()), limit = date < today ? date : today;
    for (let back = 1; back <= 10; back++) {
        const day = new Date(Date.parse(limit) - back * 86_400_000).toISOString().slice(0, 10);
        let row: XmlElement | undefined;
        try {
            row = ws === "WSFE"
                ? child(await query(deps, ws, "FEParamGetCotizacion", cuit, tag("MonId", currency) + tag("FchCotiz", ymd(day))), "ResultGet")
                : child(await query(deps, ws, "FEXGetPARAM_Ctz", cuit, tag("Mon_id", currency) + tag("FchCotiz", day)), "FEXResultGet");
        } catch (error) {
            // 602 y 1020: sin datos para ese día.
            if (error instanceof RejectedError && error.messages.every((m) => m.code === "602" || m.code === "1020")) continue;
            throw error;
        }
        const rate = childText(row, ws === "WSFE" ? "MonCotiz" : "Mon_ctz") ?? "";
        const quoted = (childText(row, ws === "WSFE" ? "FchCotiz" : "Mon_fecha") ?? "").replaceAll("-", "");
        if (!/^\d{1,6}(\.\d{1,6})?$/.test(rate) || !D(rate).greaterThan(0)) continue;
        if (quoted && quoted >= ymd(limit)) throw new LookupFailure("INVALID_RESPONSE");
        return rate;
    }
    throw new VoucherError("ARCA no informó la cotización de la moneda.");
}

interface Issued { cae: string; caeDue: string; rate: string; date: string; total: string; currency: string; receiver: string; country: string | null; serviceFrom: string | null; serviceTo: string | null; net: string | null; id: string | null }

/** Lo que ARCA tiene registrado con ese número, o null si no existe. */
export async function consult(deps: EmitDeps, ws: BillingService, cuit: string, code: number, point: number, number: number): Promise<Issued | null> {
    const fe = ws === "WSFE";
    const result = fe
        ? await call(deps, ws, "FECompConsultar", cuit, `<FeCompConsReq>${tag("CbteTipo", code)}${tag("CbteNro", number)}${tag("PtoVta", point)}</FeCompConsReq>`)
        : await call(deps, ws, "FEXGetCMP", cuit, `<Cmp>${tag("Cbte_tipo", code)}${tag("Punto_vta", point)}${tag("Cbte_nro", number)}</Cmp>`);
    const found = messages(result, ws);
    if (found.length) {
        if (found.every((m) => m.code === (fe ? "602" : "1020"))) return null;
        throw new LookupFailure("INVALID_RESPONSE");
    }
    const r = child(result, fe ? "ResultGet" : "FEXResultGet");
    const get = (a: string, b: string | null) => (fe ? childText(r, a) : b && childText(r, b));
    const [cae, caeDue, total, rate] = [get("CodAutorizacion", "Cae"), get("FchVto", "Fch_venc_Cae"), get("ImpTotal", "Imp_total"), get("MonCotiz", "Moneda_ctz")];
    if (!cae || !/^\d{14}$/.test(cae) || !/^\d{8}$/.test(caeDue ?? "") || !total || !rate || !/^\d+(\.\d+)?$/.test(total) || !/^\d+(\.\d+)?$/.test(rate)) throw new LookupFailure("INVALID_RESPONSE");
    return {
        cae, caeDue: caeDue!, total, rate, date: get("CbteFch", "Fecha_cbte") ?? "", currency: get("MonId", "Moneda_Id") ?? "",
        receiver: fe ? `${childText(r, "DocTipo")}|${childText(r, "DocNro")}` : childText(r, "Id_impositivo") ?? "",
        country: get("", "Dst_cmp"), serviceFrom: get("FchServDesde", null), serviceTo: get("FchServHasta", null), net: get("ImpNeto", null), id: get("", "Id"),
    };
}

const receiverKey = (v: Voucher) => (v.ws === "WSFE" ? `${v.receiver.docType}|${v.receiver.doc}` : v.receiver.taxId!.trim());

/** `consult`, salvo que ARCA conteste sin datos útiles (por ejemplo, un punto de venta de otro sistema): null. Un corte sigue siendo error. */
export async function consultOther(...args: Parameters<typeof consult>): Promise<Issued | null> {
    try { return await consult(...args); } catch (e) { if (e instanceof LookupFailure && e.code === "INVALID_RESPONSE") return null; throw e; }
}

/** Lo que la app ya sabe del comprobante que corrige la nota. */
export interface OriginalCheck { /** Figura en las ventas de la app: puede no estar al alcance de esta consulta de ARCA. */ inBooks: boolean; /** Ya acreditado por otras notas, neto de débitos. */ credited: Voucher["totals"]["total"] }

/** Mira en ARCA el comprobante que corrige la nota y toma la cotización que corresponde. Después reserva el próximo número. */
export async function reserve(deps: EmitDeps, v: Voucher, check?: OriginalCheck): Promise<Reservation> {
    const { ws, issuer: { cuit }, associated: a } = v;
    const original = a ? await (check?.inBooks ? consultOther : consult)(deps, ws, cuit, a.code, a.point, a.number) : null;
    if (a && !original && check?.inBooks) {
        if (v.currency !== "PES") throw new VoucherError("ARCA no informa la cotización del comprobante asociado: hacé esta nota en el sistema que lo emitió.");
    } else if (a && (!original || original.receiver !== receiverKey(v) || original.currency !== v.currency || original.date !== ymd(a.date) || (ws === "WSFEX" && Number(original.country) !== v.receiver.country)))
        throw new VoucherError("El comprobante asociado no coincide con el que tiene ARCA (número, fecha, cliente o moneda).");
    if (original && v.kind === "CREDITO" && v.totals.total.plus(check?.credited ?? 0).greaterThan(original.total)) throw new VoucherError("La nota de crédito supera lo que queda del comprobante.");
    // La nota repite la cotización de la factura: en exportación lo exige ARCA (2053); en las demás es criterio del estudio, porque la nota la anula.
    const rate = original && v.currency !== "PES" ? original.rate : await officialRate(deps, ws, cuit, v.currency, v.date);
    checkIdentified(v, rate);
    if (ws === "WSFE") {
        const last = await query(deps, ws, "FECompUltimoAutorizado", cuit, tag("PtoVta", v.point) + tag("CbteTipo", v.code));
        if (childText(last, "PtoVta") !== String(v.point) || childText(last, "CbteTipo") !== String(v.code)) throw new LookupFailure("INVALID_RESPONSE");
        return { number: integer(childText(last, "CbteNro"), 99_999_998) + 1, id: 0, rate };
    }
    const last = child(await query(deps, ws, "FEXGetLast_CMP", cuit, "", tag("Pto_venta", v.point) + tag("Cbte_Tipo", v.code)), "FEXResult_LastCMP");
    const id = child(await query(deps, ws, "FEXGetLast_ID", cuit), "FEXResultGet");
    return { number: integer(childText(last, "Cbte_nro"), 99_999_998) + 1, id: integer(childText(id, "Id"), 999_999_999_999_998) + 1, rate };
}

function domesticRequest(v: Voucher, r: Reservation): string {
    const t = v.totals, a = v.associated, fce = v.fce;
    // Una nota MiPyME sólo informa vencimiento si es de anulación (10175).
    const due = fce ? !("annuls" in fce) || (fce.annuls && v.concept !== 1) : v.concept !== 1;
    const extra = !fce ? [] : "annuls" in fce ? [["22", fce.annuls ? "S" : "N"]] : [["2101", fce.cbu], ["27", fce.transfer]];
    return `<FeCAEReq><FeCabReq>${tag("CantReg", 1)}${tag("PtoVta", v.point)}${tag("CbteTipo", v.code)}</FeCabReq><FeDetReq><FECAEDetRequest>`
        + tag("Concepto", v.concept) + tag("DocTipo", v.receiver.docType) + tag("DocNro", v.receiver.doc) + tag("CbteDesde", r.number) + tag("CbteHasta", r.number) + tag("CbteFch", ymd(v.date))
        + tag("ImpTotal", t.total.toFixed(2)) + tag("ImpTotConc", t.untaxed.toFixed(2)) + tag("ImpNeto", t.net.toFixed(2)) + tag("ImpOpEx", t.exempt.toFixed(2)) + tag("ImpTrib", "0.00") + tag("ImpIVA", t.vat.toFixed(2))
        + (v.service ? tag("FchServDesde", ymd(v.service.from)) + tag("FchServHasta", ymd(v.service.to)) : "") + (due && v.due ? tag("FchVtoPago", ymd(v.due)) : "")
        + tag("MonId", v.currency) + tag("MonCotiz", r.rate) + (v.currency === "PES" || a ? "" : tag("CanMisMonExt", v.paidInCurrency ? "S" : "N"))
        + tag("CondicionIVAReceptorId", v.receiver.condition)
        + (a ? `<CbtesAsoc><CbteAsoc>${tag("Tipo", a.code)}${tag("PtoVta", a.point)}${tag("Nro", a.number)}${tag("Cuit", v.issuer.cuit)}${tag("CbteFch", ymd(a.date))}</CbteAsoc></CbtesAsoc>` : "")
        + (v.vat.length ? `<Iva>${v.vat.map((i) => `<AlicIva>${tag("Id", i.id)}${tag("BaseImp", i.base.toFixed(2))}${tag("Importe", i.amount.toFixed(2))}</AlicIva>`).join("")}</Iva>` : "")
        + (extra.length ? `<Opcionales>${extra.map(([id, value]) => `<Opcional>${tag("Id", id)}${tag("Valor", value)}</Opcional>`).join("")}</Opcionales>` : "")
        + `</FECAEDetRequest></FeDetReq></FeCAEReq>`;
}

function exportRequest(v: Voucher, r: Reservation): string {
    const a = v.associated, invoice = v.kind === "FACTURA";
    return `<Cmp>` + tag("Id", r.id) + tag("Fecha_cbte", ymd(v.date)) + tag("Cbte_Tipo", v.code) + tag("Punto_vta", v.point) + tag("Cbte_nro", r.number) + tag("Tipo_expo", 2) + tag("Permiso_existente", "")
        + tag("Dst_cmp", v.receiver.country!) + tag("Cliente", v.receiver.name) + tag("Cuit_pais_cliente", v.receiver.doc) + tag("Domicilio_cliente", v.receiver.address) + tag("Id_impositivo", v.receiver.taxId!.trim())
        + tag("Moneda_Id", v.currency) + tag("Moneda_ctz", r.rate) + (invoice && v.currency !== "PES" ? tag("CanMisMonExt", v.paidInCurrency ? "S" : "N") : "")
        + tag("Imp_total", v.totals.total.toFixed(2))
        + (a ? `<Cmps_asoc><Cmp_asoc>${tag("Cbte_tipo", a.code)}${tag("Cbte_punto_vta", a.point)}${tag("Cbte_nro", a.number)}${tag("Cbte_cuit", v.issuer.cuit)}</Cmp_asoc></Cmps_asoc>` : "")
        + tag("Forma_pago", v.payment) + tag("Idioma_cbte", 1)
        // 7 = unidades.
        + `<Items>${v.lines.map((l) => `<Item>${tag("Pro_ds", l.description)}${tag("Pro_qty", l.quantity.toFixed())}${tag("Pro_umed", 7)}${tag("Pro_precio_uni", l.price.toFixed())}${tag("Pro_bonificacion", 0)}${tag("Pro_total_item", l.amount.toFixed(2))}</Item>`).join("")}</Items>`
        + (invoice ? tag("Fecha_pago", ymd(v.due!)) : "") + `</Cmp>`;
}

async function request(deps: EmitDeps, v: Voucher, r: Reservation): Promise<Authorization> {
    const fe = v.ws === "WSFE";
    const result = await call(deps, v.ws, fe ? "FECAESolicitar" : "FEXAuthorize", v.issuer.cuit, fe ? domesticRequest(v, r) : exportRequest(v, r));
    const head = child(result, "FeCabResp");
    const rows = fe ? childrenNamed(child(result, "FeDetResp"), "FECAEDetResponse") : childrenNamed(result, "FEXResultAuth");
    const row = rows.length === 1 ? rows[0] : undefined;
    const outcome = childText(row, "Resultado");
    const errors = messages(result, v.ws);
    if (outcome !== "A") {
        const notes = childrenNamed(child(row, "Observaciones"), "Obs").map((o) => ({ code: childText(o, "Code") ?? "", text: childText(o, "Msg") ?? "" }));
        if (outcome === "R" || errors.length) throw new RejectedError([...errors, ...notes]);
        throw new LookupFailure("INVALID_RESPONSE");
    }
    const cae = childText(row, fe ? "CAE" : "Cae") ?? "", caeDue = childText(row, fe ? "CAEFchVto" : "Fch_venc_Cae") ?? "";
    const own = fe
        ? childText(head, "Cuit") === v.issuer.cuit && Number(childText(head, "PtoVta")) === v.point && Number(childText(head, "CbteTipo")) === v.code && Number(childText(row, "CbteDesde")) === r.number && Number(childText(row, "CbteHasta")) === r.number
        : childText(row, "Cuit") === v.issuer.cuit && Number(childText(row, "Punto_vta")) === v.point && Number(childText(row, "Cbte_tipo")) === v.code && Number(childText(row, "Cbte_nro")) === r.number && Number(childText(row, "Id")) === r.id;
    if (!own || !/^\d{14}$/.test(cae) || !/^\d{8}$/.test(caeDue)) throw new LookupFailure("INVALID_RESPONSE");
    return { number: r.number, cae, caeDue, rate: r.rate, recovered: !fe && childText(row, "Reproceso") === "S" };
}

function sameVoucher(v: Voucher, r: Reservation, i: Issued): boolean {
    if (v.ws === "WSFEX") return i.id === String(r.id);
    return D(i.total).equals(v.totals.total) && D(i.net ?? "0").equals(v.totals.net) && i.currency === v.currency && i.date === ymd(v.date)
        && i.receiver === receiverKey(v) && (!v.service || (i.serviceFrom === ymd(v.service.from) && i.serviceTo === ymd(v.service.to)));
}

/** Seguro de repetir con la misma reserva. */
export async function authorize(deps: EmitDeps, v: Voucher, r: Reservation): Promise<Authorization> {
    let rejected: RejectedError | null = null;
    try {
        return await request(deps, v, r);
    } catch (error) {
        if (error instanceof RejectedError) {
            // 10016 y 1535: el número ya no es el próximo. Puede ser este mismo comprobante, autorizado en un intento anterior.
            if (!error.messages.some((m) => m.code === "10016" || m.code === "1535")) throw error;
            rejected = error;
        } else if (!(error instanceof LookupFailure || error instanceof XmlParseError)) throw error;
    }
    let issued: Issued | null;
    try { issued = await consult(deps, v.ws, v.issuer.cuit, v.code, v.point, r.number); } catch { throw new UncertainError(r); }
    if (issued && sameVoucher(v, r, issued)) return { number: r.number, cae: issued.cae, caeDue: issued.caeDue, rate: issued.rate, recovered: true };
    if (rejected) throw rejected;
    if (issued) throw new RejectedError([{ code: "10016", text: "Ese número ya lo usó otro comprobante." }]);
    // Que todavía no figure no prueba que ARCA no lo esté procesando.
    throw new UncertainError(r);
}
