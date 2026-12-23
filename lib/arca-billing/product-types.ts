/** Sin `server-only`: lo usa la pantalla. */
export const PRODUCT_VAT = ["21", "10.5", "27", "EXENTO", "NO_GRAVADO"] as const;
export type ProductVat = (typeof PRODUCT_VAT)[number];
export const PRODUCT_VAT_LABEL: Record<ProductVat, string> = { "21": "21 %", "10.5": "10,5 %", "27": "27 %", EXENTO: "Exento", NO_GRAVADO: "No gravado" };
export interface ProductView { id: string; name: string; kind: "PRODUCT" | "SERVICE"; vat: ProductVat | null; activityCode: string | null; iibbActivityCode: string | null; active: boolean }
export type ProductInput = Omit<ProductView, "id"> & { id?: string };

/** Las de «Comprobantes en línea» de ARCA. Sólo van impresas: el servicio de emisión no las recibe. */
export const SALE_CONDITIONS = ["Contado", "Tarjeta de Débito", "Tarjeta de Crédito", "Cuenta Corriente", "Cheque", "Transferencia Bancaria", "Otra", "Otros medios de pago electrónico"] as const;

/** Número escrito a mano: «1.234,56», «1.000» (mil) y «1234.56». */
export function plainNumber(text: string): string {
    const t = text.trim();
    return t.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t;
}
