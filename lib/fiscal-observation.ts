import type { Invoice, TaxRecord } from "@prisma/client";
import { sameVoucherNumber, signedIibb } from "./invoice-perceptions";
import { formatMoney } from "./format";

type RecordData = Pick<TaxRecord, "type"|"importSource"|"description"|"fromInvoice"|"amount"|"agentCuit"|"date"|"voucherNumber">;
type Purchase = Pick<Invoice, "vatPerceptionAmount"|"iibbPerceptionAmount"|"counterpartyDocNumber"|"voucherCode"|"pointOfSale"|"number"|"date"|"voucherDate">;

export function fiscalObservation(t:RecordData, invoice?:Purchase):string {
    if (t.fromInvoice || (!t.importSource && !t.description?.includes("de ARCA)")) ||
        !["PERCEPCION IVA","PERCEPCION IIBB"].includes(t.type)) return "";
    if (!invoice) return "Sin compra vinculada. Revisá el comprobante, extracto o resumen de tarjeta.";
    const iva = t.type === "PERCEPCION IVA";
    const value = iva ? invoice.vatPerceptionAmount :
        invoice.iibbPerceptionAmount && signedIibb(invoice, invoice.iibbPerceptionAmount);
    const notes:string[] = [];
    if (!value || !value.equals(t.amount)) notes.push(value ? "Compra $"+formatMoney(value.toFixed(2))+" · organismo $"+formatMoney(t.amount.toFixed(2)) : "Sin importe discriminado en la compra");
    if (t.agentCuit && invoice.counterpartyDocNumber !== t.agentCuit) notes.push("CUIT distinto");
    if ((invoice.voucherDate ?? invoice.date)?.getTime() !== t.date.getTime()) notes.push("Fecha distinta");
    if (iva && t.voucherNumber && !sameVoucherNumber(t.voucherNumber,invoice.pointOfSale,invoice.number)) notes.push("Número distinto");
    return notes.join(" · ");
}
