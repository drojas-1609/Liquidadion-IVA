import * as XLSX from "xlsx";
import { INVESTMENT_KIND_LABEL, type InvestmentKind, type InvtPaper } from "./investments";

/**
 * Papel de trabajo de inversiones en Excel: resumen por cuenta, tenencia valuada
 * a la cotización de cierre, asiento propuesto y observaciones. Importes como número.
 */
const n = (s: string | null | undefined) => (s === null || s === undefined || s === "" ? "" : Number(s));

export interface InvtExportItem { position: number; accountId: string; kind: InvestmentKind; description: string; currency: string; quantity: string; unitPrice: string; exchangeRate: string | null; maturityDate: string | null; value: string }

export function investmentsWorkbook(p: InvtPaper, items: readonly InvtExportItem[], meta: { client: string; fiscalYear: string; startDate: string; endDate: string; source: string | null }, labels: Record<string, string>): Buffer {
    const wb = XLSX.utils.book_new();
    const lbl = (id: string | null) => (id ? labels[id] ?? id : "");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Inversiones — papel de trabajo"],
        ["Cliente", meta.client], ["Ejercicio", meta.fiscalYear], ["Desde", meta.startDate], ["Hasta", meta.endDate],
        ["Planilla", meta.source ?? ""],
        ["Criterio", "Valor al cierre: cantidad × cotización de cierre (× tipo de cambio en moneda extranjera); la diferencia con el mayor va a resultados financieros y por tenencia"],
        [],
        ["Cuenta", "Inversiones", "Valor al cierre", "Saldo del mayor", "Ajuste"],
        ...p.rows.map((r) => [lbl(r.accountId), r.items, n(r.closingValue), n(r.ledger), n(r.adjustment)]),
        ["Total", p.rows.reduce((a, r) => a + r.items, 0), n(p.total.closingValue), n(p.total.ledger), n(p.total.adjustment)],
        [],
        ["Resultado por tenencia y valuación", lbl(p.result.accountId)],
        ["Saldo antes del asiento", n(p.result.before)],
        ["Saldo después del asiento", n(p.result.after)],
        [],
        ["Observaciones"],
        ...(p.issues.length ? p.issues.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]]),
    ]), "Resumen");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Fila", "Cuenta", "Tipo", "Descripción", "Moneda", "Cantidad", "Cotización", "Tipo de cambio", "Vencimiento", "Valor"],
        ...items.map((i) => [i.position, lbl(i.accountId), INVESTMENT_KIND_LABEL[i.kind] ?? i.kind, i.description, i.currency, n(i.quantity), n(i.unitPrice), n(i.exchangeRate), i.maturityDate ?? "", n(i.value)]),
    ]), "Tenencia");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Cuenta", "Debe", "Haber", "Detalle"],
        ...p.entryLines.map((l) => [lbl(l.accountId), n(l.debit), n(l.credit), l.memo]),
    ]), "Asiento propuesto");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
