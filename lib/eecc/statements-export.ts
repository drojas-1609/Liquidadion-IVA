import * as XLSX from "xlsx";
import type { StmtPaper } from "./statements";
import type { EepnPaper } from "./equity-statement";
import type { AnnexPaper } from "./annexes";
import type { EfePaper } from "./cash-flow";
import type { RelatedPartiesPaper } from "./related-parties";
import type { NotesView } from "./notes";

/**
 * Estados en Excel (etapas EECC E4a y E4b): situación patrimonial, resultados,
 * evolución del patrimonio neto, flujo de efectivo, anexos I a VI, notas (texto del modelo
 * MOD-B-01 o ajustado, y las tablas 4 y 5), controles y
 * observaciones. Importes como número con formato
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

export function statementsWorkbook(p: StmtPaper, x: { equity: EepnPaper; annexes: AnnexPaper; cashFlow: EfePaper; relatedParties: RelatedPartiesPaper; notes?: NotesView }, meta: StmtExportMeta): Buffer {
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

    // Evolución del patrimonio neto.
    const eq = x.equity;
    XLSX.utils.book_append_sheet(wb, sheet([
        ...head("ESTADO DE EVOLUCIÓN DEL PATRIMONIO NETO", `Por el ejercicio finalizado el ${fmtDate(meta.endDate)}${comparing}`).slice(0, 5),
        ["Rubros", ...eq.columns.map((c) => c.label), "Total aportes de los propietarios", "Total resultados acumulados", `Total al ${fmtDate(meta.endDate)}`, ...(prior ? [`Total al ${fmtDate(p.comparative!.endDate)}`] : [])],
        ...eq.rows.map((r) => [r.subtotal ? r.label : `  ${r.label}`, ...eq.columns.map((c) => n(r.cells[c.key])), n(r.contributions), n(r.accumulated), n(r.total), ...(prior ? [n(r.prior)] : [])]),
        ...(prior && !eq.priorBreakdown ? [[], ["  (Comparativo: resultado y saldos al cierre según EECC del ejercicio anterior, sin desglose)"]] : []),
    ], [52, ...eq.columns.map(() => 16), 18, 18, 18, 18]), "Evolución del PN");

    // Flujo de efectivo (método directo).
    const cf = x.cashFlow;
    const efe: (string | number)[][] = [
        ...head("ESTADO DE FLUJO DE EFECTIVO", `Por el ejercicio finalizado el ${fmtDate(meta.endDate)}${comparing} — método directo${cf.synthetic ? " (presentación sintética)" : ""}`),
        ["VARIACIÓN DEL EFECTIVO"],
        ...[cf.opening, cf.change, cf.closing].map((r) => [`  ${r.label}`, "", ...amounts(r.current, r.prior)]),
        [], ["CAUSAS DE LA VARIACIÓN DEL EFECTIVO"],
    ];
    for (const sec of cf.sections) {
        if (sec.rows.length) efe.push([sec.label]);
        for (const r of sec.rows) efe.push([`  ${r.label}`, "", ...amounts(r.current, r.prior)]);
        efe.push([sec.total.label, "", ...amounts(sec.total.current, sec.total.prior)]);
    }
    efe.push([cf.change.label, "", ...amounts(cf.change.current, cf.change.prior)]);
    if (prior && !cf.priorBreakdown) efe.push([], ["  (Comparativo: efectivo al cierre según EECC del ejercicio anterior, sin desglose)"]);
    XLSX.utils.book_append_sheet(wb, sheet(efe, [70, 4, 18, 18]), "Flujo de efectivo");

    // Anexos.
    const ax = x.annexes;
    const an: (string | number)[][] = [["ANEXOS A LOS ESTADOS CONTABLES"]];
    for (const a of ax.fixedAssets) {
        an.push([], [a.title.toUpperCase()],
            ["Rubro", "Valor al inicio", "Altas", "Bajas", "Valor al cierre", "Amort. acum. al inicio", "Bajas", "Del ejercicio", "Amort. acum. al cierre", `Neto al ${fmtDate(meta.endDate)}`, "Neto al inicio"]);
        for (const r of [...a.rows.map((x) => ({ label: `  ${x.category}`, f: x.figures })), { label: "Totales", f: a.total }]) {
            const f = r.f;
            an.push([r.label, n(f.costStart), n(f.additions), n(f.disposals), n(f.costEnd), n(f.accumStart), n(f.accumDisposals), n(f.depreciation), n(f.accumEnd), n(f.netEnd), n(f.netStart)]);
        }
    }
    an.push([], ["ANEXO III — COSTO DE LOS BIENES VENDIDOS Y SERVICIOS PRESTADOS"], ["", fmtDate(meta.endDate), ...(prior ? [fmtDate(p.comparative!.endDate)] : [])]);
    for (const r of ax.annex3.rows) an.push([r.subtotal ? r.label : `  ${r.label}`, n(r.current), ...(prior ? [n(r.prior)] : [])]);
    an.push([], ["ANEXO IV — INFORMACIÓN REQUERIDA POR EL ART. 64 INC. B) DE LA LEY 19.550"],
        ["Concepto", ...ax.annex4.columns.map((c) => c.label), `Total al ${fmtDate(meta.endDate)}`, ...(prior ? [`Total al ${fmtDate(p.comparative!.endDate)}`] : [])]);
    for (const r of ax.annex4.rows) an.push([`  ${r.label}`, ...ax.annex4.columns.map((c) => n(r.cells[c.key])), n(r.total), ...(prior ? [n(r.prior)] : [])]);
    an.push(["Totales", ...ax.annex4.columns.map((c) => n(ax.annex4.totals[c.key])), n(ax.annex4.total), ...(prior ? [n(ax.annex4.priorTotal)] : [])]);
    const rp = x.relatedParties;
    if (rp.persons.length) {
        const cols = (cur: string, pri: string | null) => [n(cur), ...(prior ? [n(pri)] : [])];
        an.push([], ["ANEXO V — PARTES RELACIONADAS"], ["Saldos al cierre", "Rubro", fmtDate(meta.endDate), ...(prior ? [fmtDate(p.comparative!.endDate)] : [])]);
        for (const person of rp.persons) {
            an.push([`${person.fullName} (CUIT ${person.cuit})`]);
            for (const a of person.accounts) an.push([`  ${a.side === "RECEIVABLE" ? "Crédito" : "Deuda"}: ${a.name}`, a.groupLabel, ...cols(a.current, a.prior)]);
        }
        an.push(["Total créditos con partes relacionadas", "", ...cols(rp.totals.receivables, rp.totals.priorReceivables)]);
        an.push(["Total deudas con partes relacionadas", "", ...cols(rp.totals.payables, rp.totals.priorPayables)]);
        an.push([], ["Transacciones del ejercicio", "", fmtDate(meta.endDate)]);
        for (const person of rp.persons) {
            if (!person.transactions.length) continue;
            an.push([`${person.fullName} (CUIT ${person.cuit})`]);
            for (const t of person.transactions) an.push([`  ${t.label}`, "", n(t.amount)]);
        }
    }
    if (ax.annex6.items.length) {
        an.push([], ["ANEXO VI — INVERSIONES"], ["Características", "Moneda", "Cantidad", "Cotización", "Tipo de cambio", "Valor contable"]);
        for (const i of ax.annex6.items) an.push([`  ${i.kindLabel} — ${i.description}`, i.currency, Number(i.quantity), Number(i.unitPrice), i.exchangeRate ? Number(i.exchangeRate) : "", n(i.value)]);
        an.push(["Total", "", "", "", "", n(ax.annex6.total)], [], ["Por cuenta", "Costo reexpresado", "Valor contable"]);
        for (const a of ax.annex6.accounts) an.push([`  ${a.label}`, a.restatedCost === null ? "—" : n(a.restatedCost), n(a.value)]);
        if (prior) an.push([`Valor contable al ${fmtDate(p.comparative!.endDate)}`, "", n(ax.annex6.priorTotal)]);
    }
    XLSX.utils.book_append_sheet(wb, sheet(an, [48, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16]), "Anexos");

    const notes: (string | number)[][] = [["NOTAS A LOS ESTADOS CONTABLES"], []];
    // Notas de texto que van antes de la 4 (1 a 3); las posteriores a la 5 van al final.
    const textNote = (k: NonNullable<typeof x.notes>["notes"][number]) => {
        notes.push([`NOTA ${k.number} — ${k.title.toUpperCase()}`]);
        for (const line of (k.body ?? "").split("\n")) notes.push([line]);
        notes.push([]);
    };
    const textNotes = (x.notes?.notes ?? []).filter((k) => !k.table);
    for (const k of textNotes.filter((k) => k.number < 4)) textNote(k);
    notes.push(["", "", fmtDate(meta.endDate), ...(prior ? [fmtDate(p.comparative!.endDate)] : [])], ["NOTA 4 — COMPOSICIÓN DE LOS PRINCIPALES RUBROS"]);
    for (const note of p.compositionNotes) {
        notes.push([], [`${note.number}. ${note.title}`]);
        for (const l of note.lines) notes.push([`  ${l.label}`, "", ...amounts(l.current, l.prior)]);
        notes.push(["Total", "", ...amounts(note.total, note.priorTotal)]);
    }
    notes.push([], [`NOTA ${p.rfytNote.number} — RESULTADOS FINANCIEROS Y POR TENENCIA, INCLUIDO EL RECPAM`]);
    for (const l of p.rfytNote.lines) notes.push([`  ${l.label}`, "", ...amounts(l.current, p.rfytNote.priorBreakdown ? l.prior : null)]);
    notes.push(["Total", "", ...amounts(p.rfytNote.total, p.rfytNote.priorTotal)]);
    if (prior && !p.rfytNote.priorBreakdown) notes.push(["  (Comparativo: total según EECC del ejercicio anterior, sin desglose)"]);
    const later = textNotes.filter((k) => k.number > 5);
    if (later.length) notes.push([]);
    for (const k of later) textNote(k);
    XLSX.utils.book_append_sheet(wb, sheet(notes, [70, 4, 18, 18]), "Notas");

    XLSX.utils.book_append_sheet(wb, sheet([
        ["Controles"],
        ["Código", "Control", "Resultado", "Diferencia"],
        ...[...p.controls, ...x.equity.controls, ...x.cashFlow.controls, ...x.annexes.controls, ...x.relatedParties.controls].map((c) => [c.code, c.label, c.ok ? "Cumple" : "NO CUMPLE", n(c.difference)]),
        [],
        ["Comparativo"],
        ...(p.comparative
            ? [["Origen", p.comparative.source === "APP" ? "Ejercicio anterior registrado en la app" : "PDF de los EECC presentados (revisado por el contador)"], ["Cierre anterior", fmtDate(p.comparative.endDate)], ["Coeficiente de reexpresión", p.comparative.coefficient], ["Redondeo imputado al PN anterior", n(p.equity.priorRounding)]]
            : [["—", "Sin comparativo"]]),
        [],
        ["Observaciones"],
        ...(() => {
            const all = [...p.issues, ...x.equity.issues, ...x.cashFlow.issues, ...x.annexes.issues, ...x.relatedParties.issues, ...(x.notes?.issues ?? [])];
            return all.length ? all.map((i) => [i.level === "BLOCK" ? "Bloquea" : "Revisar", i.message]) : [["—", "Sin observaciones"]];
        })(),
    ], [12, 80, 14, 16]), "Controles");

    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
