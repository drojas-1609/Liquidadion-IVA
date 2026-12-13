import * as XLSX from "xlsx";
import type { StmtPaper } from "./statements";

/**
 * Estados básicos en Excel (etapa EECC E4a): situación patrimonial, resultados,
 * notas 4 y 5, controles y observaciones. Importes como número con formato
 * contable (negativos entre paréntesis, cero como «-»). El PDF para la firma es E5.
 */
const NUM_FMT = '#,##0.00;(#,##0.00);"-"';
const n = (s: string | null | undefined) => (s === null || s === undefined || s === "" ? "" : Number(s));
const fmtDate = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

function sheet(rows: (string | number)[][], widths: number[]) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    for (const addr of Object.keys(ws)) {
        const c = ws[addr] as XLSX.CellObject | undefined;
        if (addr[0] !== "!" && c && c.t === "n") c.z = NUM_FMT;
    }
    ws["!cols"] = widths.map((wch) => ({ wch }));
    return ws;
}

export interface StmtExportMeta { client: string; fiscalYear: string; number: number | null; startDate: string; endDate: string }

export function statementsWorkbook(p: StmtPaper, meta: StmtExportMeta): Buffer {
    const wb = XLSX.utils.book_new();
    const prior = p.comparative !== null;
    const head = (title: string, subtitle: string) => [
        [meta.client], [title], [subtitle], ["En moneda homogénea (Nota 1.3)"], [],
        ["", "Referencia", fmtDate(meta.endDate), ...(prior ? [fmtDate(p.comparative!.endDate)] : [])],
    ];
    const amounts = (cur: string, pri: string | null) => [n(cur), ...(prior ? [n(pri)] : [])];
    const section = (title: string, s: StmtPaper["assets"]["current"], total: string) => [
        [title],
        ...s.rows.map((r) => [`  ${r.label}`, r.ref, ...amounts(r.current, r.prior)]),
        [`Total del ${total}`, "", ...amounts(s.total, s.priorTotal)],
    ];
    const comparing = prior ? `, comparativo con el ${fmtDate(p.comparative!.endDate)}` : "";

    XLSX.utils.book_append_sheet(wb, sheet([
        ...head("ESTADO DE SITUACIÓN PATRIMONIAL", `Al ${fmtDate(meta.endDate)}${comparing}`),
        ["ACTIVO"],
        ...section("Activo corriente", p.assets.current, "activo corriente"),
        ...section("Activo no corriente", p.assets.nonCurrent, "activo no corriente"),
        ["TOTAL DEL ACTIVO", "", ...amounts(p.assets.total, p.assets.priorTotal)],
        [],
        ["PASIVO"],
        ...section("Pasivo corriente", p.liabilities.current, "pasivo corriente"),
        ...section("Pasivo no corriente", p.liabilities.nonCurrent, "pasivo no corriente"),
        ["TOTAL DEL PASIVO", "", ...amounts(p.liabilities.total, p.liabilities.priorTotal)],
        [],
        ["PATRIMONIO NETO (según estado respectivo)", "", ...amounts(p.equity.current, p.equity.prior)],
        ["TOTAL DEL PASIVO Y PATRIMONIO NETO", "", ...amounts(p.liabilitiesAndEquity.current, p.liabilitiesAndEquity.prior)],
    ], [52, 22, 18, 18]), "Situación patrimonial");

    XLSX.utils.book_append_sheet(wb, sheet([
        ...head("ESTADO DE RESULTADOS", `Por el ejercicio finalizado el ${fmtDate(meta.endDate)}${comparing}`),
        ...p.er.map((r) => [r.subtotal ? r.label : `  ${r.label}`, r.ref, ...amounts(r.current, r.prior)]),
    ], [60, 14, 18, 18]), "Resultados");

    const notes: (string | number)[][] = [["NOTAS A LOS ESTADOS CONTABLES"], [], ["", "", fmtDate(meta.endDate), ...(prior ? [fmtDate(p.comparative!.endDate)] : [])], ["NOTA 4 — COMPOSICIÓN DE LOS PRINCIPALES RUBROS"]];
    for (const note of p.compositionNotes) {
        notes.push([], [`${note.number}. ${note.title}`]);
        for (const l of note.lines) notes.push([`  ${l.label}`, "", ...amounts(l.current, l.prior)]);
        notes.push(["Total", "", ...amounts(note.total, note.priorTotal)]);
    }
    notes.push([], [`NOTA ${p.rfytNote.number} — RESULTADOS FINANCIEROS Y POR TENENCIA, INCLUIDO EL RECPAM`]);
    for (const l of p.rfytNote.lines) notes.push([`  ${l.label}`, "", ...amounts(l.current, p.rfytNote.priorBreakdown ? l.prior : null)]);
    notes.push(["Total", "", ...amounts(p.rfytNote.total, p.rfytNote.priorTotal)]);
    if (prior && !p.rfytNote.priorBreakdown) notes.push(["  (Comparativo: total según EECC del ejercicio anterior, sin desglose)"]);
    XLSX.utils.book_append_sheet(wb, sheet(notes, [70, 4, 18, 18]), "Notas");

    XLSX.utils.book_append_sheet(wb, sheet([
        ["Controles"],
        ["Código", "Control", "Resultado", "Diferencia"],
        ...p.controls.map((c) => [c.code, c.label, c.ok ? "Cumple" : "NO CUMPLE", n(c.difference)]),
        [],
        ["Comparativo"],
        ...(p.comparative
            ? [["Origen", p.comparative.source === "APP" ? "Ejercicio anterior registrado en la app" : "PDF de los EECC presentados (revisado por el contador)"], ["Cierre anterior", fmtDate(p.comparative.endDate)], ["Coeficiente de reexpresión", p.comparative.coefficient], ["Redondeo imputado al PN anterior", n(p.equity.priorRounding)]]
            : [["—", "Sin comparativo"]]),
        [],
        ["Observaciones"],
        ...(p.issues.length ? p.issues.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]]),
    ], [12, 80, 14, 16]), "Controles");

    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
