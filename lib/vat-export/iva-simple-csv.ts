import "server-only";
import { Prisma } from "@prisma/client";
import { computeProratedCredit, voucherSign } from "../invoice-model";
import { isExportVoucher } from "../arca/catalogs";
import { EXEMPT_OPERATION_CODES, effectiveBuyerType } from "./classification";
import { ExportFormatError, crlfJoin, csvAmount, encodeAnsi } from "./text";
import type { ExportFile, ExportInvoice, OmittedFile } from "./types";

/**
 * Los cuatro CSV de "Apertura de otros conceptos" de IVA Simple (Portal IVA →
 * Ajustes y otros conceptos), según "IVA simple – Especificación de
 * Importaciones Apertura de otros conceptos"
 * (https://www.arca.gob.ar/iva/documentos/LID-Ajustes-y-otros-conceptos-para-generar-la-DJ.pdf,
 * consultado el 06/11/2026). Un registro por combinación de la apertura
 * (no por comprobante), separador ";" y "," decimal.
 *
 * Forma del archivo: encabezado y campos como las plantillas de ejemplo de
 * IVA Simple (encabezado entre comillas, CRLF, sin salto final) y la cantidad
 * completa de campos del diseño en cada registro (los vacíos del final se
 * escriben, como en los ejemplos del PDF). El diseño no fija un encabezado: si
 * ARCA rechazara la primera línea, ver docs/presentacion-iva/README.md.
 *
 *  1) Débito Fiscal: actividad · tipo de operación (1 cosas muebles, obras,
 *     locaciones y servicios; 2 bienes de uso; 3 no gravadas o exentas, excepto
 *     exportaciones) · tipo de sujeto (1 RI, 2 monotributo, 3 consumidor final,
 *     exento y no alcanzado) · alícuota · neto · débito facturado · débito de
 *     operaciones de dación en pago (Decreto 1145/09, sólo beneficiarios) ·
 *     neto exento o no gravado (sólo tipo 3).
 *  2) Restitución de Débito Fiscal (notas de crédito emitidas): tipo 1 (incluye
 *     bienes de uso) o 2 (no gravadas o exentas); sin dación en pago.
 *  3) Crédito Fiscal: concepto · alícuota · neto · crédito facturado · computable.
 *     Con prorrateo global, el computable de cada renglón es el coeficiente del
 *     período × su IVA: la ley no distingue por concepto, la proporción es la
 *     misma para todo el crédito de uso indistinto (Ley de IVA, art. 13). El
 *     total es el del motor (redondeado una sola vez); los centavos de
 *     diferencia van al renglón de mayor IVA prorrateado.
 *  4) Restitución de Crédito Fiscal (notas de crédito recibidas): concepto ·
 *     alícuota · neto · crédito facturado.
 *
 * Fuera de los CSV (no los contemplan): exportaciones, saldo técnico y de libre
 * disponibilidad anteriores, retenciones y percepciones y el crédito por
 * contribuciones a la Seguridad Social: van en el resumen de conceptos a cargar.
 */

export const IVA_SIMPLE_FILE_NAMES = {
    DEBIT: "IVA_SIMPLE_DEBITO_FISCAL.csv",
    DEBIT_RESTITUTION: "IVA_SIMPLE_RESTITUCION_DEBITO_FISCAL.csv",
    CREDIT: "IVA_SIMPLE_CREDITO_FISCAL.csv",
    CREDIT_RESTITUTION: "IVA_SIMPLE_RESTITUCION_CREDITO_FISCAL.csv",
} as const;

export const IVA_SIMPLE_HEADERS = {
    DEBIT: ["Actividad", "Tipo de Operacion", "Tipo de sujeto comprador", "Codigo de Alicuota", "Monto Neto Gravado", "Debito Fiscal Facturado", "Debito Fiscal O.D.P.", "Monto Neto Exento o No Gravado"],
    DEBIT_RESTITUTION: ["Actividad", "Tipo de Operacion", "Tipo de sujeto comprador", "Codigo de Alicuota", "Monto Neto Gravado", "Debito Fiscal a Restituir", "Monto Neto Exento o No Gravado"],
    CREDIT: ["Concepto", "Codigo de Alicuota", "Monto Neto Gravado", "Credito Fiscal Facturado", "Credito Fiscal Computable"],
    CREDIT_RESTITUTION: ["Concepto", "Codigo de Alicuota", "Monto Neto Gravado", "Credito Fiscal Facturado"],
} as const;

const MAX_INT = 13;
const ZERO = new Prisma.Decimal(0);
const z = (d: Prisma.Decimal | null) => d ?? ZERO;

const OPERATION_TYPE_CODE: Record<string, string> = { GOODS_SERVICES: "1", CAPITAL_GOODS: "2" };
const BUYER_TYPE_CODE: Record<string, string> = { RESPONSABLE_INSCRIPTO: "1", MONOTRIBUTO: "2", CONSUMIDOR_FINAL_EXENTO_NO_ALCANZADO: "3" };
const CONCEPT_CODE: Record<string, string> = { GOODS: "1", LEASES: "2", SERVICES: "3", CAPITAL_GOODS: "4" };
/** Alícuotas de la apertura (mismos códigos que las Tablas del Sistema). */
const APERTURA_RATES = new Set([3, 9, 8, 4, 5, 6]);

function rate(code: number): string {
    if (!APERTURA_RATES.has(code)) throw new ExportFormatError(`alícuota ${code} fuera de la apertura`);
    return String(code);
}

class Acc {
    private m = new Map<string, Prisma.Decimal[]>();
    add(key: string, values: Prisma.Decimal[]): void {
        const cur = this.m.get(key);
        this.m.set(key, cur ? cur.map((v, i) => v.plus(values[i])) : values);
    }
    entries(): [string, Prisma.Decimal[]][] {
        return [...this.m.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
    }
}

/** Totales de cada CSV para la conciliación con el motor. */
export interface IvaSimpleTotals {
    debitVat: Prisma.Decimal;
    debitOdp: Prisma.Decimal;
    debitExempt: Prisma.Decimal;
    debitRestitutionVat: Prisma.Decimal;
    creditVat: Prisma.Decimal;
    creditComputable: Prisma.Decimal;
    creditRestitutionVat: Prisma.Decimal;
    /** Exportaciones (fuera de la apertura): total con signo. */
    exportsTotal: Prisma.Decimal;
}

export interface IvaSimpleResult {
    files: ExportFile[];
    omitted: OmittedFile[];
    totals: IvaSimpleTotals;
}

function csvFile(name: string, header: readonly string[], rows: string[][]): ExportFile {
    const lines = [header.map((h) => `"${h}"`).join(";"), ...rows.map((r) => r.join(";"))];
    return { name, bytes: encodeAnsi(crlfJoin(lines)), records: rows.length };
}

/** Una venta con renglones clasificados cuenta como una operación por renglón, cada una en su actividad. */
function byActivity(inv: ExportInvoice): ExportInvoice[] {
    if (!inv.items?.length || inv.voucherCode === null || isExportVoucher(inv.voucherCode)) return [inv];
    const parts = inv.items.map((i): ExportInvoice => ({
        ...inv, items: undefined, activityCode: i.activityCode ?? inv.activityCode, exemptAmount: i.exemptAmount, nonTaxedAmount: i.nonTaxedAmount,
        vatLines: i.vatRateCode === null ? [] : [{ vatRateCode: i.vatRateCode, netAmount: i.netAmount, vatAmount: i.vatAmount, creditAllocation: "NOT_APPLICABLE", computableVatAmount: null }],
    }));
    const totals = (list: ExportInvoice[]) => list.reduce(([net, vat, plain], x) => [
        x.vatLines.reduce((s, l) => s.plus(l.netAmount), net), x.vatLines.reduce((s, l) => s.plus(l.vatAmount), vat), plain.plus(z(x.exemptAmount)).plus(z(x.nonTaxedAmount)),
    ], [ZERO, ZERO, ZERO]);
    const whole = totals([inv]);
    if (totals(parts).some((t, i) => !t.equals(whole[i]))) throw new ExportFormatError("los renglones no suman el total del comprobante");
    return parts;
}

/**
 * Genera los CSV. Exige comprobantes ya clasificados: ante un dato faltante
 * lanza ExportFormatError (los controles de classification.ts lo informan antes).
 */
export function writeIvaSimpleFiles(invoices: ExportInvoice[], globalCoefficient: Prisma.Decimal | null = null): IvaSimpleResult {
    const debit = new Acc(), debitExempt = new Acc(), restDebit = new Acc(), restDebitExempt = new Acc(), credit = new Acc(), restCredit = new Acc();
    let exportsTotal = ZERO;
    for (const inv of invoices.flatMap(byActivity)) {
        if (inv.voucherCode === null) throw new ExportFormatError("comprobante sin modelo contable");
        const nc = voucherSign(inv.voucherCode) === -1;
        if (inv.category === "SALES") {
            if (isExportVoucher(inv.voucherCode)) {
                exportsTotal = exportsTotal.plus(z(inv.voucherTotalAmount).times(nc ? -1 : 1));
                continue;
            }
            if (inv.activityCode === null || !/^\d{6}$/.test(inv.activityCode)) throw new ExportFormatError("venta sin actividad");
            const act = inv.activityCode;
            const exemptPart = z(inv.exemptAmount).plus(z(inv.nonTaxedAmount));
            for (const l of inv.vatLines) {
                // ARCA arma sus totales con la alícuota del Libro: el neto al 0 % va con su tipo de sujeto, no con lo exento
                // (visto el 23/12/2026; con el neto en «no gravadas o exentas» no admite la presentación).
                if (l.vatRateCode === 3 && l.netAmount.isZero()) continue;
                if (l.vatRateCode === 3 && !EXEMPT_OPERATION_CODES.has(inv.operationCode ?? "")) throw new ExportFormatError("venta al 0 % sin código de operación exenta, no gravada o no alcanzada");
                if (inv.saleOperationType === null) throw new ExportFormatError("venta sin tipo de operación");
                const buyer = effectiveBuyerType(inv);
                if (buyer === null) throw new ExportFormatError("venta sin tipo de sujeto comprador");
                const odp = inv.dationInPayment ? l.vatAmount : ZERO;
                if (nc) {
                    // Restitución: tipo 1 comprende también los bienes de uso.
                    restDebit.add(`${act};1;${BUYER_TYPE_CODE[buyer]};${rate(l.vatRateCode)}`, [l.netAmount, l.vatAmount]);
                } else {
                    debit.add(`${act};${OPERATION_TYPE_CODE[inv.saleOperationType]};${BUYER_TYPE_CODE[buyer]};${rate(l.vatRateCode)}`, [l.netAmount, l.vatAmount, odp]);
                }
            }
            if (!exemptPart.isZero()) (nc ? restDebitExempt : debitExempt).add(act, [exemptPart]);
        } else if (inv.category === "PURCHASES") {
            for (const l of inv.vatLines) {
                if (l.netAmount.isZero() && l.vatAmount.isZero()) continue;
                const global = l.creditAllocation === "GLOBAL_PRORATION";
                if (global && !nc && globalCoefficient === null) throw new ExportFormatError("crédito con prorrateo global sin coeficiente");
                if (inv.purchaseCreditConcept === null) throw new ExportFormatError("compra sin concepto del crédito");
                const key = `${CONCEPT_CODE[inv.purchaseCreditConcept]};${rate(l.vatRateCode)}`;
                const computable = l.creditAllocation === "DIRECT_COMPUTABLE" ? z(l.computableVatAmount) : ZERO;
                if (nc) restCredit.add(key, [l.netAmount, l.vatAmount]);
                else credit.add(key, [l.netAmount, l.vatAmount, computable, global ? l.vatAmount : ZERO]);
            }
        }
    }

    // [neto, facturado, computable directo, IVA sujeto a prorrateo] -> [neto, facturado, computable]
    const creditEntries = credit.entries();
    if (globalCoefficient !== null) {
        const prorated = creditEntries.map(([, v]) => computeProratedCredit(globalCoefficient, v[3]));
        const target = computeProratedCredit(globalCoefficient, creditEntries.reduce((s, [, v]) => s.plus(v[3]), ZERO));
        const largest = creditEntries.reduce((m, [, v], i) => (v[3].greaterThan(creditEntries[m][1][3]) ? i : m), 0);
        if (prorated.length > 0) prorated[largest] = prorated[largest].plus(target.minus(prorated.reduce((s, x) => s.plus(x), ZERO)));
        creditEntries.forEach((e, i) => { e[1] = [e[1][0], e[1][1], e[1][2].plus(prorated[i])]; });
    }

    const a = (d: Prisma.Decimal) => csvAmount(d, MAX_INT);
    // Al 0 %, ARCA rechaza el IVA «0,00» y exige «0» (débito: mensaje del 23/12/2026; en los otros tres, por analogía).
    const vatOf = (key: string, d: Prisma.Decimal) => (key.endsWith(";3") && d.isZero() ? "0" : a(d));
    const debitRows = [
        ...debit.entries().map(([k, [net, vat, odp]]) => [...k.split(";"), a(net), vatOf(k, vat), odp.isZero() ? "" : a(odp), ""]),
        ...debitExempt.entries().map(([act, [ex]]) => [act, "3", "", "", "", "", "", a(ex)]),
    ];
    const restDebitRows = [
        ...restDebit.entries().map(([k, [net, vat]]) => [...k.split(";"), a(net), vatOf(k, vat), ""]),
        ...restDebitExempt.entries().map(([act, [ex]]) => [act, "2", "", "", "", "", a(ex)]),
    ];
    const creditRows = creditEntries.map(([k, [net, vat, comp]]) => [...k.split(";"), a(net), vatOf(k, vat), vatOf(k, comp)]);
    const restCreditRows = restCredit.entries().map(([k, [net, vat]]) => [...k.split(";"), a(net), vatOf(k, vat)]);

    const sumCol = (acc: Acc, i: number) => acc.entries().reduce((s, [, v]) => s.plus(v[i]), ZERO);
    const totals: IvaSimpleTotals = {
        debitVat: sumCol(debit, 1),
        debitOdp: sumCol(debit, 2),
        debitExempt: sumCol(debitExempt, 0),
        debitRestitutionVat: sumCol(restDebit, 1),
        creditVat: sumCol(credit, 1),
        creditComputable: creditEntries.reduce((s, [, v]) => s.plus(v[2]), ZERO),
        creditRestitutionVat: sumCol(restCredit, 1),
        exportsTotal,
    };

    const files: ExportFile[] = [];
    const omitted: OmittedFile[] = [];
    const push = (name: string, header: readonly string[], rows: string[][], none: string) => {
        if (rows.length > 0) files.push(csvFile(name, header, rows));
        else omitted.push({ name, reason: none });
    };
    push(IVA_SIMPLE_FILE_NAMES.DEBIT, IVA_SIMPLE_HEADERS.DEBIT, debitRows, "no hay operaciones que generen débito fiscal en la apertura");
    push(IVA_SIMPLE_FILE_NAMES.DEBIT_RESTITUTION, IVA_SIMPLE_HEADERS.DEBIT_RESTITUTION, restDebitRows, "no hay notas de crédito emitidas");
    push(IVA_SIMPLE_FILE_NAMES.CREDIT, IVA_SIMPLE_HEADERS.CREDIT, creditRows, "no hay compras con IVA discriminado");
    push(IVA_SIMPLE_FILE_NAMES.CREDIT_RESTITUTION, IVA_SIMPLE_HEADERS.CREDIT_RESTITUTION, restCreditRows, "no hay notas de crédito recibidas con IVA discriminado");
    return { files, omitted, totals };
}
