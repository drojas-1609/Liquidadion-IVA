import { Prisma } from "@prisma/client";
import { sum } from "./decimal";
import { voucherSign } from "./invoice-model";
import { jurisdictionName } from "./iibb/jurisdictions";

/**
 * Convenio Multilateral — ventas del año calendario por jurisdicción del
 * comprador, como INSUMO del coeficiente de ingresos (art. 2 del Convenio).
 * No reemplaza el cálculo del coeficiente unificado ni toca la liquidación.
 *
 * Criterios del estudio (28/11/2026):
 * - Año calendario por período IVA (enero a diciembre).
 * - Ingresos sin IVA: la base de IIBB de cada venta (gravado + neto sin
 *   discriminar + no gravado + exento; lib/invoice-model.ts, iibbSalesBase).
 *   Las notas de crédito restan.
 * - Jurisdicción: la provincia de la ficha del comprador (ClientCounterparty).
 *   Sin ficha, sin provincia o sin documento (consumidor final): el domicilio
 *   del cliente que liquida (su jurisdicción sede, o la única que tenga). Si no, renglón
 *   «Sin jurisdicción».
 *
 * Lógica pura: los importes llegan ya agrupados.
 */

const ZERO = new Prisma.Decimal(0);

export interface SalesGroup {
    /** null = comprobante heredado (sin código): el importe ya tiene signo. */
    voucherCode: number | null;
    docType: number | null;
    docNumber: string | null;
    name: string | null;
    amount: Prisma.Decimal;
    count: number;
}

export interface JurisdictionRow {
    /** null = sin jurisdicción (no hay sede cargada). */
    code: string | null;
    name: string;
    /** Atribuido por la provincia de la ficha del comprador. */
    byRecord: Prisma.Decimal;
    /** Atribuido por el domicilio del cliente (sin ficha, sin provincia o sin documento). */
    byDomicile: Prisma.Decimal;
    total: Prisma.Decimal;
    /** Participación sobre el total del año (0 a 1), 6 decimales; null si el total es 0. */
    share: Prisma.Decimal | null;
}

export interface DomicileBuyer {
    docType: number | null;
    docNumber: string | null;
    name: string;
    amount: Prisma.Decimal;
    count: number;
    /** Por qué fue al domicilio. */
    reason: "NO_DOCUMENT" | "NO_RECORD" | "NO_PROVINCE";
}

export interface RecordBuyer {
    docType: number;
    docNumber: string;
    name: string;
    /** Provincia de la ficha (código CM). */
    code: string;
    amount: Prisma.Decimal;
    count: number;
}

export interface CmSalesReport {
    rows: JurisdictionRow[];
    total: Prisma.Decimal;
    headquarters: string | null;
    /** Compradores atribuidos por domicilio, de mayor a menor importe (para completar la ficha). */
    domicileBuyers: DomicileBuyer[];
    /** Compradores atribuidos por la provincia de su ficha, de mayor a menor importe. */
    recordBuyers: RecordBuyer[];
}

export function attributeSalesByJurisdiction(
    groups: SalesGroup[],
    provinceByDoc: ReadonlyMap<string, string | null>,
    headquarters: string | null,
): CmSalesReport {
    const byCode = new Map<string | null, { byRecord: Prisma.Decimal[]; byDomicile: Prisma.Decimal[] }>();
    const bucket = (code: string | null) => {
        let b = byCode.get(code);
        if (!b) byCode.set(code, (b = { byRecord: [], byDomicile: [] }));
        return b;
    };
    const buyers = new Map<string, DomicileBuyer>();
    const recBuyers = new Map<string, RecordBuyer>();

    for (const g of groups) {
        const signed = g.voucherCode === null ? g.amount : g.amount.times(voucherSign(g.voucherCode));
        const hasDoc = g.docType !== null && g.docNumber !== null && g.docNumber.trim() !== "" && !/^0+$/.test(g.docNumber.trim());
        const key = hasDoc ? docKey(g.docType as number, g.docNumber as string) : null;
        const province = key !== null ? provinceByDoc.get(key) : undefined;
        if (province) {
            bucket(province).byRecord.push(signed);
            const rb = recBuyers.get(key as string);
            if (rb) { rb.amount = rb.amount.plus(signed); rb.count += g.count; if (!rb.name && g.name) rb.name = g.name.trim(); }
            else recBuyers.set(key as string, { docType: g.docType as number, docNumber: (g.docNumber as string).trim(), name: (g.name ?? "").trim(), code: province, amount: signed, count: g.count });
            continue;
        }
        bucket(headquarters).byDomicile.push(signed);
        const reason: DomicileBuyer["reason"] = key === null ? "NO_DOCUMENT" : province === undefined ? "NO_RECORD" : "NO_PROVINCE";
        const bk = key ?? "—";
        const prev = buyers.get(bk);
        if (prev) {
            prev.amount = prev.amount.plus(signed);
            prev.count += g.count;
            if (!prev.name && g.name) prev.name = g.name.trim();
        } else {
            buyers.set(bk, {
                docType: key === null ? null : g.docType, docNumber: key === null ? null : (g.docNumber as string).trim(),
                name: key === null ? "Sin documento (consumidor final)" : (g.name ?? "").trim(),
                amount: signed, count: g.count, reason,
            });
        }
    }

    const total = sum([...byCode.values()].flatMap((b) => [...b.byRecord, ...b.byDomicile]));
    const rows: JurisdictionRow[] = [...byCode.entries()].map(([code, b]) => {
        const byRecord = sum(b.byRecord), byDomicile = sum(b.byDomicile);
        const t = byRecord.plus(byDomicile);
        return {
            code, name: code === null ? "Sin jurisdicción (sin sede cargada)" : jurisdictionName(code),
            byRecord, byDomicile, total: t,
            share: total.isZero() ? null : t.dividedBy(total).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP),
        };
    });
    rows.sort((a, b) => b.total.comparedTo(a.total) || (a.code ?? "999").localeCompare(b.code ?? "999"));
    const domicileBuyers = [...buyers.values()].sort((a, b) => b.amount.abs().comparedTo(a.amount.abs()));
    const recordBuyers = [...recBuyers.values()].sort((a, b) => b.amount.abs().comparedTo(a.amount.abs()));
    return { rows, total: total ?? ZERO, headquarters, domicileBuyers, recordBuyers };
}

export function docKey(docType: number, docNumber: string): string {
    return `${docType}|${docNumber.trim()}`;
}
