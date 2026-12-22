import * as XLSX from "xlsx";
import type { AxiPaper } from "./axi";

/**
 * Papel de trabajo del ajuste por inflación en Excel: coeficientes, detalle por
 * cuenta y mes de origen, asiento propuesto y control del RECPAM. Los importes
 * van como número (dos decimales) y los coeficientes con seis.
 */
const n = (s: string | null) => (s === null ? "" : Number(s));

export function axiWorkbook(p: AxiPaper, meta: { client: string; fiscalYear: string; startDate: string; endDate: string }, labels: Record<string, string>): Buffer {
    const wb = XLSX.utils.book_new();
    const head: (string | number)[][] = [
        ["Ajuste por inflación — papel de trabajo (RT 54, método integral)"],
        ["Cliente", meta.client], ["Ejercicio", meta.fiscalYear], ["Desde", meta.startDate], ["Hasta", meta.endDate],
        ["Índice FACPCE del cierre anterior", n(p.openingIndex)], ["Índice FACPCE del cierre", n(p.closeIndex)],
        ["Coeficiente del ejercicio", n(p.annualCoefficient)], ["Inflación del ejercicio (%)", n(p.inflationPct)],
        [],
        ["Control del RECPAM"],
        ["Residual (asiento)", n(p.recpam.residual)], ["Por partidas monetarias", n(p.recpam.byMonetaryItems)],
        ["Diferencia", n(p.recpam.difference)], ["Tolerancia del ejercicio", n(p.recpam.tolerance)],
        ["Dentro de la tolerancia", p.recpam.withinTolerance ? "Sí" : "No"],
        [],
        ["Observaciones"],
        ...(p.issues.length ? p.issues.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(head), "Resumen");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Mes", "Índice FACPCE", "Coeficiente al cierre"],
        ...p.coefficients.map((c) => [c.month, n(c.index), n(c.coefficient)]),
    ]), "Coeficientes");

    const detail: (string | number)[][] = [["Cuenta", "Nombre", "Tratamiento", "Origen", "Importe nominal", "Coeficiente", "Importe reexpresado"]];
    for (const r of p.rows) {
        const t = r.treatment === "MONETARY" ? "Monetaria" : r.treatment === "CURRENT_VALUE" ? "Valor corriente (inventario)" : "Reexpresada";
        if (r.opening !== "0.00") detail.push([r.code, r.name, t, "Saldo inicial", n(r.opening), n(r.openingCoefficient), n(r.openingRestated)]);
        for (const m of r.months) detail.push([r.code, r.name, t, m.qualitative ? `${m.month} (variación cualitativa)` : m.month, n(m.nominal), n(m.coefficient), n(m.restated)]);
        detail.push([r.code, r.name, t, "Total", n(r.nominal), "", n(r.restated)]);
        detail.push([r.code, r.name, t, "Ajuste", "", "", n(r.adjustment)]);
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detail), "Detalle");

    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
        ["Cuenta", "Debe", "Haber", "Concepto"],
        ...p.entryLines.map((l) => [labels[l.accountId] ?? l.accountId, n(l.debit), n(l.credit), l.memo]),
    ]), "Asiento propuesto");

    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
