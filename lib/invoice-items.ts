import { Prisma } from "@prisma/client";
import { isExportVoucher } from "./arca/catalogs";
import { voucherSign } from "./invoice-model";
import type { IibbSaleSlice } from "./iibb/activity-base";

/**
 * Renglones de una venta con su propia actividad (facturas emitidas desde la app). Si un comprobante los tiene, la
 * apertura de IVA y la base de IIBB se arman por renglón; si no, con la actividad del comprobante, como siempre.
 */
export interface ItemAmounts { netAmount: Prisma.Decimal; vatAmount: Prisma.Decimal; exemptAmount: Prisma.Decimal; nonTaxedAmount: Prisma.Decimal }
export interface ExportItem extends ItemAmounts { vatRateCode: number | null; activityCode: string | null }

export const ITEM_IIBB_SELECT = { netAmount: true, vatAmount: true, exemptAmount: true, nonTaxedAmount: true, iibbActivityCode: true } satisfies Prisma.InvoiceItemSelect;
type IibbItem = ItemAmounts & { iibbActivityCode: string | null };

/** Porciones de base de IIBB, con signo. Misma base que el comprobante: neto + exento + no gravado, sin IVA; las E no suman. */
export function iibbItemSlices(inv: { voucherCode: number; pointOfSale: number; iibbActivityCode: string | null; items: readonly IibbItem[] }): (IibbSaleSlice & { vat: Prisma.Decimal })[] {
    const sign = voucherSign(inv.voucherCode), baseSign = isExportVoucher(inv.voucherCode) ? 0 : sign;
    return inv.items.map((i) => ({
        pointOfSale: inv.pointOfSale, manualCode: i.iibbActivityCode ?? inv.iibbActivityCode,
        base: i.netAmount.plus(i.exemptAmount).plus(i.nonTaxedAmount).times(baseSign), taxedBase: i.netAmount.times(baseSign), vat: i.vatAmount.times(sign),
    }));
}
