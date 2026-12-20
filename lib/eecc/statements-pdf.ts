import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { Prisma } from "@prisma/client";
import type { StmtPaper } from "./statements";
import type { EepnPaper } from "./equity-statement";
import type { AnnexPaper } from "./annexes";
import type { EfePaper } from "./cash-flow";
import type { RelatedPartiesPaper } from "./related-parties";
import type { NotesView } from "./notes";
import type { MemoriaView } from "./memoria";
import type { AuditReportView } from "./audit-report";

/**
 * EECC E5a: PDF de los estados contables para la firma, en el orden del estudio
 * (especificación v1.2, sección 8.1): carátula sin pie, índice, Memoria, datos de la
 * entidad y composición del capital, estados básicos (evolución del PN apaisada),
 * anexos (I, II y IV apaisados), notas e informe del auditor.
 *
 * Cada hoja, salvo la carátula, lleva «Denominación de la entidad: …» y el pie
 * «Firmas EECC»: a la izquierda quien firma por la administración y a la derecha el
 * auditor con «Firmado a los efectos de su identificación con mi informe de fecha …»
 * (la misma fecha en todas las hojas). Lo que falta en el sistema no se inventa: se
 * escribe «[INFORMACIÓN FALTANTE: …]» (principio P1). En esta etapa el PDF sale siempre
 * como BORRADOR (marca de agua); la Memoria y el informe se completan en E5b y E5c.
 * El PDF no lleva restricciones de seguridad: después tiene que poder recibir la firma
 * digital del contador fuera del sistema.
 */

type Dec = Prisma.Decimal;
const D = (v: string | number) => new Prisma.Decimal(v);

export const DRAFT_WATERMARK = "BORRADOR – NO APTO PARA PRESENTACIÓN";
export const missingText = (what: string) => `[INFORMACIÓN FALTANTE: ${what}]`;

// ——— Datos de entrada ———

export interface PdfEntity {
    name: string;
    cuit: string;
    legalFormLabel: string | null;
    address: string | null;
    locality: string | null;
    province: string | null;
    mainActivity: string | null;
    duration: string | null;
    statuteRegisteredOn: string | null;
    noAmendments: boolean;
    lastAmendmentOn: string | null;
    lastAmendmentReference: string | null;
    registryReference: string | null;
    registryCorrelative: string | null;
    controlBody: string | null;
    entitySizeLabel: string | null;
    /** Norma contable adoptada y resolución del Consejo (parámetros versionados de la jurisdicción). */
    standard: string | null;
    adoptionResolution: string | null;
}
export interface PdfSigner { fullName: string; position: string; cuit: string }
export interface PdfAuditor { fullName: string; title: string; registration: string; cuit: string }
export interface PdfCapitalEvent { kind: string; date: string; shareClass: string; quantity: string; nominalValue: string; subscribedAmount: string; paidInAmount: string }

export interface StatementsPdfMeta {
    entity: PdfEntity;
    fiscalYear: { number: number | null; startDate: string; endDate: string };
    /** Ejercicio comparativo (número y fechas, si se conocen). */
    comparative: { number: number | null; startDate: string | null; endDate: string } | null;
    officer: PdfSigner | null;
    auditor: PdfAuditor | null;
    /** Fecha del informe del auditor (la decide el auditor; E5c). */
    reportDate: string | null;
    capitalEvents: PdfCapitalEvent[];
}

export interface StatementsPdfInput {
    paper: StmtPaper;
    equity: EepnPaper;
    annexes: AnnexPaper;
    cashFlow: EfePaper;
    relatedParties: RelatedPartiesPaper;
    notes: NotesView;
    /** Memoria (E5b); sin ella la hoja queda como INFORMACIÓN FALTANTE. */
    memoria?: MemoriaView | null;
    /** Informe del auditor (E5c); sin él la hoja queda como INFORMACIÓN FALTANTE. */
    auditReport?: AuditReportView | null;
}

/** Última nota y rango de anexos presentes (leyenda, índice y Memoria). */
export function documentRefs(x: Pick<StatementsPdfInput, "notes" | "annexes" | "relatedParties">): { lastNote: number; annexRange: string } {
    const lastNote = Math.max(5, ...x.notes.notes.map((k) => k.number));
    // CENCyA 28: bienes de uso III, intangibles V, VII, VIII y IX; partes relacionadas e inversiones van en notas.
    if (x.annexes.model === "ESFL") {
        const esfl = [...x.annexes.fixedAssets.map((a) => (a.annex === "I" ? "III" : "V")), "VII", "VIII", "IX"];
        return { lastNote, annexRange: `${esfl[0]} a ${esfl[esfl.length - 1]}` };
    }
    const romans: string[] = [
        ...x.annexes.fixedAssets.map((a) => a.annex as string),
        "III", "IV",
        ...(x.relatedParties.persons.length ? ["V"] : []),
        ...(x.annexes.annex6.items.length ? ["VI"] : []),
    ];
    return { lastNote, annexRange: romans.length > 1 ? `${romans[0]} a ${romans[romans.length - 1]}` : romans[0] };
}

// ——— Formato ———

export const fmtDate = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
export const longDate = (s: string) => `${Number(s.slice(8, 10))} de ${MONTHS[Number(s.slice(5, 7)) - 1]} de ${s.slice(0, 4)}`;
const group = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** Importe es-AR: negativos entre paréntesis, cero «-», sin dato vacío. */
export function pdfAmount(v: string | null | undefined): string {
    if (v === null || v === undefined || v === "") return "";
    const d = D(v);
    if (d.isZero()) return "-";
    const [int, frac] = d.abs().toFixed(2).split(".");
    const body = `${group(int)},${frac}`;
    return d.isNegative() ? `(${body})` : body;
}
const plainNumber = (v: string, dp: number) => {
    const [int, frac] = D(v).abs().toFixed(dp).split(".");
    return `${D(v).isNegative() ? "-" : ""}${group(int)}${frac ? `,${frac}` : ""}`;
};

// ——— Modelo intermedio (hojas y bloques) ———

export type Footer = "NONE" | "EECC" | "ADMIN_END" | "AUDITOR_END";
export interface TableColumn { header: string; width: number; align?: "left" | "right" }
export interface TableRow { cells: string[]; bold?: boolean; indent?: number; rule?: boolean }
export type Block =
    | { kind: "heading"; text: string }
    | { kind: "paragraph"; text: string; bold?: boolean }
    | { kind: "table"; columns: TableColumn[]; rows: TableRow[] }
    | { kind: "fields"; rows: [string, string][] }
    | { kind: "spacer" };
export interface Sheet {
    key: string;
    /** Rótulo del índice (null = no figura). */
    indexLabel: string | null;
    title: string;
    subtitle: string | null;
    landscape: boolean;
    footer: Footer;
    /** Leyenda de notas y anexos al pie (sólo los estados básicos). */
    legend: string | null;
    blocks: Block[];
}

export interface CapitalRow { shareClass: string; quantity: string; nominalValue: string; subscribed: string; paidIn: string }
/** Composición del capital al cierre por clase y valor nominal (suscripción, aumentos, reducciones e integraciones). */
export function capitalComposition(events: PdfCapitalEvent[], endDate: string): CapitalRow[] {
    const rows = new Map<string, { shareClass: string; nominal: Dec; quantity: Dec; subscribed: Dec; paidIn: Dec }>();
    const ev = events.filter((e) => e.date <= endDate);
    const sign = (k: string) => (k === "REDUCTION" ? -1 : 1);
    const keyOf = (e: PdfCapitalEvent) => `${e.shareClass.trim().toLowerCase()}|${D(e.nominalValue).toFixed(4)}`;
    for (const e of ev.filter((x) => x.kind !== "PAYMENT")) {
        const k = keyOf(e);
        const r = rows.get(k) ?? { shareClass: e.shareClass.trim(), nominal: D(e.nominalValue), quantity: D(0), subscribed: D(0), paidIn: D(0) };
        r.quantity = r.quantity.add(D(e.quantity).mul(sign(e.kind)));
        r.subscribed = r.subscribed.add(D(e.subscribedAmount).mul(sign(e.kind)));
        r.paidIn = r.paidIn.add(D(e.paidInAmount).mul(sign(e.kind)));
        rows.set(k, r);
    }
    for (const e of ev.filter((x) => x.kind === "PAYMENT")) {
        // La integración va a la clase que coincide; si no hay coincidencia, a la primera.
        const target = rows.get(keyOf(e)) ?? [...rows.values()].find((r) => r.shareClass.toLowerCase() === e.shareClass.trim().toLowerCase()) ?? [...rows.values()][0];
        if (target) target.paidIn = target.paidIn.add(D(e.paidInAmount));
    }
    return [...rows.values()].filter((r) => !r.quantity.isZero() || !r.subscribed.isZero()).map((r) => ({
        shareClass: r.shareClass, quantity: r.quantity.toFixed(0), nominalValue: r.nominal.toFixed(4), subscribed: r.subscribed.toFixed(2), paidIn: r.paidIn.toFixed(2),
    }));
}

/** Claves de las hojas de importes (llevan la unidad de medida bajo el título). */
const AMOUNT_SHEETS = new Set(["esp", "er", "eepn", "efe", "annex-I", "annex-II", "annex-III", "annex-IV", "annex-V", "annex-VI", "notes"]);

/** Arma las hojas del PDF en el orden del estudio. Puro: no lee la base. */
export function buildStatementsSheets(x: StatementsPdfInput, meta: StatementsPdfMeta): Sheet[] {
    const p = x.paper;
    const end = meta.fiscalYear.endDate;
    const priorEnd = p.comparative?.endDate ?? null;
    const prior = priorEnd !== null;
    const dateCols = (labelWidth: number, ref = true): TableColumn[] => [
        { header: "", width: labelWidth },
        ...(ref ? [{ header: "Ref.", width: 50 }] : []),
        { header: `${fmtDate(end)} $`, width: 90, align: "right" as const },
        ...(priorEnd ? [{ header: `${fmtDate(priorEnd)} $`, width: 90, align: "right" as const }] : []),
    ];
    const amounts = (cur: string | null, pri: string | null) => [pdfAmount(cur), ...(prior ? [pdfAmount(pri)] : [])];
    const fyNumber = meta.fiscalYear.number;
    const period = `Por el ejercicio económico${fyNumber ? ` N° ${fyNumber}` : ""} iniciado el ${fmtDate(meta.fiscalYear.startDate)} y finalizado el ${fmtDate(end)}${prior ? ", comparativo con el ejercicio anterior" : ""}`;
    const atClose = `Al ${fmtDate(end)}${priorEnd ? `, comparativo con el ${fmtDate(priorEnd)}` : ""}`;

    // Notas y anexos presentes (leyenda e índice).
    const textNotes = x.notes.notes.filter((k) => !k.table);
    const { lastNote, annexRange } = documentRefs(x);
    const legend = `Las notas 1 a ${lastNote} y los anexos ${annexRange} que se acompañan forman parte integrante de estos estados contables.`;

    const e = meta.entity;
    const esflModel = x.paper.model === "ESFL";
    const domicile = [e.address, e.locality, e.province ? `Provincia de ${e.province}` : null].filter(Boolean).join(", ");
    const sheets: Sheet[] = [];

    // 1. Carátula.
    sheets.push({
        key: "cover", indexLabel: null, title: "ESTADOS CONTABLES", subtitle: null, landscape: false, footer: "NONE", legend: null,
        blocks: [
            { kind: "fields", rows: [
                ["Denominación de la entidad", e.name],
                ["Domicilio legal", domicile || missingText("domicilio legal")],
                ["CUIT", e.cuit],
            ] },
            { kind: "spacer" },
            { kind: "paragraph", bold: true, text: `Ejercicio económico${fyNumber ? ` N° ${fyNumber}` : ` ${missingText("número de ejercicio")}`}` },
            { kind: "paragraph", text: `Iniciado el ${longDate(meta.fiscalYear.startDate)} y finalizado el ${longDate(end)}${prior ? ", presentado en forma comparativa con el ejercicio anterior" : ""}.` },
            { kind: "spacer" },
            { kind: "paragraph", text: e.standard
                ? `Normas contables profesionales: ${e.standard}${e.adoptionResolution ? `, adoptada por la ${e.adoptionResolution}` : ` ${missingText("resolución de adopción del Consejo Profesional")}`}.`
                : `Normas contables profesionales: ${missingText("jurisdicción del Consejo Profesional en los datos de la entidad")}.` },
            ...(e.entitySizeLabel ? [{ kind: "paragraph" as const, text: `Categoría de la entidad: ${e.entitySizeLabel}.` }] : []),
        ],
    });

    // 2. Índice (los números de hoja se completan al dibujar).
    sheets.push({ key: "index", indexLabel: null, title: "ÍNDICE", subtitle: `Estados contables al ${fmtDate(end)}${fyNumber ? ` — Ejercicio económico N° ${fyNumber}` : ""}`, landscape: false, footer: "EECC", legend: null, blocks: [] });

    // 3. Memoria (E5b): borrador del sistema con los textos de la administración.
    const memo = x.memoria;
    sheets.push({
        key: "memoria", indexLabel: "Memoria del órgano de administración", title: "MEMORIA DEL ÓRGANO DE ADMINISTRACIÓN", subtitle: memo?.subtitle ?? null, landscape: false, footer: "ADMIN_END", legend: null,
        blocks: memo ? memo.blocks : [{ kind: "paragraph", text: missingText("borrador de la Memoria (datos de la entidad y estados del ejercicio)") }],
    });

    // 4. Datos de la entidad y composición del capital.
    const capital = capitalComposition(meta.capitalEvents, end);
    const amendment = e.noAmendments ? "no registra" : e.lastAmendmentOn ? `${fmtDate(e.lastAmendmentOn)}${e.lastAmendmentReference ? ` (${e.lastAmendmentReference})` : ""}` : missingText("fecha de la última modificación del estatuto o «no registra»");
    const comp = meta.comparative;
    sheets.push({
        key: "entity", indexLabel: esflModel ? "Datos de la entidad" : "Datos de la entidad y composición del capital", title: `ESTADOS CONTABLES AL ${fmtDate(end)}`, subtitle: null, landscape: false, footer: "EECC", legend: null,
        blocks: [
            { kind: "fields", rows: [
                ["Actividad principal", e.mainActivity ?? missingText("actividad principal")],
                ["CUIT", e.cuit],
                ["Domicilio legal", domicile || missingText("domicilio legal")],
                ...(e.legalFormLabel ? [[esflModel ? "Tipo de entidad" : "Tipo societario", e.legalFormLabel] as [string, string]] : []),
                ["Duración", e.duration ?? missingText(esflModel ? "duración de la entidad" : "duración de la sociedad")],
                ["Inscripción del estatuto", e.statuteRegisteredOn ? fmtDate(e.statuteRegisteredOn) : missingText("fecha de inscripción del estatuto")],
                ["Última modificación del estatuto", amendment],
                ["Organismo de control", e.controlBody ?? missingText("organismo de control")],
                ["Identificación del registro", e.registryReference ?? missingText("identificación de registro en el organismo de control")],
                ...(e.registryCorrelative ? [["N° correlativo", e.registryCorrelative] as [string, string]] : []),
                ["Ejercicio económico", `${fyNumber ? `N° ${fyNumber}, ` : ""}iniciado el ${fmtDate(meta.fiscalYear.startDate)} y finalizado el ${fmtDate(end)}`],
                ...(comp ? [["Ejercicio comparativo", `${comp.number ? `N° ${comp.number}, ` : ""}${comp.startDate ? `iniciado el ${fmtDate(comp.startDate)} y ` : ""}finalizado el ${fmtDate(comp.endDate)}`] as [string, string]] : []),
                ["Unidad de medida", `Moneda homogénea del ${fmtDate(end)} (Nota 1)`],
            ] },
            // Una entidad sin fines de lucro no tiene capital accionario.
            ...(esflModel ? [] : [{ kind: "spacer" as const }, { kind: "heading" as const, text: `Composición del capital al ${fmtDate(end)}` }, capital.length
                ? { kind: "table", columns: [
                    { header: "Clase", width: 150 }, { header: "Cantidad", width: 80, align: "right" }, { header: "V. N. unitario $", width: 80, align: "right" },
                    { header: "Suscripto $", width: 90, align: "right" }, { header: "Integrado $", width: 90, align: "right" },
                ], rows: capital.map((c) => ({ cells: [c.shareClass, plainNumber(c.quantity, 0), plainNumber(c.nominalValue, 2), pdfAmount(c.subscribed), pdfAmount(c.paidIn)] })) }
                : { kind: "paragraph", text: missingText("movimientos del capital (suscripción e integración) en los datos de la entidad") }] as Block[]),
        ],
    });

    // 5. Estado de situación patrimonial.
    const espRows: TableRow[] = [];
    const section = (title: string, s: StmtPaper["assets"]["current"], total: string) => {
        espRows.push({ cells: [title], bold: true });
        for (const r of s.rows) espRows.push({ cells: [r.label, r.ref, ...amounts(r.current, r.prior)], indent: 10 });
        espRows.push({ cells: [`Total del ${total}`, "", ...amounts(s.total, s.priorTotal)], bold: true, rule: true });
    };
    espRows.push({ cells: ["ACTIVO"], bold: true });
    section("Activo corriente", p.assets.current, "activo corriente");
    section("Activo no corriente", p.assets.nonCurrent, "activo no corriente");
    espRows.push({ cells: ["TOTAL DEL ACTIVO", "", ...amounts(p.assets.total, p.assets.priorTotal)], bold: true, rule: true }, { cells: [""] });
    espRows.push({ cells: ["PASIVO"], bold: true });
    section("Pasivo corriente", p.liabilities.current, "pasivo corriente");
    section("Pasivo no corriente", p.liabilities.nonCurrent, "pasivo no corriente");
    espRows.push({ cells: ["TOTAL DEL PASIVO", "", ...amounts(p.liabilities.total, p.liabilities.priorTotal)], bold: true, rule: true }, { cells: [""] });
    espRows.push({ cells: ["PATRIMONIO NETO (según estado respectivo)", "", ...amounts(p.equity.current, p.equity.prior)], bold: true });
    espRows.push({ cells: ["TOTAL DEL PASIVO Y PATRIMONIO NETO", "", ...amounts(p.liabilitiesAndEquity.current, p.liabilitiesAndEquity.prior)], bold: true, rule: true });
    sheets.push({ key: "esp", indexLabel: "Estado de situación patrimonial", title: "ESTADO DE SITUACIÓN PATRIMONIAL", subtitle: atClose, landscape: false, footer: "EECC", legend, blocks: [{ kind: "table", columns: dateCols(260), rows: espRows }] });

    // 6. Estado de resultados (CENCyA 28: de recursos y gastos).
    const esfl = esflModel;
    const eq = x.equity;
    const erRows: TableRow[] = p.er.map((r) => ({ cells: [r.label, r.ref, ...amounts(r.current, r.prior)], bold: r.subtotal, indent: r.subtotal ? 0 : 10, rule: r.subtotal }));
    if (eq.combined) {
        // Estado combinado (RT 54, párr. 733): superávits acumulados al inicio, renglones de recursos y gastos, otros movimientos y saldo al cierre.
        const row = (key: string) => eq.rows.find((r) => r.key === key);
        const opening = row("OPENING_MODIFIED") ?? row("OPENING");
        const others = eq.rows.filter((r) => !["OPENING", "OPENING_MODIFIED", "RESULT", "CLOSING"].includes(r.key) && !r.subtotal);
        const closing = row("CLOSING");
        const eqRow = (label: string, r: (typeof eq.rows)[number] | undefined, strong: boolean): TableRow => ({ cells: [label, "", ...amounts(r?.total ?? null, r?.prior ?? null)], bold: strong, rule: strong });
        sheets.push({
            key: "er", indexLabel: "Estado de evolución del patrimonio neto y de recursos y gastos", title: "ESTADO DE EVOLUCIÓN DEL PATRIMONIO NETO Y DE RECURSOS Y GASTOS", subtitle: period, landscape: false, footer: "EECC", legend,
            blocks: [{ kind: "table", columns: dateCols(260), rows: [
                eqRow("Superávits (déficits) acumulados al inicio del ejercicio", opening, true),
                ...erRows,
                ...others.map((r) => ({ ...eqRow(r.label, r, false), indent: 10 })),
                eqRow("Superávits (déficits) acumulados al cierre del ejercicio", closing, true),
            ] }],
        });
    } else {
        sheets.push({
            key: "er", indexLabel: esfl ? "Estado de recursos y gastos" : "Estado de resultados", title: esfl ? "ESTADO DE RECURSOS Y GASTOS" : "ESTADO DE RESULTADOS", subtitle: period, landscape: false, footer: "EECC", legend,
            blocks: [{ kind: "table", columns: dateCols(260), rows: erRows }],
        });
    }

    // 7. Evolución del patrimonio neto (apaisada); en el estado combinado ya está en la hoja anterior.
    const eqCols: TableColumn[] = [
        { header: "Rubros", width: 170 },
        ...eq.columns.map((c) => ({ header: c.label, width: 70, align: "right" as const })),
        { header: esfl ? "Total aportes de los asociados" : "Total aportes de los propietarios", width: 70, align: "right" }, { header: esfl ? "Total superávits acumulados" : "Total resultados acumulados", width: 70, align: "right" },
        { header: `Total al ${fmtDate(end)}`, width: 70, align: "right" },
        ...(priorEnd ? [{ header: `Total al ${fmtDate(priorEnd)}`, width: 70, align: "right" as const }] : []),
    ];
    if (!eq.combined) sheets.push({
        key: "eepn", indexLabel: "Estado de evolución del patrimonio neto", title: "ESTADO DE EVOLUCIÓN DEL PATRIMONIO NETO", subtitle: period, landscape: true, footer: "EECC", legend,
        blocks: [
            { kind: "table", columns: eqCols, rows: eq.rows.map((r) => ({
                cells: [r.label, ...eq.columns.map((c) => pdfAmount(r.cells[c.key])), pdfAmount(r.contributions), pdfAmount(r.accumulated), pdfAmount(r.total), ...(prior ? [pdfAmount(r.prior)] : [])],
                bold: r.subtotal, indent: r.subtotal ? 0 : 8, rule: r.subtotal,
            })) },
            ...(prior && !eq.priorBreakdown ? [{ kind: "paragraph" as const, text: "Comparativo: resultado y saldos al cierre según los estados contables del ejercicio anterior, sin desglose." }] : []),
        ],
    });

    // 8. Flujo de efectivo.
    const cf = x.cashFlow;
    const efe: TableRow[] = [{ cells: ["VARIACIÓN DEL EFECTIVO"], bold: true }];
    for (const r of [cf.opening, cf.change, cf.closing]) efe.push({ cells: [r.label, ...amounts(r.current, r.prior)], indent: 10 });
    efe.push({ cells: [""] }, { cells: ["CAUSAS DE LA VARIACIÓN DEL EFECTIVO"], bold: true });
    for (const sec of cf.sections) {
        if (sec.rows.length) efe.push({ cells: [sec.label], bold: true });
        for (const r of sec.rows) efe.push({ cells: [r.label, ...amounts(r.current, r.prior)], indent: 10 });
        efe.push({ cells: [sec.total.label, ...amounts(sec.total.current, sec.total.prior)], bold: true, rule: true });
    }
    efe.push({ cells: [cf.change.label, ...amounts(cf.change.current, cf.change.prior)], bold: true, rule: true });
    sheets.push({
        key: "efe", indexLabel: `Estado de flujo de efectivo${cf.synthetic ? " (presentación sintética)" : ""}`, title: "ESTADO DE FLUJO DE EFECTIVO",
        subtitle: `${period} — método directo${cf.synthetic ? " (presentación sintética)" : ""}`, landscape: false, footer: "EECC", legend,
        blocks: [
            { kind: "table", columns: dateCols(300, false), rows: efe },
            ...(prior && !cf.priorBreakdown ? [{ kind: "paragraph" as const, text: "Comparativo: efectivo al cierre según los estados contables del ejercicio anterior, sin desglose." }] : []),
        ],
    });

    // 9–14. Anexos.
    const ax = x.annexes;
    for (const a of ax.fixedAssets) {
        const cols: TableColumn[] = [
            { header: "Rubro", width: 120 }, ...["Valor al inicio", "Altas", "Bajas", "Valor al cierre", "Amort. acum. al inicio", "Bajas", "Del ejercicio", "Amort. acum. al cierre", `Neto al ${fmtDate(end)}`, "Neto al inicio"].map((h) => ({ header: h, width: 62, align: "right" as const })),
        ];
        const row = (label: string, f: AnnexPaper["fixedAssets"][number]["total"], strong = false): TableRow => ({
            cells: [label, ...[f.costStart, f.additions, f.disposals, f.costEnd, f.accumStart, f.accumDisposals, f.depreciation, f.accumEnd, f.netEnd, f.netStart].map(pdfAmount)], bold: strong, rule: strong,
        });
        sheets.push({
            key: `annex-${a.annex}`, indexLabel: a.title, title: a.title.toUpperCase(), subtitle: period, landscape: true, footer: "EECC", legend: null,
            blocks: [{ kind: "table", columns: cols, rows: [...a.rows.map((r) => row(r.category, r.figures)), row("Totales", a.total, true)] }],
        });
    }
    const a3Title = esfl ? "Anexo VII — Gastos por productos consumidos o vendidos o servicios prestados" : "Anexo III — Costo de los bienes vendidos y servicios prestados";
    sheets.push({
        key: "annex-III", indexLabel: a3Title, title: a3Title.toUpperCase(), subtitle: period, landscape: false, footer: "EECC", legend: null,
        blocks: [{ kind: "table", columns: dateCols(300, false), rows: ax.annex3.rows.map((r) => ({ cells: [r.label, ...amounts(r.current, r.prior)], bold: r.subtotal, indent: r.subtotal ? 0 : 10, rule: r.subtotal })) }],
    });
    const a4 = ax.annex4;
    sheets.push({
        key: "annex-IV", indexLabel: esfl ? a4.title : "Anexo IV — Información requerida por el art. 64 inc. b) de la Ley 19.550", title: esfl ? a4.title.toUpperCase() : "ANEXO IV — INFORMACIÓN REQUERIDA POR EL ART. 64 INC. B) DE LA LEY 19.550", subtitle: period, landscape: true, footer: "EECC", legend: null,
        blocks: [{ kind: "table", columns: [
            { header: "Concepto", width: 170 }, ...a4.columns.map((c) => ({ header: c.label, width: 75, align: "right" as const })),
            { header: `Total al ${fmtDate(end)}`, width: 75, align: "right" }, ...(priorEnd ? [{ header: `Total al ${fmtDate(priorEnd)}`, width: 75, align: "right" as const }] : []),
        ], rows: [
            ...a4.rows.map((r) => ({ cells: [r.label, ...a4.columns.map((c) => pdfAmount(r.cells[c.key])), pdfAmount(r.total), ...(prior ? [pdfAmount(r.prior)] : [])], indent: 8 })),
            { cells: ["Totales", ...a4.columns.map((c) => pdfAmount(a4.totals[c.key])), pdfAmount(a4.total), ...(prior ? [pdfAmount(a4.priorTotal)] : [])], bold: true, rule: true },
        ] }],
    });
    const a9 = ax.annex9;
    if (a9) {
        sheets.push({
            key: "annex-IX", indexLabel: a9.title, title: a9.title.toUpperCase(), subtitle: period, landscape: true, footer: "EECC", legend: null,
            blocks: [{ kind: "table", columns: [
                { header: "Concepto", width: 170 }, ...a9.columns.map((c) => ({ header: c.label, width: 80, align: "right" as const })),
                { header: `Total al ${fmtDate(end)}`, width: 80, align: "right" },
            ], rows: [
                ...a9.rows.map((r) => ({ cells: [r.label, ...a9.columns.map((c) => pdfAmount(r.cells[c.key])), pdfAmount(r.total)], indent: 8 })),
                { cells: ["Totales", ...a9.columns.map((c) => pdfAmount(a9.totals[c.key])), pdfAmount(a9.total)], bold: true, rule: true },
                ...(prior && a9.priorTotals ? [{ cells: [`Totales al ${fmtDate(priorEnd!)}`, ...a9.columns.map((c) => pdfAmount(a9.priorTotals![c.key])), pdfAmount(a9.priorTotal)] }] : []),
            ] }],
        });
    }
    const rp = x.relatedParties;
    if (rp.persons.length) {
        const bal: TableRow[] = [];
        for (const person of rp.persons) {
            bal.push({ cells: [`${person.fullName} (CUIT ${person.cuit})`], bold: true });
            for (const a of person.accounts) bal.push({ cells: [`${a.side === "RECEIVABLE" ? "Crédito" : "Deuda"}: ${a.name}`, a.groupLabel, ...amounts(a.current, a.prior)], indent: 10 });
        }
        bal.push({ cells: ["Total créditos con partes relacionadas", "", ...amounts(rp.totals.receivables, rp.totals.priorReceivables)], bold: true, rule: true });
        bal.push({ cells: ["Total deudas con partes relacionadas", "", ...amounts(rp.totals.payables, rp.totals.priorPayables)], bold: true });
        const moves: TableRow[] = [];
        for (const person of rp.persons.filter((q) => q.transactions.length)) {
            moves.push({ cells: [`${person.fullName} (CUIT ${person.cuit})`], bold: true });
            for (const t of person.transactions) moves.push({ cells: [t.label, pdfAmount(t.amount)], indent: 10 });
        }
        sheets.push({
            key: "annex-V", indexLabel: esfl ? "Partes relacionadas" : "Anexo V — Partes relacionadas", title: esfl ? "PARTES RELACIONADAS" : "ANEXO V — PARTES RELACIONADAS", subtitle: atClose, landscape: false, footer: "EECC", legend: null,
            blocks: [
                { kind: "heading", text: "Saldos al cierre" },
                { kind: "table", columns: [{ header: "", width: 200 }, { header: "Rubro", width: 110 }, { header: `${fmtDate(end)} $`, width: 90, align: "right" }, ...(priorEnd ? [{ header: `${fmtDate(priorEnd)} $`, width: 90, align: "right" as const }] : [])], rows: bal },
                ...(moves.length ? [
                    { kind: "spacer" as const }, { kind: "heading" as const, text: "Transacciones del ejercicio" },
                    { kind: "table" as const, columns: [{ header: "", width: 310 }, { header: `${fmtDate(end)} $`, width: 90, align: "right" as const }], rows: moves },
                ] : []),
            ],
        });
    }
    if (ax.annex6.items.length) {
        const a6 = ax.annex6;
        sheets.push({
            key: "annex-VI", indexLabel: esfl ? "Inversiones" : "Anexo VI — Inversiones", title: esfl ? "INVERSIONES" : "ANEXO VI — INVERSIONES", subtitle: atClose, landscape: false, footer: "EECC", legend: null,
            blocks: [
                { kind: "table", columns: [
                    { header: "Características", width: 170 }, { header: "Moneda", width: 45 }, { header: "Cantidad", width: 60, align: "right" },
                    { header: "Cotización", width: 60, align: "right" }, { header: "Tipo de cambio", width: 60, align: "right" }, { header: "Valor contable $", width: 80, align: "right" },
                ], rows: [
                    ...a6.items.map((i) => ({ cells: [`${i.kindLabel} — ${i.description}`, i.currency, plainNumber(i.quantity, 2), plainNumber(i.unitPrice, 2), i.exchangeRate ? plainNumber(i.exchangeRate, 4) : "", pdfAmount(i.value)] })),
                    { cells: ["Total", "", "", "", "", pdfAmount(a6.total)], bold: true, rule: true },
                    ...(priorEnd ? [{ cells: [`Valor contable al ${fmtDate(priorEnd)}`, "", "", "", "", pdfAmount(a6.priorTotal)] }] : []),
                ] },
            ],
        });
    }

    // 15. Notas.
    const notes: Block[] = [];
    const textNote = (k: NotesView["notes"][number]) => {
        notes.push({ kind: "heading", text: `NOTA ${k.number} — ${k.title.toUpperCase()}` });
        for (const para of (k.body ?? "").split("\n")) if (para.trim()) notes.push({ kind: "paragraph", text: para });
        notes.push({ kind: "spacer" });
    };
    for (const k of textNotes.filter((k) => k.number < 4)) textNote(k);
    notes.push({ kind: "heading", text: "NOTA 4 — COMPOSICIÓN DE LOS PRINCIPALES RUBROS" });
    const compRows: TableRow[] = [];
    for (const note of p.compositionNotes) {
        compRows.push({ cells: [`${note.number}. ${note.title}`], bold: true });
        for (const l of note.lines) compRows.push({ cells: [l.label, ...amounts(l.current, l.prior)], indent: 10 });
        compRows.push({ cells: ["Total", ...amounts(note.total, note.priorTotal)], bold: true, rule: true }, { cells: [""] });
    }
    notes.push({ kind: "table", columns: dateCols(300, false), rows: compRows }, { kind: "spacer" });
    notes.push({ kind: "heading", text: `NOTA ${p.rfytNote.number} — RESULTADOS FINANCIEROS Y POR TENENCIA, INCLUIDO EL RECPAM` });
    notes.push({ kind: "table", columns: dateCols(300, false), rows: [
        ...p.rfytNote.lines.map((l) => ({ cells: [l.label, ...amounts(l.current, p.rfytNote.priorBreakdown ? l.prior : null)], indent: 10 })),
        { cells: ["Total", ...amounts(p.rfytNote.total, p.rfytNote.priorTotal)], bold: true, rule: true },
    ] });
    if (prior && !p.rfytNote.priorBreakdown) notes.push({ kind: "paragraph", text: "Comparativo: total según los estados contables del ejercicio anterior, sin desglose." });
    notes.push({ kind: "spacer" });
    for (const k of textNotes.filter((k) => k.number > 5)) textNote(k);
    sheets.push({ key: "notes", indexLabel: `Notas 1 a ${lastNote} — Notas a los estados contables`, title: "NOTAS A LOS ESTADOS CONTABLES", subtitle: period, landscape: false, footer: "EECC", legend: null, blocks: notes });

    // 16. Informe del auditor (E5c).
    sheets.push({
        key: "report", indexLabel: "Informe del auditor independiente", title: "INFORME DE AUDITORÍA EMITIDO POR EL AUDITOR INDEPENDIENTE", subtitle: null, landscape: false, footer: "AUDITOR_END", legend: null,
        blocks: x.auditReport ? x.auditReport.blocks : [{ kind: "paragraph", text: missingText("informe del auditor: el tipo de opinión, los párrafos y la fecha los decide el auditor") }],
    });
    return sheets;
}

// ——— Dibujo ———

function safe(font: PDFFont, text: string): string {
    let out = "";
    for (const ch of text.normalize("NFC")) {
        try { font.encodeText(ch); out += ch; } catch { out += ch === "≠" ? "<>" : "?"; }
    }
    return out;
}
function fit(font: PDFFont, text: string, size: number, width: number): string {
    if (font.widthOfTextAtSize(text, size) <= width) return text;
    let t = text;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > width) t = t.slice(0, -1);
    return `${t}…`;
}
/** Parte el texto en renglones que entran en el ancho (una palabra más larga se recorta). */
function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
    const words = safe(font, text).split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
        const next = cur ? `${cur} ${w}` : w;
        if (!cur || font.widthOfTextAtSize(next, size) <= width) cur = next;
        else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines.map((l) => fit(font, l, size, width)) : [""];
}

const PORTRAIT: [number, number] = [595.28, 841.89];
const LANDSCAPE: [number, number] = [841.89, 595.28];
const MARGIN = 50, TOP = 40, FOOTER_H = 92, BODY = 8, LINE = 11;

/** folioFrom: numera todas las hojas como «Folio N» desde ese número (libro rubricado, E7b); title: título del documento. */
export async function renderStatementsPdf(sheets: Sheet[], meta: StatementsPdfMeta, opts: { draft: boolean; folioFrom?: number; title?: string }): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.setTitle(opts.title ?? `Estados contables al ${fmtDate(meta.fiscalYear.endDate)} — ${meta.entity.name}`);
    doc.setCreator("Dero Company Gestión");
    doc.setProducer("Dero Company Gestión");
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const black = rgb(0, 0, 0), grey = rgb(0.45, 0.45, 0.45);

    const pageSheet: Sheet[] = [];
    const start = new Map<string, number>();
    let page!: PDFPage;
    let W = 0, H = 0, y = 0;
    const bottom = (s: Sheet) => MARGIN + (s.footer === "NONE" ? 0 : FOOTER_H) + (s.legend ? 14 : 0);

    const header = (s: Sheet, cont: boolean) => {
        y = H - TOP;
        if (s.key !== "cover") {
            page.drawText(fit(font, safe(font, `Denominación de la entidad: ${meta.entity.name}`), 8, W - 2 * MARGIN), { x: MARGIN, y, size: 8, font, color: grey });
            y -= 22;
        } else y -= 60;
        const tSize = s.key === "cover" ? 18 : 11;
        for (const line of wrap(bold, cont ? `${s.title} (continuación)` : s.title, tSize, W - 2 * MARGIN)) {
            page.drawText(line, { x: (W - bold.widthOfTextAtSize(line, tSize)) / 2, y, size: tSize, font: bold, color: black });
            y -= tSize + 4;
        }
        if (s.subtitle) {
            for (const line of wrap(font, s.subtitle, 8.5, W - 2 * MARGIN)) {
                page.drawText(line, { x: (W - font.widthOfTextAtSize(line, 8.5)) / 2, y, size: 8.5, font, color: black });
                y -= 11;
            }
        }
        if (AMOUNT_SHEETS.has(s.key)) {
            const unit = "Cifras en pesos, en moneda homogénea (Nota 1)";
            page.drawText(unit, { x: (W - font.widthOfTextAtSize(unit, 7.5)) / 2, y, size: 7.5, font, color: grey });
            y -= 10;
        }
        y -= 10;
    };
    const newPage = (s: Sheet, cont = false) => {
        [W, H] = s.landscape ? LANDSCAPE : PORTRAIT;
        page = doc.addPage([W, H]);
        pageSheet.push(s);
        header(s, cont);
    };
    const ensure = (s: Sheet, h: number, onBreak?: () => void) => {
        if (y - h < bottom(s)) { newPage(s, true); onBreak?.(); }
    };

    for (const s of sheets) {
        if (s.key === "index") continue; // se inserta al final, cuando ya se conocen las hojas
        start.set(s.key, pageSheet.length);
        newPage(s);
        for (const b of s.blocks) {
            if (b.kind === "spacer") { y -= LINE; continue; }
            if (b.kind === "heading") {
                ensure(s, LINE * 3);
                for (const line of wrap(bold, b.text, 9, W - 2 * MARGIN)) { page.drawText(line, { x: MARGIN, y, size: 9, font: bold }); y -= LINE + 1; }
                y -= 3;
                continue;
            }
            if (b.kind === "paragraph") {
                const f = b.bold ? bold : font;
                const size = s.key === "cover" ? 10.5 : BODY + 0.5;
                for (const line of wrap(f, b.text, size, W - 2 * MARGIN)) {
                    ensure(s, LINE);
                    const x0 = s.key === "cover" ? (W - f.widthOfTextAtSize(line, size)) / 2 : MARGIN;
                    page.drawText(line, { x: x0, y, size, font: f });
                    y -= size + 3.5;
                }
                y -= 4;
                continue;
            }
            if (b.kind === "fields") {
                for (const [label, value] of b.rows) {
                    if (s.key === "cover") {
                        ensure(s, 40);
                        const l = safe(bold, label.toUpperCase());
                        page.drawText(l, { x: (W - bold.widthOfTextAtSize(l, 8)) / 2, y, size: 8, font: bold, color: grey });
                        y -= 14;
                        for (const line of wrap(font, value, 11, W - 2 * MARGIN)) { page.drawText(line, { x: (W - font.widthOfTextAtSize(line, 11)) / 2, y, size: 11, font }); y -= 14; }
                        y -= 8;
                        continue;
                    }
                    const labelW = 170;
                    const values = wrap(font, value, BODY + 0.5, W - 2 * MARGIN - labelW);
                    const labels = wrap(bold, label, BODY + 0.5, labelW - 8);
                    const h = Math.max(values.length, labels.length) * LINE + 4;
                    ensure(s, h);
                    labels.forEach((t, i) => page.drawText(t, { x: MARGIN, y: y - i * LINE, size: BODY + 0.5, font: bold }));
                    values.forEach((t, i) => page.drawText(t, { x: MARGIN + labelW, y: y - i * LINE, size: BODY + 0.5, font }));
                    y -= h;
                }
                continue;
            }
            // Tabla: columnas escaladas al ancho útil; la primera se parte en renglones.
            const total = b.columns.reduce((t, c) => t + c.width, 0);
            const scale = (W - 2 * MARGIN) / total;
            const cols = b.columns.map((c) => ({ ...c, width: c.width * scale }));
            const xs: number[] = [];
            cols.forEach((c, i) => xs.push(i === 0 ? MARGIN : xs[i - 1] + cols[i - 1].width));
            const size = cols.length > 6 ? 6.5 : BODY;
            const drawHeader = () => {
                if (cols.every((c) => !c.header)) return;
                const hdr = cols.map((c) => wrap(bold, c.header, size, c.width - 4));
                const rows = Math.max(...hdr.map((h) => h.length));
                hdr.forEach((lines, i) => lines.forEach((t, j) => {
                    const tx = cols[i].align === "right" ? xs[i] + cols[i].width - 2 - bold.widthOfTextAtSize(t, size) : xs[i] + 2;
                    page.drawText(t, { x: tx, y: y - j * (size + 2), size, font: bold });
                }));
                y -= rows * (size + 2) + 2;
                page.drawLine({ start: { x: MARGIN, y: y + size }, end: { x: W - MARGIN, y: y + size }, thickness: 0.5 });
                y -= 3;
            };
            ensure(s, LINE * 4);
            drawHeader();
            for (const r of b.rows) {
                const f = r.bold ? bold : font;
                const indent = r.indent ?? 0;
                const first = wrap(f, r.cells[0] ?? "", size, cols[0].width - 4 - indent);
                const h = first.length * (size + 3) + 2;
                ensure(s, h, drawHeader);
                if (r.rule) page.drawLine({ start: { x: xs[1] ?? MARGIN, y: y + size + 1 }, end: { x: W - MARGIN, y: y + size + 1 }, thickness: 0.3, color: grey });
                first.forEach((t, j) => page.drawText(t, { x: MARGIN + 2 + indent, y: y - j * (size + 3), size, font: f }));
                r.cells.slice(1).forEach((c, k) => {
                    const i = k + 1;
                    if (!cols[i] || !c) return;
                    const t = fit(f, safe(f, c), size, cols[i].width - 4);
                    const tx = cols[i].align === "right" ? xs[i] + cols[i].width - 2 - f.widthOfTextAtSize(t, size) : xs[i] + 2;
                    page.drawText(t, { x: tx, y: y - (first.length - 1) * (size + 3), size, font: f });
                });
                y -= h;
            }
            y -= 6;
        }
    }

    // Índice: una hoja después de la carátula. Las hojas se numeran desde la carátula (1).
    const indexSheet = sheets.find((s) => s.key === "index");
    if (indexSheet) {
        [W, H] = PORTRAIT;
        page = doc.insertPage(1, [W, H]);
        pageSheet.splice(1, 0, indexSheet);
        header(indexSheet, false);
        const sizeI = BODY + 1;
        for (const s of sheets.filter((q) => q.indexLabel)) {
            const num = String((start.get(s.key) ?? 0) + 2); // +1 por el índice y +1 porque se cuenta desde 1
            page.drawText(fit(font, safe(font, s.indexLabel!), sizeI, W - 2 * MARGIN - 40), { x: MARGIN, y, size: sizeI, font });
            page.drawText(num, { x: W - MARGIN - font.widthOfTextAtSize(num, sizeI), y, size: sizeI, font });
            y -= LINE + 3;
        }
    }

    // Pies, leyendas, numeración y marca de agua.
    const reportDate = meta.reportDate ? fmtDate(meta.reportDate) : null;
    const signLeft = (p: PDFPage, y0: number) => {
        const o = meta.officer;
        const lines: [string, PDFFont][] = o ? [[o.fullName, bold], [o.position, font], [`CUIT ${o.cuit}`, font]] : [[missingText("administrador que firma los EECC"), font]];
        const w = (p.getWidth() - 2 * MARGIN) / 2 - 20;
        let yy = y0;
        for (const [t, f] of lines) for (const l of wrap(f, t, 7.5, w)) { p.drawText(l, { x: MARGIN, y: yy, size: 7.5, font: f }); yy -= 9.5; }
    };
    const signRight = (p: PDFPage, y0: number) => {
        const a = meta.auditor;
        const Wp = p.getWidth();
        const w = (Wp - 2 * MARGIN) / 2 - 10;
        const lines: [string, PDFFont][] = [
            [`Firmado a los efectos de su identificación con mi informe de fecha ${reportDate ?? missingText("fecha del informe")}`, font],
            ...(a ? [[a.fullName, bold], [a.title, font], [`${a.registration} – CUIT ${a.cuit}`, font]] as [string, PDFFont][] : [[missingText("auditor asignado al ejercicio"), font] as [string, PDFFont]]),
        ];
        let yy = y0;
        for (const [t, f] of lines) for (const l of wrap(f, t, 7.5, w)) { p.drawText(l, { x: Wp / 2 + 10, y: yy, size: 7.5, font: f }); yy -= 9.5; }
    };
    doc.getPages().forEach((p, i) => {
        const s = pageSheet[i];
        const Wp = p.getWidth(), Hp = p.getHeight();
        const lastOfSheet = pageSheet[i + 1] !== s;
        if (s.legend) p.drawText(fit(font, safe(font, s.legend), 7, Wp - 2 * MARGIN), { x: MARGIN, y: MARGIN + FOOTER_H - 6, size: 7, font, color: grey });
        const y0 = MARGIN + 34;
        if (s.footer === "EECC") { signLeft(p, y0); signRight(p, y0); }
        else if (s.footer === "ADMIN_END" && lastOfSheet) signLeft(p, y0);
        else if (s.footer === "AUDITOR_END" && lastOfSheet) signRight(p, y0);
        if (opts.folioFrom !== undefined || s.key !== "cover") {
            const n = opts.folioFrom !== undefined ? `Folio ${i + opts.folioFrom}` : `Hoja ${i + 1}`;
            p.drawText(n, { x: Wp - MARGIN - font.widthOfTextAtSize(n, 7), y: MARGIN - 22, size: 7, font, color: grey });
        }
        if (opts.draft) {
            const size = Math.min(Wp, Hp) / 16;
            const t = safe(bold, DRAFT_WATERMARK);
            const tw = bold.widthOfTextAtSize(t, size);
            const ang = Math.atan2(Hp, Wp);
            p.drawText(t, {
                x: Wp / 2 - (tw / 2) * Math.cos(ang), y: Hp / 2 - (tw / 2) * Math.sin(ang),
                size, font: bold, color: rgb(0.75, 0.1, 0.1), opacity: 0.18, rotate: degrees((ang * 180) / Math.PI),
            });
        }
    });
    return doc.save();
}

/** PDF completo en BORRADOR (E5a). */
export async function statementsPdf(x: StatementsPdfInput, meta: StatementsPdfMeta): Promise<Uint8Array> {
    return renderStatementsPdf(buildStatementsSheets(x, meta), meta, { draft: true });
}

/** PDF definitivo de la emisión (E5d): sin marca de agua ni restricciones, para imprimir y firmar o firmar digitalmente después. */
export async function statementsPdfFinal(x: StatementsPdfInput, meta: StatementsPdfMeta): Promise<Uint8Array> {
    return renderStatementsPdf(buildStatementsSheets(x, meta), meta, { draft: false });
}
