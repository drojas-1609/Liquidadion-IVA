import "server-only";
import { Prisma } from "@prisma/client";
import { voucherType } from "./invoice-model";
import { assertNotCarried } from "./perception-carry";

/**
 * Percepciones cargadas en los comprobantes de compra frente a la sección de
 * Retenciones/Percepciones (fuente única de la liquidación). Decisiones del
 * estudio (17/11/2026):
 *  - Percepción de IVA: si ARCA ya la informó (mismo agente y mismo
 *    comprobante), se VINCULA al comprobante y se computa lo informado por ARCA;
 *    si los importes difieren, el control de la presentación lo avisa. Si ARCA
 *    no la informó, se crea el registro desde el comprobante (`fromInvoice`). Si
 *    después llega de ARCA, la de ARCA reemplaza a la tomada del comprobante.
 *    Si el número no coincide (ARCA la informa con otro número, sin punto de
 *    venta o como «otro comprobante»), se concilia por mismo agente e importe
 *    exacto: ante duplicados manda SIEMPRE la importada de ARCA (criterio del
 *    estudio, 28/11/2026). Con varias del mismo agente e importe se aparean sólo
 *    si hay tantas informadas como comprobantes; si no, quedan como están. Si
 *    una informada es la suma exacta de varios comprobantes del agente, vale por
 *    todos ellos: no se toma además del comprobante (groupedPerceptions).
 *  - La tomada del comprobante se computa sin aprobación (criterio del estudio,
 *    21/12/2026). Queda pendiente sólo si puede estar repetida: el agente tiene
 *    otra informada sin cruzar de importe igual o mayor. IIBB: además, sólo con
 *    una única jurisdicción (con Convenio Multilateral la sede es un supuesto).
 *  - Percepción de IIBB: se crea el registro desde el comprobante, imputado a la
 *    jurisdicción sede del cliente.
 *  - Notas de crédito: la percepción se registra NEGATIVA y resta de las
 *    percepciones del período (criterio del estudio, 21/12/2026; así la informa
 *    ARCA). No es débito fiscal: el IVA de la nota lo restituye la liquidación
 *    (Ley de IVA, art. 11, segundo párrafo). Sólo se cruza con informadas del mismo signo.
 * Se ejecuta en la MISMA transacción que la escritura que la origina, con el
 * Period ya bloqueado. Es idempotente: sin cambios, no escribe.
 */

export const IVA_PERCEPTION_TYPE = "PERCEPCION IVA";
export const IIBB_PERCEPTION_TYPE = "PERCEPCION IIBB";

const F2051_TYPE_BY_KIND: Record<string, number> = { INVOICE: 1, CREDIT_NOTE: 3, DEBIT_NOTE: 4 };

/** Número del comprobante con el formato 99999-99999999 de la tabla del F.2051. */
export function f2051VoucherNumber(pointOfSale: number, number: number): string {
    return `${String(pointOfSale).padStart(5, "0")}-${String(number).padStart(8, "0")}`;
}

/**
 * ¿El número informado por ARCA corresponde a ese punto de venta y número? ARCA
 * lo informa sólo con dígitos y ceros de relleno de distinto largo
 * («0007000000013442», «00007-00013442»): se compara la secuencia
 * ceros + punto de venta + ceros + número, completa.
 */
export function sameVoucherNumber(reported: string | null, pointOfSale: number, number: number): boolean {
    if (!reported) return false;
    const digits = reported.replace(/[-\s]/g, "");
    if (!/^\d+$/.test(digits)) return false;
    return new RegExp(`^0*${pointOfSale}0*${number}$`).test(digits);
}

export interface PerceptionInvoice {
    id: string;
    voucherCode: number | null;
    pointOfSale: number;
    number: number;
    voucherDate: Date | null;
    date: Date | null;
    counterpartyDocType: number | null;
    counterpartyDocNumber: string | null;
    vatPerceptionAmount: Prisma.Decimal | null;
    iibbPerceptionAmount: Prisma.Decimal | null;
}

export interface PerceptionRecord {
    id: string;
    type: string;
    nature: string | null;
    amount: Prisma.Decimal;
    agentCuit: string | null;
    voucherNumber: string | null;
    invoiceId: string | null;
    fromInvoice: boolean;
    jurisdictionCode: string | null;
    date: Date;
    /** Deducción de IIBB informada por el fisco (lib/iibb-import); NULL en lo demás. */
    description?: string | null;
    importSource?: string | null;
    review?: string;
    /** Quién decidió a mano; null si nadie. */
    reviewer?: string | null;
    /** Tipo de comprobante de e-SICOL (F, R, C, D) de la deducción informada. */
    pointOfSale?: string | null;
    voucherKind?: string | null;
}

/** Últimos 8 dígitos: lo que comparten el número de la factura y el que informa el fisco (e-SICOL trae 8). */
function last8Digits(v: string | number | null): string | null {
    if (v === null) return null;
    const d = String(v).replace(/\D/g, "");
    return d === "" ? null : d.slice(-8).padStart(8, "0");
}

export type PerceptionAction =
    | { kind: "link"; recordId: string; invoiceId: string }
    | { kind: "unlink"; recordId: string }
    | { kind: "delete"; recordId: string }
    | { kind: "update"; recordId: string; amount: Prisma.Decimal; date: Date; jurisdictionCode?: string | null }
    | { kind: "create"; invoiceId: string; type: string; amount: Prisma.Decimal; date: Date; agentCuit: string | null; voucherTypeCode: number | null; voucherNumber: string | null; jurisdictionCode: string | null };

const positive = (d: Prisma.Decimal | null): d is Prisma.Decimal => d !== null && d.greaterThan(0);

/** Diferencia de redondeo admitida al conciliar una percepción informada sin número (observado: hasta 0,05 en un agente). */
const NUMBERLESS_TOLERANCE = new Prisma.Decimal("0.05");

/**
 * Acciones para dejar el período conciliado. Función pura: `invoices` son las
 * compras del período; `records`, sus registros de tipo percepción de IVA o
 * IIBB; `headquarters`, la jurisdicción sede del cliente (o null).
 */
export const MANUAL_IIBB = "Percepción de IIBB del comprobante · jurisdicción elegida";
type Assignment = { invoiceId: string; code: string };
export const planInvoicePerceptions = (...args: Parameters<typeof planPerceptions>): PerceptionAction[] => planPerceptions(...args).actions;

/** Comprobantes sin cruzar que se combinan por agente; con más no se busca (2^n sumas y coincidencias casuales). */
const GROUP_MAX = 8;

/**
 * El agente puede informar a ARCA varios comprobantes en un solo importe. Para
 * cada informada sin vincular, los comprobantes del agente cuya suma es
 * exactamente ese importe, si la combinación es única. Devuelve comprobante → informada.
 */
export function groupedPerceptions(
    invoices: { id: string; agentCuit: string | null; amount: Prisma.Decimal }[],
    records: { id: string; agentCuit: string | null; amount: Prisma.Decimal }[],
): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of records) {
        const own = invoices.filter((i) => i.agentCuit !== null && i.agentCuit === r.agentCuit && !out.has(i.id));
        if (own.length > GROUP_MAX) continue;
        const hits: string[][] = [];
        for (let mask = 1; mask < 1 << own.length; mask++) {
            const some = own.filter((_, k) => mask & (1 << k));
            if (some.length > 1 && some.reduce((s, i) => s.plus(i.amount), new Prisma.Decimal(0)).equals(r.amount)) hits.push(some.map((i) => i.id));
        }
        if (hits.length === 1) for (const id of hits[0]) out.set(id, r.id);
    }
    return out;
}

function planPerceptions(invoices: PerceptionInvoice[], records: PerceptionRecord[], headquarters: string | null, assignment?: Assignment): { actions: PerceptionAction[]; grouped: Set<string> } {
    const actions: PerceptionAction[] = [];
    /** Percepciones de IVA que quedarían tomadas del comprobante. */
    const own: { inv: PerceptionInvoice; linked: PerceptionRecord | undefined; date: Date; f2051Type: number; agentCuit: string | null }[] = [];
    const byId = new Map(invoices.map((i) => [i.id, i]));
    const taken = new Set<string>();
    /** Percepciones de IVA sin coincidencia por número: se concilian por agente e importe al final. */
    const byAmount: { inv: PerceptionInvoice; linked: PerceptionRecord | undefined; date: Date; f2051Type: number; agentCuit: string }[] = [];

    // Registros vinculados a comprobantes que ya no existen o ya no tienen la percepción.
    for (const r of records) {
        if (r.invoiceId === null) continue;
        const inv = byId.get(r.invoiceId);
        const amount = inv ? (r.type === IIBB_PERCEPTION_TYPE ? inv.iibbPerceptionAmount : inv.vatPerceptionAmount) : null;
        const eligible = inv !== undefined && (r.type === IIBB_PERCEPTION_TYPE ? iibbEligible(inv) : eligibleKind(inv) !== null) && positive(amount);
        if (!eligible && (r.type === IVA_PERCEPTION_TYPE || r.type === IIBB_PERCEPTION_TYPE)) {
            actions.push(r.fromInvoice ? { kind: "delete", recordId: r.id } : { kind: "unlink", recordId: r.id });
            taken.add(r.id);
        }
    }

    for (const inv of invoices) {
        const f2051Type = eligibleKind(inv);
        if (f2051Type === null && !iibbEligible(inv)) continue;
        const date = inv.voucherDate ?? inv.date;
        if (date === null) continue; // sin fecha no se puede registrar (no se supone una)
        const agentCuit = inv.counterpartyDocType === 80 ? inv.counterpartyDocNumber : null;

        // ── IVA ── (facturas, notas de débito y notas de crédito, en negativo: tabla del F.2051)
        if (f2051Type !== null && positive(inv.vatPerceptionAmount)) {
            const amount = signedPerception(inv, inv.vatPerceptionAmount);
            const linked = records.find((r) => r.invoiceId === inv.id && r.type === IVA_PERCEPTION_TYPE && !taken.has(r.id));
            if (!linked || linked.fromInvoice) {
                // Sólo con una coincidencia única: ante dos candidatas no se elige.
                const candidates = agentCuit === null ? [] : records.filter((r) =>
                    r.invoiceId === null && !r.fromInvoice && !taken.has(r.id) && r.type === IVA_PERCEPTION_TYPE && r.nature === "PERCEPTION"
                    && r.agentCuit === agentCuit && r.amount.isNegative() === amount.isNegative() && sameVoucherNumber(r.voucherNumber, inv.pointOfSale, inv.number));
                const reported = candidates.length === 1 ? candidates[0] : undefined;
                if (candidates.length > 1) {
                    // Ambigua: queda como está (el control de la presentación la muestra).
                } else if (reported) {
                    if (linked) actions.push({ kind: "delete", recordId: linked.id });
                    actions.push({ kind: "link", recordId: reported.id, invoiceId: inv.id });
                    taken.add(reported.id);
                } else if (linked?.review === "APPROVED") {
                    // El estudio confirmó esta compra. Otro número con igual importe
                    // no autoriza sustituirla por una percepción del organismo.
                    pushFromInvoice(actions, inv, linked, date, f2051Type, agentCuit);
                } else if (agentCuit !== null && records.some((r) => r.invoiceId === null && !r.fromInvoice && !taken.has(r.id) && r.type === IVA_PERCEPTION_TYPE
                    && r.nature === "PERCEPTION" && r.agentCuit === agentCuit && r.amount.equals(amount))) {
                    byAmount.push({ inv, linked, date, f2051Type, agentCuit });
                } else {
                    own.push({ inv, linked, date, f2051Type, agentCuit });
                }
            }
        }

        // ── IIBB ──
        if (positive(inv.iibbPerceptionAmount)) {
            const amount = signedPerception(inv, inv.iibbPerceptionAmount);
            const linked = records.find((r) => r.invoiceId === inv.id && r.type === IIBB_PERCEPTION_TYPE && !taken.has(r.id));
            // Informada por el fisco (e-SICOL, Rentas Ciudad…): mismo agente, mismo número
            // (últimos 8 dígitos) y misma clase de comprobante (nota de crédito ↔ «C»). Se
            // computa lo informado, como en IVA (criterio del estudio, 17/11/2026): la tomada
            // del comprobante se borra y la informada se vincula. Sólo con una coincidencia única.
            const number = last8Digits(inv.number);
            const credit = isCreditNote(inv);
            const selected = assignment?.invoiceId === inv.id ? assignment.code :
                linked?.fromInvoice && linked.description === MANUAL_IIBB ? linked.jurisdictionCode : null;
            const reportedOfAgent = (!linked || linked.fromInvoice) && agentCuit !== null
                ? records.filter((r) => r.invoiceId === null && !taken.has(r.id) && r.type === IIBB_PERCEPTION_TYPE && r.importSource && !r.importSource.startsWith("MOV#")
                    && (!selected || r.jurisdictionCode === selected) && r.agentCuit === agentCuit && (r.voucherKind === "C") === credit)
                : [];
            let candidates = number === null ? [] : reportedOfAgent.filter((r) => r.voucherNumber !== null && last8Digits(r.voucherNumber) === number && (!r.pointOfSale || Number(r.pointOfSale)===inv.pointOfSale));
            if (candidates.length === 0 && linked?.review !== "APPROVED") {
                // Informada sin número (descarga de ASIP, Santa Cruz): misma fecha e importe con
                // tolerancia de redondeo del agente (±0,05). Sólo con una coincidencia única.
                candidates = reportedOfAgent.filter((r) => r.voucherNumber === null && r.date.getTime() === date.getTime()
                    && r.amount.minus(amount).abs().lessThanOrEqualTo(NUMBERLESS_TOLERANCE)
                    && !invoices.some(other=>other.id!==inv.id && other.counterpartyDocNumber===agentCuit &&
                        (other.voucherDate??other.date)?.getTime()===date.getTime() && other.iibbPerceptionAmount &&
                        r.amount.minus(signedPerception(other,other.iibbPerceptionAmount)).abs().lessThanOrEqualTo(NUMBERLESS_TOLERANCE)));
            }
            if (candidates.length === 1) {
                if (linked) actions.push({ kind: "delete", recordId: linked.id });
                actions.push({ kind: "link", recordId: candidates[0].id, invoiceId: inv.id });
                taken.add(candidates[0].id);
            } else if (!linked) {
                actions.push({
                    kind: "create", invoiceId: inv.id, type: IIBB_PERCEPTION_TYPE, amount, date,
                    agentCuit, voucherTypeCode: f2051Type, voucherNumber: f2051VoucherNumber(inv.pointOfSale, inv.number), jurisdictionCode: selected ?? headquarters,
                });
            } else if (linked.fromInvoice && (!linked.amount.equals(amount) || linked.date.getTime() !== date.getTime() || linked.jurisdictionCode === null && headquarters !== null)) {
                actions.push({ kind: "update", recordId: linked.id, amount, date, jurisdictionCode: linked.jurisdictionCode ?? headquarters });
            }
        }
    }
    // ── IVA: conciliación por agente e importe (sin coincidencia por número) ──
    const groups = new Map<string, typeof byAmount>();
    for (const p of byAmount) {
        const key = `${p.agentCuit}|${vatAmount(p.inv).toFixed(2)}`;
        groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    for (const group of groups.values()) {
        const { agentCuit } = group[0];
        const amount = vatAmount(group[0].inv);
        const candidates = records.filter((r) =>
            r.invoiceId === null && !r.fromInvoice && !taken.has(r.id) && r.type === IVA_PERCEPTION_TYPE && r.nature === "PERCEPTION"
            && r.agentCuit === agentCuit && r.amount.equals(amount));
        if (candidates.length === group.length) {
            const invs = [...group].sort((a, b) => a.date.getTime() - b.date.getTime() || a.inv.number - b.inv.number);
            const recs = [...candidates].sort((a, b) => a.date.getTime() - b.date.getTime() || (a.voucherNumber ?? "").localeCompare(b.voucherNumber ?? ""));
            invs.forEach((p, i) => {
                if (p.linked) actions.push({ kind: "delete", recordId: p.linked.id });
                actions.push({ kind: "link", recordId: recs[i].id, invoiceId: p.inv.id });
                taken.add(recs[i].id);
            });
        } else {
            own.push(...group);
        }
    }
    const grouped = groupedPerceptions(
        own.filter((p) => !isCreditNote(p.inv)).map((p) => ({ id: p.inv.id, agentCuit: p.agentCuit, amount: vatAmount(p.inv) })),
        records.filter((r) => r.invoiceId === null && !r.fromInvoice && !taken.has(r.id) && r.type === IVA_PERCEPTION_TYPE && r.nature === "PERCEPTION" && r.review !== "REJECTED"),
    );
    for (const p of own) {
        if (!grouped.has(p.inv.id)) pushFromInvoice(actions, p.inv, p.linked, p.date, p.f2051Type, p.agentCuit);
        else if (p.linked) actions.push({ kind: "delete", recordId: p.linked.id });
    }
    return { actions, grouped: new Set(grouped.values()) };
}

const vatAmount = (inv: PerceptionInvoice) => signedPerception(inv, inv.vatPerceptionAmount as Prisma.Decimal);

/** La percepción de IVA queda tomada del comprobante (`fromInvoice`): crea o actualiza. */
function pushFromInvoice(actions: PerceptionAction[], inv: PerceptionInvoice, linked: PerceptionRecord | undefined, date: Date, f2051Type: number, agentCuit: string | null): void {
    const amount = vatAmount(inv);
    if (linked) {
        if (!linked.amount.equals(amount) || linked.date.getTime() !== date.getTime()) {
            actions.push({ kind: "update", recordId: linked.id, amount, date });
        }
    } else {
        actions.push({
            kind: "create", invoiceId: inv.id, type: IVA_PERCEPTION_TYPE, amount, date,
            agentCuit, voucherTypeCode: f2051Type, voucherNumber: f2051VoucherNumber(inv.pointOfSale, inv.number), jurisdictionCode: null,
        });
    }
}

export type OtherTaxesKind = "IIBB_PERCEPTION" | "INTERNAL_TAXES" | "OTHER";
export const OTHER_TAXES_KINDS: readonly OtherTaxesKind[] = ["IIBB_PERCEPTION", "INTERNAL_TAXES", "OTHER"];

export interface OtherTaxesInvoice extends PerceptionInvoice {
    otherTaxesAmount: Prisma.Decimal | null;
    internalTaxesAmount: Prisma.Decimal | null;
}

export interface OtherTaxesSplit {
    invoiceId: string;
    otherTaxesAmount: Prisma.Decimal;
    vatPerceptionAmount: Prisma.Decimal;
    iibbPerceptionAmount: Prisma.Decimal;
    internalTaxesAmount: Prisma.Decimal;
}

const ZERO = new Prisma.Decimal(0);
const dz = (v: Prisma.Decimal | null) => v ?? ZERO;

/**
 * Separación de «Otros tributos» (Portal IVA los informa en un solo importe).
 * Función pura, idempotente; el total del comprobante no cambia:
 *  1. Percepción de IVA: si el comprobante no la tiene cargada y ARCA informó
 *     UNA percepción del mismo agente y comprobante, menor o igual a «Otros
 *     tributos», ese importe pasa a «Percepción de IVA».
 *  2. Resto: según la regla del proveedor, pasa a «Percepción de IIBB» o a
 *     «Impuestos internos»; sin regla (u «OTHER») queda en «Otros tributos».
 * Facturas y notas de débito; las notas de crédito sólo por la regla (paso 2):
 * su percepción de IIBB resta la de la factura asociada (criterio del estudio,
 * 2026-11-17); la percepción de IVA de ARCA no se busca para ellas.
 */
export function planOtherTaxesSplit(
    invoices: OtherTaxesInvoice[],
    records: PerceptionRecord[],
    rules: ReadonlyMap<string, OtherTaxesKind>,
): OtherTaxesSplit[] {
    const out: OtherTaxesSplit[] = [];
    const taken = new Set<string>();
    for (const inv of invoices) {
        const credit = isCreditNote(inv);
        if (eligibleKind(inv) === null) continue;
        let other = dz(inv.otherTaxesAmount);
        if (!other.greaterThan(0)) continue;
        let vat = dz(inv.vatPerceptionAmount);
        let iibb = dz(inv.iibbPerceptionAmount);
        let internal = dz(inv.internalTaxesAmount);
        const agentCuit = inv.counterpartyDocType === 80 ? inv.counterpartyDocNumber : null;
        if (agentCuit === null) continue;

        if (vat.isZero() && !credit) {
            const candidates = records.filter((r) =>
                !taken.has(r.id) && !r.fromInvoice && r.type === IVA_PERCEPTION_TYPE && r.nature === "PERCEPTION"
                && (r.invoiceId === null || r.invoiceId === inv.id)
                && r.agentCuit === agentCuit && sameVoucherNumber(r.voucherNumber, inv.pointOfSale, inv.number));
            if (candidates.length === 1 && candidates[0].amount.greaterThan(0) && candidates[0].amount.lessThanOrEqualTo(other)) {
                vat = candidates[0].amount;
                other = other.minus(vat);
                taken.add(candidates[0].id);
            }
        }
        const kind = rules.get(agentCuit);
        if (other.greaterThan(0) && kind === "IIBB_PERCEPTION") { iibb = iibb.plus(other); other = ZERO; }
        if (other.greaterThan(0) && kind === "INTERNAL_TAXES") { internal = internal.plus(other); other = ZERO; }

        if (!other.equals(dz(inv.otherTaxesAmount))) {
            out.push({ invoiceId: inv.id, otherTaxesAmount: other, vatPerceptionAmount: vat, iibbPerceptionAmount: iibb, internalTaxesAmount: internal });
        }
    }
    return out;
}

/**
 * Tomadas del comprobante que se computan sin aprobación una vez aplicado el
 * plan (la base las deja PENDING al crearlas o cambiarlas). `existing`: ya estaban
 * pendientes. Lo decidido a mano no se toca.
 */
function autoConfirmed(records: PerceptionRecord[], plan: ReturnType<typeof planPerceptions>, singleJurisdiction: boolean): { type: string; invoiceId: string; existing: boolean }[] {
    const by = new Map(plan.actions.flatMap((a) => (a.kind === "create" ? [] : [[a.recordId, a] as const])));
    const loose = records.filter((r) => !r.fromInvoice && r.review !== "REJECTED" && !plan.grouped.has(r.id)
        && (by.has(r.id) ? by.get(r.id)!.kind === "unlink" : r.invoiceId === null));
    const own = [
        ...records.filter((r) => r.fromInvoice && r.invoiceId !== null && r.description !== MANUAL_IIBB
            && (by.has(r.id) ? by.get(r.id)!.kind === "update" : r.review === "PENDING" && !r.reviewer))
            .map((r) => {
                const a = by.get(r.id);
                return { type: r.type, invoiceId: r.invoiceId!, agentCuit: r.agentCuit, amount: a?.kind === "update" ? a.amount : r.amount, jurisdictionCode: (a?.kind === "update" ? a.jurisdictionCode : null) ?? r.jurisdictionCode, existing: !a };
            }),
        ...plan.actions.flatMap((a) => (a.kind === "create" ? [{ ...a, existing: false }] : [])),
    ];
    return own.filter((o) => (o.type === IVA_PERCEPTION_TYPE || (singleJurisdiction && o.jurisdictionCode !== null))
        && possibleDuplicates(o, loose).length === 0);
}

/** Percepciones de IVA informadas por ARCA, pendientes y sin decisión, que quedan vinculadas a una compra con el mismo importe (con signo). */
export function confirmedInformed(records: PerceptionRecord[], plan: ReturnType<typeof planPerceptions>, invoices: Pick<PerceptionInvoice, "id" | "voucherCode" | "vatPerceptionAmount">[]): string[] {
    const by = new Map(plan.actions.flatMap((a) => (a.kind === "create" ? [] : [[a.recordId, a] as const])));
    const inv = new Map(invoices.map((i) => [i.id, i]));
    return records.filter((r) => {
        if (r.type !== IVA_PERCEPTION_TYPE || r.fromInvoice || r.review !== "PENDING" || r.reviewer || plan.grouped.has(r.id)) return false;
        const a = by.get(r.id);
        const target = a?.kind === "link" ? inv.get(a.invoiceId) : a?.kind === "unlink" ? undefined : r.invoiceId ? inv.get(r.invoiceId) : undefined;
        return !!target?.vatPerceptionAmount && signedPerception(target, target.vatPerceptionAmount).equals(r.amount);
    }).map((r) => r.id);
}

/** Informadas sin cruzar (`loose`) que podrían ser la misma percepción: mismo concepto, agente y signo, de importe igual o mayor. */
export function possibleDuplicates<R extends Pick<PerceptionRecord, "type" | "agentCuit" | "amount">>(own: Pick<PerceptionRecord, "type" | "agentCuit" | "amount">, loose: R[]): R[] {
    return loose.filter((r) => r.type === own.type && r.agentCuit === own.agentCuit && r.amount.isNegative() === own.amount.isNegative()
        && r.amount.abs().greaterThanOrEqualTo(own.amount.abs().minus(NUMBERLESS_TOLERANCE)));
}

/** Tipo de comprobante del F.2051 si corresponde crear o vincular automáticamente. */
function eligibleKind(inv: Pick<PerceptionInvoice, "voucherCode">): number | null {
    if (inv.voucherCode === null) return null;
    return F2051_TYPE_BY_KIND[voucherType(inv.voucherCode).kind] ?? null;
}

/** ¿Nota de crédito? (criterio del estudio: su percepción de IIBB resta la aplicada en la factura asociada). */
function isCreditNote(inv: Pick<PerceptionInvoice, "voucherCode">): boolean {
    return inv.voucherCode !== null && voucherType(inv.voucherCode).kind === "CREDIT_NOTE";
}

/** Percepción de IIBB: facturas y notas de débito suman; notas de crédito restan. */
function iibbEligible(inv: Pick<PerceptionInvoice, "voucherCode">): boolean {
    return eligibleKind(inv) !== null;
}

/** Importe con signo de la percepción tomada del comprobante (negativo en notas de crédito). */
export function signedPerception(inv: Pick<PerceptionInvoice, "voucherCode">, amount: Prisma.Decimal): Prisma.Decimal {
    return isCreditNote(inv) ? amount.negated() : amount;
}

type Tx = Pick<Prisma.TransactionClient, "invoice" | "taxRecord" | "clientJurisdiction" | "supplierOtherTaxesRule">;

/**
 * Escrituras por tramo. Cada ida y vuelta a la base cuesta ~0,25 s desde
 * Netlify (medido: ~9 s por tramo de 12 en DEV) y la transacción del llamador
 * vence a los 10 s (lib/period-lock):
 * la conciliación aplica a lo sumo este tope y avisa si quedó trabajo
 * (`pending`). Es idempotente: el tramo siguiente recalcula el plan y sigue.
 */
export const RECONCILE_MAX_WRITES = 8;
/**
 * Plazo de escritura por tramo, contado desde que empieza la conciliación (las
 * lecturas incluidas). Pasado el plazo no se inicia otra escritura: el tramo
 * cierra con `pending` y el siguiente sigue. Medido en producción: ~0,5 s por
 * ida y vuelta, y un tramo de 8 escrituras rozó los 10 s de la transacción.
 * Cada tramo hace al menos una escritura, para avanzar siempre.
 */
export const RECONCILE_DEADLINE_MS = 3500;

/** Concilia las percepciones del período (ver arriba), en tramos acotados. */
export async function reconcileInvoicePerceptions(
    tx: Tx,
    scope: { organizationId: string; periodId: string; clientId: string; profileId: string | null },
    opts: { assignment?: Assignment; maxWrites?: number; deadlineMs?: number; now?: () => number } = {},
): Promise<{ changes: number; pending: boolean }> {
    let budget = Math.max(1, opts.maxWrites ?? RECONCILE_MAX_WRITES);
    const now = opts.now ?? Date.now;
    const start = now();
    const deadline = opts.deadlineMs ?? RECONCILE_DEADLINE_MS;
    let writes = 0;
    /** ¿Se puede iniciar otra escritura en este tramo? (tope y plazo; la primera siempre). */
    const canWrite = () => budget > 0 && (writes === 0 || now() - start < deadline);
    const spend = () => { budget--; writes++; };
    const [invoices, records, jurisdictions, rules] = await Promise.all([
        tx.invoice.findMany({
            where: { organizationId: scope.organizationId, periodId: scope.periodId, category: "PURCHASES" },
            select: {
                id: true, voucherCode: true, pointOfSale: true, number: true, voucherDate: true, date: true,
                counterpartyDocType: true, counterpartyDocNumber: true, vatPerceptionAmount: true, iibbPerceptionAmount: true,
                otherTaxesAmount: true, internalTaxesAmount: true, period: { select: { month: true, year: true } },
            },
        }),
        tx.taxRecord.findMany({
            where: { organizationId: scope.organizationId, periodId: scope.periodId, type: { in: [IVA_PERCEPTION_TYPE, IIBB_PERCEPTION_TYPE] } },
            select: { id: true, type: true, nature: true, amount: true, agentCuit: true, voucherNumber: true, invoiceId: true, fromInvoice: true, jurisdictionCode: true, description: true, date: true, importSource: true, review: true, reviewer: true, updatedAt: true, pointOfSale:true, voucherKind: true },
        }),
        tx.clientJurisdiction.findMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId },
            select: { jurisdictionCode: true, isHeadquarters: true },
        }),
        tx.supplierOtherTaxesRule.findMany({
            where: { organizationId: scope.organizationId, clientId: scope.clientId },
            select: { supplierCuit: true, kind: true },
        }),
    ]);
    // Sede: la marcada (Convenio Multilateral) o, si el cliente tiene una sola jurisdicción, esa.
    const headquarters = jurisdictions.find((j) => j.isHeadquarters)?.jurisdictionCode ?? (jurisdictions.length === 1 ? jurisdictions[0].jurisdictionCode : null);
    // Importes como Decimal (también si llegan como número o texto) y sólo compras.
    const dec = (v: Prisma.Decimal | number | string | null | undefined) => (v === null || v === undefined ? null : new Prisma.Decimal(v));
    const purchases = invoices
        .filter((i) => (i as { category?: string }).category === undefined || (i as { category?: string }).category === "PURCHASES")
        .map((i) => ({
            ...i, vatPerceptionAmount: dec(i.vatPerceptionAmount), iibbPerceptionAmount: dec(i.iibbPerceptionAmount),
            otherTaxesAmount: dec(i.otherTaxesAmount), internalTaxesAmount: dec(i.internalTaxesAmount),
        }));
    const decRecords = records.map((r) => ({ ...r, amount: new Prisma.Decimal(r.amount) }));
    const ruleMap = new Map((rules ?? []).filter((r) => (OTHER_TAXES_KINDS as readonly string[]).includes(r.kind)).map((r) => [r.supplierCuit, r.kind as OtherTaxesKind]));

    // Compra de un mes anterior cuya percepción ARCA ya informó en otro período: no se computa de nuevo.
    const month = (d: Date) => d.toISOString().slice(0, 7);
    const late = purchases.filter((i) => {
        const date = i.voucherDate ?? i.date;
        return i.period && date && i.counterpartyDocType === 80 && positive(i.vatPerceptionAmount) && month(date) < `${i.period.year}-${String(i.period.month).padStart(2, "0")}`;
    });
    const informedBefore = late.length === 0 ? [] : await tx.taxRecord.findMany({
        where: {
            organizationId: scope.organizationId, periodId: { not: scope.periodId }, period: { clientId: scope.clientId }, type: IVA_PERCEPTION_TYPE,
            fromInvoice: false, review: { not: "REJECTED" }, agentCuit: { in: late.map((i) => i.counterpartyDocNumber!) },
        },
        select: { agentCuit: true, voucherNumber: true, date: true },
    });
    const computed = new Set(late.filter((i) => informedBefore.some((r) => r.agentCuit === i.counterpartyDocNumber
        && month(r.date) === month((i.voucherDate ?? i.date)!) && sameVoucherNumber(r.voucherNumber, i.pointOfSale, i.number))).map((i) => i.id));
    const toPlan = () => purchases.map((i) => (computed.has(i.id) ? { ...i, vatPerceptionAmount: null } : i));

    // 1) «Otros tributos» -> percepción de IVA (ARCA), percepción de IIBB o impuestos internos.
    const splits = planOtherTaxesSplit(purchases, decRecords, ruleMap);
    const splitsNow: OtherTaxesSplit[] = [];
    for (const split of splits) {
        if (!canWrite()) break;
        splitsNow.push(split);
        spend();
        await tx.invoice.updateMany({
            where: { id: split.invoiceId, organizationId: scope.organizationId, periodId: scope.periodId },
            data: {
                otherTaxesAmount: split.otherTaxesAmount, vatPerceptionAmount: split.vatPerceptionAmount,
                iibbPerceptionAmount: split.iibbPerceptionAmount, internalTaxesAmount: split.internalTaxesAmount,
                updatedById: scope.profileId,
            },
        });
        const inv = purchases.find((p) => p.id === split.invoiceId)!;
        Object.assign(inv, split);
    }
    // Las percepciones dependen de la separación completa: si faltan tramos, siguen después.
    if (splitsNow.length < splits.length || !canWrite()) {
        return { changes: splitsNow.length, pending: splitsNow.length < splits.length || planInvoicePerceptions(toPlan(), decRecords, headquarters, opts.assignment).length > 0 };
    }

    // 2) Percepciones del comprobante -> Retenciones/Percepciones.
    const plan = planPerceptions(toPlan(), decRecords, headquarters, opts.assignment);
    const actions = plan.actions;
    const by = scope.profileId;
    const org = scope.organizationId;
    let applied = 0;
    const of = <K extends PerceptionAction["kind"]>(kind: K) => actions.filter((a): a is Extract<PerceptionAction, { kind: K }> => a.kind === kind);
    // Primero las bajas y desvinculaciones (una sentencia cada una): liberan el índice único (comprobante, tipo).
    const deletes = of("delete"), unlinks = of("unlink");
    // Una excluida que ya se computa en otro período no puede cambiar ni reemplazarse.
    const touched = new Set(actions.flatMap((a) => ("recordId" in a ? [a.recordId] : [])));
    await assertNotCarried(tx, org, records.filter((r) => r.type === IIBB_PERCEPTION_TYPE && r.review === "REJECTED" && touched.has(r.id)).map((r) => r.id));
    if (deletes.length > 0) {
        if (!canWrite()) return { changes: splitsNow.length + applied, pending: true };
        spend();
        await tx.taxRecord.deleteMany({ where: { id: { in: deletes.map((a) => a.recordId) }, organizationId: org, fromInvoice: true } });
        applied += deletes.length;
    }
    const reported = new Map(records.filter(r => r.review === "REPORTED" && r.importSource && !r.fromInvoice)
        .map(r => [r.id, r.updatedAt]));
    const linkedReported: string[] = [];
    if (unlinks.length > 0) {
        const keep = unlinks.filter(a=>reported.has(a.recordId)).map(a=>a.recordId);
        if (keep.length && budget < 2 && writes > 0) return {changes:splitsNow.length+applied,pending:true};
        if (!canWrite()) return { changes: splitsNow.length + applied, pending: true };
        spend();
        await tx.taxRecord.updateMany({ where: { id: { in: unlinks.map((a) => a.recordId) }, organizationId: org }, data: { invoiceId: null, updatedById: by } });
        if (keep.length) {
            spend();
            linkedReported.push(...keep);
        }
        applied += unlinks.length;
    }
    // Vínculos y actualizaciones: una por registro, hasta el tope.
    const singles = [...of("link"), ...of("update")];
    for (const a of singles) {
        if (!canWrite()) break;
        // Reservar la sentencia final del lote antes del primer vínculo informado.
        if (a.kind === "link" && reported.has(a.recordId) && !linkedReported.length) {
            if (budget < 2 && writes > 0) break;
            spend();
        }
        spend();
        if (a.kind === "link") {
            const version = reported.get(a.recordId);
            const result = await tx.taxRecord.updateMany({
                where: { id: a.recordId, organizationId: org, periodId: scope.periodId,
                    ...(version ? { review: "REPORTED", updatedAt: version, invoiceId: null } : {}) },
                data: { invoiceId: a.invoiceId, updatedById: by },
            });
            if (version && result.count === 1) linkedReported.push(a.recordId);
        } else {
            await tx.taxRecord.updateMany({ where: { id: a.recordId, organizationId: org, fromInvoice: true }, data: { amount: a.amount, date: a.date, ...(a.jurisdictionCode !== undefined ? { jurisdictionCode: a.jurisdictionCode } : {}), updatedById: by } });
        }
        applied++;
    }
    // reset_tax_review invalida incluso un vínculo sin cambios fiscales.
    // En la misma transacción restauramos sólo las informadas que acabamos de vincular.
    if (linkedReported.length) {
        await tx.taxRecord.updateMany({
            where: { organizationId: org, periodId: scope.periodId, id: { in: linkedReported }, review: "PENDING" },
            data: { review: "REPORTED" },
        });
    }
    // Altas: todas en una sentencia.
    const creates = of("create");
    if (creates.length > 0 && canWrite()) {
        spend();
        await tx.taxRecord.createMany({
            data: creates.map((a) => ({
                organizationId: org, periodId: scope.periodId, type: a.type, amount: a.amount, date: a.date,
                nature: a.type === IVA_PERCEPTION_TYPE ? "PERCEPTION" as const : null,
                agentCuit: a.agentCuit, voucherTypeCode: a.type === IVA_PERCEPTION_TYPE ? a.voucherTypeCode : null,
                voucherNumber: a.type === IVA_PERCEPTION_TYPE ? a.voucherNumber : null,
                description: a.type === IVA_PERCEPTION_TYPE ? (a.amount.isNegative() ? "Tomada de la nota de crédito (resta la percepción de IVA)" : "Tomada del comprobante (percepción de IVA)")
                    : a.amount.isNegative() ? "Tomada de la nota de crédito (resta la percepción de IIBB, jurisdicción sede)"
                    : "Tomada del comprobante (percepción de IIBB, jurisdicción sede)",
                invoiceId: a.invoiceId, fromInvoice: true, jurisdictionCode: a.jurisdictionCode,
                createdById: by, updatedById: by,
            })),
        });
        applied += creates.length;
    }
    if (applied < actions.length) return { changes: splitsNow.length + applied, pending: true };
    // Las tomadas del comprobante se computan sin aprobación.
    const confirmed = autoConfirmed(decRecords, plan, jurisdictions.length === 1);
    for (const type of [IVA_PERCEPTION_TYPE, IIBB_PERCEPTION_TYPE]) {
        const rows = confirmed.filter((c) => c.type === type);
        if (rows.length === 0) continue;
        if (!canWrite()) return { changes: splitsNow.length + applied, pending: true };
        spend();
        await tx.taxRecord.updateMany({
            where: { organizationId: org, periodId: scope.periodId, type, fromInvoice: true, review: "PENDING", invoiceId: { in: rows.map((c) => c.invoiceId) } },
            data: { review: "REPORTED", updatedById: by },
        });
        applied += rows.filter((c) => c.existing).length;
    }
    // Informadas por ARCA (descarga de percepciones) vinculadas a la compra por el mismo importe: el comprobante las confirma.
    const informed = confirmedInformed(decRecords, plan, purchases);
    if (informed.length > 0) {
        if (!canWrite()) return { changes: splitsNow.length + applied, pending: true };
        spend();
        const r = await tx.taxRecord.updateMany({
            where: { organizationId: org, periodId: scope.periodId, id: { in: informed }, type: IVA_PERCEPTION_TYPE, fromInvoice: false, review: "PENDING" },
            data: { review: "REPORTED", updatedById: by },
        });
        applied += r.count;
    }
    return { changes: splitsNow.length + applied, pending: false };
}

/**
 * Después de conciliar con una jurisdicción elegida a mano: la percepción de IIBB
 * tomada del comprobante queda con esa jurisdicción, marcada como elegida y
 * pendiente de revisión. Con el Period ya bloqueado por el llamador; el updatedAt
 * leído detecta un cambio concurrente. MISSING: no hay percepción conciliable
 * (o es una informada por ARCA de otra jurisdicción); STALE: cambió entretanto.
 */
export async function markAssignedPerception(
    tx: Pick<Prisma.TransactionClient, "taxRecord">,
    scope: { organizationId: string; profileId: string | null },
    where: { invoiceId: string; periodId: string; organizationId: string; type: string },
    code: string,
): Promise<"OK" | "MISSING" | "STALE"> {
    const local = await tx.taxRecord.findFirst({ where });
    if (!local || (!local.fromInvoice && local.jurisdictionCode !== code)) return "MISSING";
    if (!local.fromInvoice) return "OK";
    if (local.review === "REJECTED") await assertNotCarried(tx, scope.organizationId, [local.id]);
    const updated = await tx.taxRecord.updateMany({
        where: { ...where, id: local.id, organizationId: scope.organizationId, fromInvoice: true, importSource: null, updatedAt: local.updatedAt },
        data: { jurisdictionCode: code, updatedById: scope.profileId, description: MANUAL_IIBB, review: "PENDING", evidence: null, reviewer: null, reviewedAt: null },
    });
    return updated.count === 1 ? "OK" : "STALE";
}

/**
 * Antes de borrar un comprobante (FK RESTRICT) o de vincular a mano otra
 * percepción del mismo tipo: borra las tomadas del comprobante (de ese tipo, si
 * se indica) y, al borrar el comprobante, desvincula las informadas por ARCA,
 * que quedan registradas. Con el Period ya bloqueado por el llamador.
 */
export async function releaseInvoicePerceptions(
    tx: Pick<Prisma.TransactionClient, "taxRecord">,
    scope: { organizationId: string; invoiceId: string; profileId: string | null },
    opts: { type?: string; unlinkReported: boolean },
): Promise<void> {
    if (!opts.type || opts.type === IIBB_PERCEPTION_TYPE) {
        const excluded = await tx.taxRecord.findMany({ where: { organizationId: scope.organizationId, invoiceId: scope.invoiceId, type: IIBB_PERCEPTION_TYPE, review: "REJECTED" }, select: { id: true } });
        await assertNotCarried(tx, scope.organizationId, excluded.map((r) => r.id));
    }
    await tx.taxRecord.deleteMany({ where: { organizationId: scope.organizationId, invoiceId: scope.invoiceId, fromInvoice: true, ...(opts.type ? { type: opts.type } : {}) } });
    if (opts.unlinkReported) {
        const where = { organizationId: scope.organizationId, invoiceId: scope.invoiceId };
        const reported = await tx.taxRecord.findMany({
            where: { ...where, review:"REPORTED", fromInvoice:false, importSource:{not:null} },
            select: { id:true },
        });
        await tx.taxRecord.updateMany({ where, data: { invoiceId: null, updatedById: scope.profileId } });
        if (reported.length) await tx.taxRecord.updateMany({
            where: { organizationId:scope.organizationId, id:{in:reported.map(r=>r.id)}, invoiceId:null, review:"PENDING" },
            data: { review:"REPORTED" },
        });
    }
}
