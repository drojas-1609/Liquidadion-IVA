import "server-only";
import type { Prisma } from "@prisma/client";
import { VAT_CONDITION_CLIENTE_EXTERIOR, VAT_CONDITION_CONSUMIDOR_FINAL, VAT_CONDITION_RI, DOC_TYPE_CUIT, DOC_TYPE_DNI } from "../arca/catalogs";
import { checkVoucherCombination } from "../arca/voucher-matrix";
import { clientConditionCode } from "../client-condition";
import { normalizeCuit } from "../cuit";
import { computeVatAmount, D, roundMoney, sub, sum } from "../decimal";
import type { BillingService } from "./services";

/**
 * Arma y controla un comprobante antes de pedir el CAE. Fuentes: manual WSFEv1 v4.8, manual WSFEXv1 v3.1.1, RG 5616/2024
 * (tipo de cambio), RG 5866/2026 (identificación del consumidor final), Ley 27.440 y RG 4367/2018 (factura MiPyME).
 */
export type VoucherKind = "FACTURA" | "DEBITO" | "CREDITO";
export type Currency = "PES" | "DOL" | "060";
/** Códigos de ARCA. */
export type Concept = 1 | 2 | 3;
export type LineVat = "0" | "10.5" | "21" | "27" | "EXENTO" | "NO_GRAVADO";
export const DOC_TYPE_SIN_IDENTIFICAR = 99;
/** RG 5866/2026: desde este total en pesos hay que identificar al consumidor final. */
export const IDENTIFY_FROM = 10_000_000;
/** Resolución 424/2026: días para aceptar o rechazar una factura MiPyME. Después de esta fecha hay que confirmar el plazo. */
export const FCE_DAYS = { text: "veintiún (21)", until: "2027-10-31" };
/** Factura de crédito electrónica MiPyME. La factura lleva CBU y forma de transmisión; las notas, si anulan un comprobante que el cliente rechazó. */
export type Fce = { cbu: string; transfer: "SCA" | "ADC"; deliveryNotes?: string } | { annuls: boolean };

export interface VoucherInput {
    issuer: { cuit: string; condition: string };
    receiver: { condition: number; docType: number; doc: string; name: string; address: string; /** Código de país de destino (tabla de WSFEX). El documento es el «CUIT país», también de su tabla. */ country?: number; /** Identificación fiscal en su país. */ taxId?: string };
    kind: VoucherKind;
    point: number;
    date: string;
    /** 1 productos, 2 servicios, 3 ambos. */
    concept: Concept;
    /** Período: sólo con servicios. */
    service?: { from: string; to: string };
    /** Vencimiento del pago: con servicios y en la factura MiPyME. */
    due?: string;
    fce?: Fce;
    currency: Currency;
    /** El cliente paga en la misma moneda extranjera. */
    paidInCurrency?: boolean;
    payment: string;
    /** Factura A: precio sin IVA. Las demás: precio final. */
    lines: { description: string; quantity: string; price: string; vat?: LineVat }[];
    associated?: { code: number; point: number; number: number; date: string };
}

type Dec = Prisma.Decimal;
export interface Voucher extends Omit<VoucherInput, "lines" | "issuer"> {
    issuer: { cuit: string; condition: string };
    ws: BillingService;
    letter: "A" | "B" | "C" | "E";
    code: number;
    lines: { description: string; quantity: Dec; price: Dec; vat: LineVat | null; amount: Dec }[];
    vat: { id: number; rate: string; base: Dec; amount: Dec }[];
    totals: { net: Dec; untaxed: Dec; exempt: Dec; vat: Dec; total: Dec };
}

const VAT_ID: Partial<Record<LineVat, number>> = { "0": 3, "10.5": 4, "21": 5, "27": 6 };
const BASE_CODE = { A: 1, B: 6, C: 11, E: 19 } as const;
const OFFSET: Record<VoucherKind, number> = { FACTURA: 0, DEBITO: 1, CREDITO: 2 };
const DAY = 86_400_000;

export class VoucherError extends Error { constructor(message: string) { super(message); this.name = "VoucherError"; } }
const fail = (message: string): never => { throw new VoucherError(message); };

export function isDate(s: string): boolean {
    return /^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
}
export const argentinaDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const text = (value: string, max: number, message: string) => {
    const t = value.trim();
    return t && t.length <= max ? t : fail(message);
};
function decimal(value: string, max: number, message: string): Dec {
    if (!new RegExp(`^\\d{1,12}(\\.\\d{1,${max}})?$`).test(value)) fail(message);
    return D(value).greaterThan(0) ? D(value) : fail(message);
}

export function buildVoucher(input: VoucherInput, today: string): Voucher {
    const { receiver, kind, date, concept, service, due, currency, associated, fce } = input;
    const seller = normalizeCuit(input.issuer.cuit);
    const issuer = clientConditionCode(input.issuer.condition);
    if (!seller.ok || issuer === null) return fail("Revisá el CUIT y la condición de IVA del emisor.");
    const cuit = seller.value.replace(/\D/g, "");
    const abroad = receiver.condition === VAT_CONDITION_CLIENTE_EXTERIOR;
    const letter = abroad ? "E" : issuer !== VAT_CONDITION_RI ? "C" : [1, 6, 13, 16].includes(receiver.condition) ? "A" : "B";
    const base = BASE_CODE[letter] + (fce ? 200 : 0), code = base + OFFSET[kind];
    const rule = checkVoucherCombination({ direction: "SALES", clientCondition: issuer, counterpartyCondition: receiver.condition, voucherCode: BASE_CODE[letter] + OFFSET[kind], dateIso: date, voucherVariant: letter === "A" ? "NONE" : null, turivaRelationCode: null, counterpartyDocType: receiver.docType });
    if (!rule.ok) fail(rule.error);

    if (!Number.isInteger(input.point) || input.point < 1 || input.point > 99998) fail("Revisá el punto de venta.");
    if (![1, 2, 3].includes(concept)) fail("Elegí productos, servicios o ambos.");
    if (abroad && concept !== 2) fail("La exportación de productos todavía no está incluida.");
    if (concept === 1 ? service : !service) fail(service ? "Un comprobante de productos no lleva período." : "Falta el período del servicio.");
    if ((concept !== 1 || (fce && kind === "FACTURA")) && !due) fail("Falta el vencimiento del pago.");
    if (![date, service?.from, service?.to, due].every((d) => d === undefined || isDate(d))) fail("Revisá las fechas.");
    if (service && service.from > service.to) fail("El período del servicio está invertido.");
    if (due && due < date) fail("El vencimiento del pago no puede ser anterior a la fecha del comprobante.");
    const window = abroad || fce || concept === 1 ? 5 : 10;
    if (Math.abs(Date.parse(date) - Date.parse(today)) > window * DAY) fail(`La fecha puede ser hasta ${window} días anterior o posterior a hoy.`);
    if (window === 5 && date.slice(0, 7) > today.slice(0, 7)) fail("La fecha de este comprobante no puede pasar al mes siguiente.");
    if (fce) checkFce(input, fce, abroad, today);

    if (kind === "FACTURA" ? associated : !associated) fail(kind === "FACTURA" ? "Una factura no lleva comprobante asociado." : "Indicá el comprobante que corrige la nota.");
    if (associated) {
        // Exportación de servicios (2041, 2042 y 2045): la nota de débito va contra la factura; la de crédito, contra factura o débito.
        // MiPyME (10156, 10157, 10183): el ajuste va contra la factura; la anulación, crédito contra factura o débito, y débito contra crédito.
        const allowed = fce ? ("annuls" in fce && fce.annuls ? (kind === "DEBITO" ? [base + 2] : [base, base + 1]) : [base]) : letter === "E" ? (kind === "DEBITO" ? [19] : [19, 20]) : [base, base + 1, base + 2];
        if (!allowed.includes(associated.code) || !isDate(associated.date) || associated.date > date || ![associated.point, associated.number].every((n) => Number.isInteger(n) && n > 0)) fail("Revisá el comprobante asociado: su letra, su fecha y la condición de IVA del cliente.");
    }

    let doc = receiver.doc.replace(/[\s.-]/g, "");
    if (abroad) {
        if (!Number.isInteger(receiver.country) || !receiver.country) fail("Elegí el país del cliente.");
        text(receiver.taxId ?? "", 50, "Falta la identificación fiscal del cliente en su país.");
        text(receiver.address, 300, "Falta el domicilio del cliente.");
        if (receiver.docType !== DOC_TYPE_CUIT || !/^\d{11}$/.test(doc)) fail("Elegí el tipo de cliente del exterior.");
    } else if (receiver.docType === DOC_TYPE_CUIT) {
        const buyer = normalizeCuit(doc);
        if (!buyer.ok || doc === cuit) fail("Revisá el CUIT del cliente.");
    } else if (receiver.condition !== VAT_CONDITION_CONSUMIDOR_FINAL) fail("Este cliente se identifica con CUIT.");
    else if (receiver.docType === DOC_TYPE_DNI) { if (!/^\d{7,8}$/.test(doc)) fail("Revisá el DNI del cliente."); }
    else if (receiver.docType === DOC_TYPE_SIN_IDENTIFICAR) doc = "0";
    else fail("Elegí el tipo de documento del cliente.");

    if (currency !== "PES" && currency !== "DOL" && currency !== "060") fail("Elegí la moneda.");
    if (input.paidInCurrency && currency === "PES") fail("El pago en moneda extranjera no corresponde a un comprobante en pesos.");
    if (!input.lines.length || input.lines.length > 50) fail("Cargá entre 1 y 50 renglones.");
    const lines = input.lines.map((l) => {
        const quantity = decimal(l.quantity, 6, "Revisá la cantidad."), price = decimal(l.price, 6, "Revisá el precio.");
        if (issuer === VAT_CONDITION_RI && !abroad ? !l.vat : l.vat) fail(l.vat ? "Este comprobante no discrimina IVA." : "Elegí el IVA de cada renglón.");
        return { description: text(l.description, 1000, "Falta la descripción de un renglón."), quantity, price, vat: l.vat ?? null, amount: roundMoney(quantity.times(price)) };
    });
    const of = (vat: LineVat | null) => sum(lines.filter((l) => l.vat === vat).map((l) => l.amount));
    const vat = (Object.keys(VAT_ID) as LineVat[]).filter((r) => lines.some((l) => l.vat === r)).map((rate) => {
        const amount = of(rate);
        const net = letter === "A" ? amount : roundMoney(amount.div(D(rate).div(100).plus(1)));
        return { id: VAT_ID[rate]!, rate, base: net, amount: letter === "A" ? computeVatAmount(net, rate) : sub(amount, net) };
    });
    const totals = { net: sum([of(null), ...vat.map((v) => v.base)]), untaxed: of("NO_GRAVADO"), exempt: of("EXENTO"), vat: sum(vat.map((v) => v.amount)) };
    const total = sum(Object.values(totals));
    if (!total.greaterThan(0) || total.greaterThanOrEqualTo("10000000000000")) fail("Revisá el total.");

    return {
        ...input, ws: abroad ? "WSFEX" : "WSFE", letter, code, lines, vat, totals: { ...totals, total },
        issuer: { ...input.issuer, cuit }, payment: text(input.payment, 50, "Falta la condición de venta."),
        receiver: { ...receiver, doc, name: text(receiver.name, 200, "Falta el nombre del cliente."), address: receiver.address.trim() },
    };
}

function checkFce({ kind, date, due, receiver }: VoucherInput, fce: Fce, abroad: boolean, today: string): void {
    if (abroad || receiver.docType !== DOC_TYPE_CUIT) fail("La factura de crédito MiPyME es para clientes del país con CUIT.");
    if (date > FCE_DAYS.until) fail("Confirmá el plazo de aceptación vigente de la factura MiPyME.");
    if ("annuls" in fce ? kind === "FACTURA" : kind !== "FACTURA") fail(kind === "FACTURA" ? "La factura MiPyME lleva CBU y forma de transmisión." : "Indicá si la nota anula un comprobante que el cliente rechazó.");
    if ("annuls" in fce) { if (date > today) fail("La fecha de una nota MiPyME no puede ser posterior a hoy."); return; }
    // RG 4367/2018, art. 5: hasta un día antes de la fecha del comprobante.
    if (Date.parse(date) - Date.parse(today) > DAY) fail("La fecha de una factura MiPyME puede ser hasta 1 día posterior a hoy.");
    if (!/^\d{22}$/.test(fce.cbu)) fail("El CBU tiene 22 números.");
    if (fce.transfer !== "SCA" && fce.transfer !== "ADC") fail("Elegí la forma de transmisión de la factura MiPyME.");
    if (due! < today) fail("El vencimiento del pago no puede ser anterior a hoy.");
}

/** El tope se mide en pesos: necesita la cotización. */
export function checkIdentified(v: Voucher, rate: string): void {
    if (v.ws === "WSFE" && v.receiver.docType === DOC_TYPE_SIN_IDENTIFICAR && v.totals.total.times(rate).greaterThanOrEqualTo(IDENTIFY_FROM)) fail("Por el importe hay que identificar al consumidor final con CUIT o DNI.");
}
