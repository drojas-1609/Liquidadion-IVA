import * as XLSX from "xlsx";
import type { InvPaper } from "./inventory";

/**
 * Papel de trabajo de bienes de cambio en Excel: resumen por cuenta (Anexo III),
 * recuento valuado, asiento propuesto y observaciones. Importes como número.
 */
const n = (s: string | null | undefined) => (s === null || s === undefined || s === "" ? "" : Number(s));

export interface InvExportItem { position: number; accountId: string; code: string | null; description: string; unit: string | null; quantity: string; unitCost: string; lastPurchaseDate: string | null; value: string }

export function inventoryWorkbook(p: InvPaper, items: readonly InvExportItem[], meta: { client: string; fiscalYear: string; startDate: string; endDate: string; source: string | null }, labels: Record<string, string>): Buffer {
    const wb = XLSX.utils.book_new();
    const lbl = (id: string | null) => (id ? labels[id] ?? id : "");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Bienes de cambio — papel de trabajo"],
        ["Cliente", meta.client], ["Ejercicio", meta.fiscalYear], ["Desde", meta.startDate], ["Hasta", meta.endDate],
        ["Planilla", meta.source ?? ""],
        ["Criterio", "Existencia final: cantidad × costo de la última compra antes del cierre; costo de ventas por diferencia de inventarios"],
        [],
        ["Cuenta", "Artículos", "Existencia final (recuento)", "Saldo del mayor", "Ajuste"],
        ...p.rows.map((r) => [lbl(r.accountId), r.items, n(r.finalValue), n(r.ledger), n(r.adjustment)]),
        ["Total", p.rows.reduce((a, r) => a + r.items, 0), n(p.total.finalValue), n(p.total.ledger), n(p.total.adjustment)],
        [],
        ["Costo de las mercaderías vendidas", lbl(p.cmv.accountId)],
        ["Saldo antes del asiento", n(p.cmv.before)],
        ["Saldo después del asiento", n(p.cmv.after)],
        [],
        ["Observaciones"],
        ...(p.issues.length ? p.issues.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]]),
    ]), "Resumen");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Fila", "Cuenta", "Código", "Artículo", "Unidad", "Cantidad", "Costo unitario", "Última compra", "Valor"],
        ...items.map((i) => [i.position, lbl(i.accountId), i.code ?? "", i.description, i.unit ?? "", n(i.quantity), n(i.unitCost), i.lastPurchaseDate ?? "", n(i.value)]),
    ]), "Recuento");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Cuenta", "Debe", "Haber", "Detalle"],
        ...p.entryLines.map((l) => [lbl(l.accountId), n(l.debit), n(l.credit), l.memo]),
    ]), "Asiento propuesto");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
