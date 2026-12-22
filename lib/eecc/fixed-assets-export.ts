import * as XLSX from "xlsx";
import { FA_ANNEX_LABEL, FA_ANNEXES, type FaPaper } from "./fixed-assets";

/**
 * Papel de trabajo de bienes de uso e intangibles en Excel: Anexos I y II por
 * rubro (histórico y en moneda de cierre), detalle por bien, asiento propuesto y
 * control contra el mayor. Importes como número (dos decimales).
 */
const n = (s: string | null | undefined) => (s === null || s === undefined ? "" : Number(s));
const COLS = ["Rubro", "Origen al inicio", "Altas", "Bajas", "Origen al cierre", "Amort. acum. al inicio", "Bajas (amort.)", "Amortización del ejercicio", "Amort. acum. al cierre", "Neto al cierre", "Neto al inicio"];
type Fig = FaPaper["rows"][number]["historic"];
const figs = (f: Fig) => [n(f.costStart), n(f.additions), n(f.disposals), n(f.costEnd), n(f.accumStart), n(f.accumDisposals), n(f.depreciation), n(f.accumEnd), n(f.netEnd), n(f.netStart)];

export function fixedAssetsWorkbook(p: FaPaper, meta: { client: string; fiscalYear: string; startDate: string; endDate: string }, labels: Record<string, string>): Buffer {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Bienes de uso e intangibles — papel de trabajo"],
        ["Cliente", meta.client], ["Ejercicio", meta.fiscalYear], ["Desde", meta.startDate], ["Hasta", meta.endDate],
        ["Criterio", "Lineal por vida útil; año completo en el ejercicio de alta y nada en el de baja"],
        [],
        ["Observaciones"],
        ...(p.issues.length ? p.issues.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]]),
    ]), "Resumen");
    for (const view of ["historic", "restated"] as const) {
        const aoa: (string | number)[][] = [];
        for (const a of FA_ANNEXES) {
            const rows = p.rows.filter((r) => r.annex === a);
            if (!rows.length) continue;
            aoa.push([`${FA_ANNEX_LABEL[a]} — ${view === "historic" ? "valores históricos" : "moneda de cierre"}`], COLS);
            for (const r of rows) aoa.push([r.category, ...(r[view] ? figs(r[view] as Fig) : COLS.slice(1).map(() => ""))]);
            const t = p.totals[a][view];
            aoa.push(["Total", ...(t ? figs(t) : COLS.slice(1).map(() => ""))], []);
        }
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa.length ? aoa : [["Sin bienes en el ejercicio"]]), view === "historic" ? "Anexos históricos" : "Anexos moneda de cierre");
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Anexo", "Rubro", "Bien", "Alta", "Vida útil (años)", "Ejercicios previos", "Situación", "Coeficiente", "Costo histórico", "Amortización del ejercicio", "Neto al cierre (histórico)", "Neto al cierre (moneda de cierre)"],
        ...p.details.map((d) => [d.annex, d.category, d.description, d.acquisitionDate, d.usefulLifeYears, d.yearsBefore, ({ ACTIVE: "Vigente", ADDED: "Alta", DISPOSED: "Baja", ADDED_DISPOSED: "Alta y baja" } as const)[d.status], n(d.coefficient), n(d.historic.costStart === "0.00" ? d.historic.additions : d.historic.costStart), n(d.historic.depreciation), n(d.historic.netEnd), n(d.restated?.netEnd)]),
    ]), "Detalle por bien");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Cuenta", "Debe", "Haber", "Leyenda"],
        ...p.entryLines.map((l) => [labels[l.accountId] ?? l.accountId, n(l.debit), n(l.credit), l.memo]),
        [],
        ["Control contra el mayor (con el asiento)"],
        ["Cuenta", "Tipo", "Según anexo", "Según mayor", "Diferencia"],
        ...p.ledger.map((l) => [labels[l.accountId] ?? l.accountId, l.kind === "COST" ? "Origen" : "Amort. acumulada", n(l.expected), n(l.ledger), n(l.difference)]),
    ]), "Asiento propuesto");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
