/**
 * Campos de una fila pendiente de importación que se pueden corregir en la
 * misma fila (nombres del Libro IVA Digital). Módulo puro, también para el navegador.
 */
/** Campos del comprobante que se pueden corregir en la fila (nombres del Libro IVA Digital). */
export const EDITABLE_VOUCHER_FIELDS = {
    date: { label: "Fecha (AAAAMMDD)", kind: "text" },
    docType: { label: "Tipo de documento", kind: "text" },
    docNumber: { label: "Número de documento", kind: "text" },
    name: { label: "Denominación", kind: "text" },
    operationCode: { label: "Código de operación", kind: "text" },
    total: { label: "Importe total", kind: "amount" },
    nonTaxed: { label: "No gravado", kind: "amount" },
    exempt: { label: "Exento", kind: "amount" },
    vatPerception: { label: "Percepción de IVA", kind: "amount" },
    nationalPerception: { label: "Percepción de impuestos nacionales", kind: "amount" },
    iibbPerception: { label: "Percepción de IIBB", kind: "amount" },
    municipalPerception: { label: "Percepción municipal", kind: "amount" },
    internalTaxes: { label: "Impuestos internos", kind: "amount" },
    otherTaxes: { label: "Otros tributos", kind: "amount" },
    computableCredit: { label: "Crédito fiscal computable", kind: "amount" },
} as const;
export type EditableVoucherField = keyof typeof EDITABLE_VOUCHER_FIELDS;
export const EDITABLE_ALIQUOT_FIELDS = ["rateCode", "net", "vat"] as const;
export type EditableAliquotField = (typeof EDITABLE_ALIQUOT_FIELDS)[number];

