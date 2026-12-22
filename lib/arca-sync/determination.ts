import type { FilingDeclaration } from "./filing-browser";
import { VAT_REDUCTION_LABEL } from "../vat-reduction";

/** Renglones de «Determinación del impuesto» del F.2051: rótulo en la app, patrón en ARCA (la vista previa rotula distinto retenciones y percepciones) e importe esperado. */
export const determinationRows = (expected: { debit: string; credit: string }, d: FilingDeclaration) => [
    ["Débito fiscal de la declaración", "total del d[eé]bito fiscal del per[ií]odo", expected.debit],
    ["Crédito fiscal de la declaración", "total del cr[eé]dito fiscal del per[ií]odo", expected.credit],
    ["Saldo técnico anterior", "saldo t[eé]cnico a favor del contribuyente del per[ií]odo anterior", d.previousTechnicalBalance],
    [VAT_REDUCTION_LABEL, "reducci[oó]n del saldo t[eé]cnico[^$]*?", d.technicalReduction],
    ["Saldo técnico a favor de ARCA", "saldo t[eé]cnico a favor de arca", d.technicalBalanceArca],
    ["Saldo técnico a favor del contribuyente", "saldo t[eé]cnico a favor del contribuyente", d.technicalBalanceInFavor],
    ["Libre disponibilidad anterior", "libre disponibilidad del per[ií]odo anterior neto de usos", d.previousFreeBalance],
    ["Retenciones y percepciones del período", "total (?:de )?retenciones(?: y|,) percepciones (?:en el per[ií]odo|y pagos a cuenta neto de restituciones)", d.taxesTotal],
    ["Saldo de impuesto a favor de ARCA", "saldo de impuesto a favor de arca", d.balanceToPay],
    ["Libre disponibilidad a favor", "saldo de libre disponibilidad a favor del contribuyente del per[ií]odo", d.freeBalanceInFavor],
] as const;
