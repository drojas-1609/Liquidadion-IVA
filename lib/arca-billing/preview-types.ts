import type { Currency, Fce, VoucherKind } from "./voucher";

/** Lo que se muestra antes de emitir. Importes ya calculados, como texto. */
export interface VoucherPreview {
    confirm: string; letter: string; kind: VoucherKind; code: number; point: number; date: string; service: { from: string; to: string } | null; due: string | null; payment: string; currency: Currency;
    receiver: { name: string; doc: string; docType: number; condition: number; address: string; country: number | null; taxId: string | null };
    fce: Fce | null;
    lines: { description: string; quantity: string; price: string; vat: string | null; amount: string; activityCode: string | null; iibbActivityCode: string | null }[];
    vat: { rate: string; base: string; amount: string }[];
    totals: { net: string; exempt: string; untaxed: string; total: string };
}

/** Comprobante que corrige una nota, buscado por número. `associatedId`: se emitió desde la app. */
export interface OriginalView {
    associatedId: string | null; date: string; currency: Currency; total: string;
    receiver: { docType: number; doc: string; name: string; condition: number | null };
    /** false: sólo figura en las ventas de la app, que no guardan la moneda original. */
    inArca: boolean;
}
