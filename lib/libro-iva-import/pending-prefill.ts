import "server-only";
import type { PrismaClient } from "@prisma/client";
import { VAT_RATES } from "../arca/catalogs";
import { D, sum } from "../decimal";
import { EMPTY_FIELDS, type InvoiceFormState } from "../invoice-form-client";
import { EMPTY_SELECTION } from "../invoice-form-options";
import { isStoredRecord, pendingFieldValues } from "./pending";

/**
 * «Corregir y cargar» (módulo Comprobantes, A2): datos de una fila pendiente
 * para precargar el alta manual. Sólo lo que el archivo trae sin dudas; la
 * condición frente al IVA de la contraparte no la informa el Libro IVA Digital
 * y la elige la persona. Con más de una alícuota el alta manual (una sola
 * alícuota) no alcanza: se precarga sin neto ni alícuota y se avisa.
 */
const TURIVA_CODES = [195, 196, 197];

export async function loadPendingPrefill(
    db: Pick<PrismaClient, "importPendingRow">,
    scope: { organizationId: string; periodId: string },
    pendingId: string,
    direction: "SALES" | "PURCHASES",
): Promise<{ state: InvoiceFormState; note: string } | null> {
    const row = await db.importPendingRow.findFirst({
        where: { id: pendingId, organizationId: scope.organizationId, periodId: scope.periodId, category: direction, resolution: null },
        select: { voucherRecord: true, aliquotRecords: true },
    });
    if (!row || !isStoredRecord(row.voucherRecord)) return null;
    const v = pendingFieldValues(row.voucherRecord);
    const aliquots = (Array.isArray(row.aliquotRecords) ? row.aliquotRecords : []).filter(isStoredRecord).map(pendingFieldValues);
    const date = /^\d{8}$/.test(v.date ?? "") ? `${v.date.slice(0, 4)}-${v.date.slice(4, 6)}-${v.date.slice(6, 8)}` : null;
    const int = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : null);
    const single = aliquots.length === 1 ? aliquots[0] : null;
    const rate = single ? VAT_RATES.find((r) => r.code === int(single.rateCode))?.rate ?? null : null;
    const net = single ? D(single.net ?? "0").abs() : aliquots.length === 0 ? null : sum(aliquots.map((a) => D(a.net ?? "0").abs()));
    const state: InvoiceFormState = {
        selection: { ...EMPTY_SELECTION, date, voucherCode: int(v.voucherCode), docType: int(v.docType), vatRate: rate },
        fields: {
            ...EMPTY_FIELDS,
            counterpartyName: (v.name ?? "").trim(),
            docNumber: (v.docNumber ?? "").replace(/^0+(?=\d)/, "").trim(),
            pointOfSale: v.pointOfSale ? String(Number(v.pointOfSale)) : "",
            number: v.number ? v.number.replace(/^0+(?=\d)/, "") : "",
            netAmount: single && net ? net.toFixed(2) : "",
        },
    };
    const note = aliquots.length > 1
        ? `Datos precargados desde la importación. El archivo trae ${aliquots.length} alícuotas: el alta manual admite una sola; si necesitás varias, corregí la fila en la importación.`
        : TURIVA_CODES.includes(int(v.voucherCode) ?? 0)
            ? "Datos precargados desde la fila pendiente de importación. Elegí la condición frente al IVA (consumidor final o cliente del exterior): ahí vuelven a aparecer el comprobante, la alícuota y los importes. Después elegí la relación TurIVA y el documento del turista (la clase T no admite el documento 99) y guardá."
            : "Datos precargados desde la fila pendiente de importación: elegí la condición frente al IVA (al elegirla vuelven a aparecer el comprobante, el documento y la alícuota), revisalos y guardá. La fila deja de figurar como pendiente.";
    return { state, note };
}
