import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Block, TableRow } from "./statements-pdf";

/**
 * EECC E5b: borrador de la Memoria del órgano de administración (especificación
 * v1.2, sección 9; estructura del Modelo A del estudio, generalizada).
 *
 * El sistema arma lo automático (documentos que se someten, ingresos, tablas
 * resumidas, indicadores, hechos relevantes registrados, continuidad, propuesta
 * sobre el resultado) y la administración completa lo suyo (contexto, comentarios,
 * medidas y plan, posición frente a los arts. 94/206, destino del resultado,
 * honorarios). Lo obligatorio que falta queda como [INFORMACIÓN FALTANTE: …] y
 * bloquea la aprobación (P1). Pura: no lee la base.
 */

type Dec = Prisma.Decimal;
const D = (v: string | number) => new Prisma.Decimal(v);
const ZERO = D(0);

export const MEMORIA_MODEL = { code: "MOD-A-MEM", name: "Memoria del órgano de administración", version: "1.0" } as const;
const missing = (what: string) => `[INFORMACIÓN FALTANTE: ${what}]`;

export const MEMORIA_TEXT_FIELDS = ["activityContext", "situationComments", "debtRegularization", "outlook", "lgsPosition", "resultProposal", "feesProposal", "closingText"] as const;
export type MemoriaTextField = (typeof MEMORIA_TEXT_FIELDS)[number];
export const MEMORIA_TEXT_MAX: Record<MemoriaTextField, number> = {
    activityContext: 4000, situationComments: 4000, debtRegularization: 2000, outlook: 4000,
    lgsPosition: 2000, resultProposal: 2000, feesProposal: 1000, closingText: 1000,
};
export const MEMORIA_TEXT_LABEL: Record<MemoriaTextField, string> = {
    activityContext: "Contexto de la actividad (mercado, estacionalidad, personal, cambios)",
    situationComments: "Comentarios adicionales sobre la situación patrimonial y los resultados",
    debtRegularization: "Estado de regularización de deudas vencidas",
    outlook: "Medidas y plan para el próximo ejercicio (perspectivas)",
    lgsPosition: "Posición de la administración frente a los arts. 94 inc. 5 y 206 de la Ley 19.550",
    resultProposal: "Destino del resultado propuesto por la administración",
    feesProposal: "Honorarios y retribución de la administración",
    closingText: "Cierre (agradecimientos u otras consideraciones)",
};
export type MemoriaTexts = Record<MemoriaTextField, string | null> & { lgsNoteInEecc: boolean | null; place: string | null };
export const emptyMemoriaTexts = (): MemoriaTexts => ({
    ...(Object.fromEntries(MEMORIA_TEXT_FIELDS.map((k) => [k, null])) as Record<MemoriaTextField, null>), lgsNoteInEecc: null, place: null,
});

export interface MemoriaFact { date: string; text: string; amount: string | null; nominal: boolean }

export interface MemoriaInput {
    entity: { name: string; legalForm: string | null; mainActivity: string | null; nonProfit?: boolean };
    fiscalYear: { number: number | null; startDate: string; endDate: string };
    /** Ejercicio comparativo: el inicio sólo si se conoce (para el promedio mensual). */
    comparative: { startDate: string | null; endDate: string } | null;
    /** Importes como texto decimal (estados serializados). */
    figures: MemoriaFigures & { prior: MemoriaFigures | null };
    /** Renglones del estado de resultados (clave, rótulo, actual, anterior, subtotal). */
    er: { key: string; label: string; current: string; prior: string | null; subtotal: boolean }[];
    /** Gastos por naturaleza (Anexo IV): rótulo y total del ejercicio. */
    expenses: { label: string; total: string }[];
    /** Patrimonio neto al cierre por columna del EEPN y resultados no asignados al inicio. */
    equityClose: { capital: string; capitalAdj: string; legalReserve: string; otherReserves: string; retained: string };
    retainedOpening: string;
    documents: { lastNote: number; annexRange: string; synthetic: boolean };
    goingConcernNote: number | null;
    contributionsNote: number | null;
    facts: MemoriaFact[];
    subsequent: MemoriaFact[];
    pendingCapitalization: { date: string; amount: string; terms: string }[];
    texts: MemoriaTexts;
    approval: { approvedOn: string | null; approvedHash: string | null };
}
export interface MemoriaFigures {
    currentAssets: string; nonCurrentAssets: string; assets: string;
    currentLiabilities: string; nonCurrentLiabilities: string; liabilities: string; equity: string;
}

export interface MemoriaView {
    model: typeof MEMORIA_MODEL;
    title: string;
    subtitle: string;
    blocks: Block[];
    /** Datos obligatorios que faltan: bloquean la aprobación. */
    missing: string[];
    alert: { active: boolean; message: string | null; decisionMissing: boolean };
    hash: string;
    status: "DRAFT" | "APPROVED" | "OUTDATED";
    approvedOn: string | null;
    texts: MemoriaTexts;
    /** Entidad sin fines de lucro: el texto es una adaptación del modelo y el usuario debe revisarlo. */
    reviewNotice: string | null;
}

// ——— Formato ———
const fmtDate = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const longDate = (s: string) => `${Number(s.slice(8, 10))} de ${MONTHS[Number(s.slice(5, 7)) - 1]} de ${s.slice(0, 4)}`;
const group = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
export function ars(d: Dec): string {
    const [int, frac] = d.abs().toFixed(2).split(".");
    return `${d.isNegative() ? "-" : ""}$${group(int)},${frac}`;
}
const amount = (v: string | null) => {
    if (v === null) return "";
    const d = D(v);
    if (d.isZero()) return "-";
    const [int, frac] = d.abs().toFixed(2).split(".");
    return d.isNegative() ? `(${group(int)},${frac})` : `${group(int)},${frac}`;
};
/** Cociente con formato es-AR (2 decimales, o 1 decimal y «%»); «—» si el divisor es cero. */
export function ratio(a: Dec, b: Dec, pct = false): string {
    if (b.isZero()) return "—";
    const r = a.div(b).mul(pct ? 100 : 1);
    const [int, frac] = r.abs().toFixed(pct ? 1 : 2).split(".");
    return `${r.isNegative() ? "-" : ""}${group(int)},${frac}${pct ? "%" : ""}`;
}
/** Meses (redondeados) entre dos fechas ISO, ambas incluidas. */
export function monthsBetween(start: string, end: string): number {
    const [y1, m1, d1] = start.split("-").map(Number);
    const [y2, m2, d2] = end.split("-").map(Number);
    const days = (Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000 + 1;
    return Math.max(1, Math.round(days / (365.25 / 12)));
}

/** Socios o accionistas, y órgano y reunión que corresponden al tipo societario. */
function bodies(legalForm: string | null, nonProfit: boolean) {
    if (nonProfit) {
        // En una fundación el Consejo de Administración decide el destino: no lo propone a otro órgano.
        if (legalForm === "FOUNDATION") return { addressees: "miembros del Consejo de Administración", organ: "el Consejo de Administración", Organ: "El Consejo de Administración", meeting: "el Consejo de Administración", proposes: "dispone" };
        return {
            addressees: "Asociados", organ: legalForm === "CIVIL_ASSOCIATION" ? "la Comisión Directiva" : "el órgano de administración",
            Organ: legalForm === "CIVIL_ASSOCIATION" ? "La Comisión Directiva" : "El órgano de administración", meeting: "la Asamblea", proposes: "propone a la Asamblea",
        };
    }
    const sa = legalForm === "SA" || legalForm === "SAU";
    return {
        addressees: sa ? "Accionistas" : "Socios",
        organ: sa ? "el Directorio" : "la Administración",
        Organ: sa ? "El Directorio" : "La Administración",
        meeting: sa ? "la Asamblea de Accionistas" : "la reunión de socios",
        proposes: `propone a ${sa ? "la Asamblea de Accionistas" : "la reunión de socios"}`,
    };
}

/**
 * CENCyA 28 no trae un modelo de Memoria: para una entidad sin fines de lucro el
 * texto adapta el del modelo (recursos en vez de ingresos, superávit en vez de
 * ganancia, sin reserva legal ni Ley 19.550) y queda marcado para revisión.
 */
export const ESFL_MEMORIA_NOTICE = "Entidad sin fines de lucro: CENCyA 28 no trae un modelo de Memoria. Este texto adapta el modelo del estudio y debe revisarse antes de aprobarlo.";

const textOf = (t: string | null | undefined) => (t && t.trim() ? t.trim() : null);
const paragraphs = (t: string): Block[] => t.split(/\n+/).map((x) => x.trim()).filter(Boolean).map((text) => ({ kind: "paragraph" as const, text }));

export function computeMemoria(i: MemoriaInput): MemoriaView {
    const np = i.entity.nonProfit ?? false;
    const b = bodies(i.entity.legalForm, np);
    const ent = np ? "la Entidad" : "la Sociedad";
    const Ent = np ? "La Entidad" : "La Sociedad";
    const end = i.fiscalYear.endDate;
    const fy = i.fiscalYear.number;
    const prior = i.figures.prior;
    const blocks: Block[] = [];
    const req: string[] = [];
    const need = (what: string) => { req.push(what); return missing(what); };
    const t = i.texts;

    // Encabezado.
    blocks.push({ kind: "paragraph", bold: true, text: `Señores ${b.addressees} de ${i.entity.name}:` });
    const docs = `el estado de situación patrimonial, ${np ? "el estado de recursos y gastos" : "el estado de resultados"}, el estado de evolución del patrimonio neto, el estado de flujo de efectivo${i.documents.synthetic ? " (presentación sintética)" : ""}, las notas 1 a ${i.documents.lastNote}, los anexos ${i.documents.annexRange} y el informe del auditor independiente`;
    blocks.push({ kind: "paragraph", text: `En cumplimiento de las disposiciones legales y estatutarias, ${b.organ} somete a su consideración la presente Memoria, junto con ${docs}, correspondientes al ejercicio económico${fy ? ` N° ${fy}` : ""} iniciado el ${longDate(i.fiscalYear.startDate)} y finalizado el ${longDate(end)}.` });
    blocks.push({ kind: "paragraph", text: `Todas las cifras están expresadas en moneda homogénea del ${fmtDate(end)}, como los estados contables.` });

    // 1. Actividad.
    const er = new Map(i.er.map((r) => [r.key, r]));
    // Ingresos: ventas (CENCyA 27) o la suma de los recursos (CENCyA 28).
    const resRows = i.er.filter((r) => r.key.startsWith("RES_"));
    const sales = np
        ? (resRows.length ? { current: resRows.reduce((t, r) => t.add(D(r.current)), ZERO).toFixed(2), prior: resRows.some((r) => r.prior === null) ? null : resRows.reduce((t, r) => t.add(D(r.prior!)), ZERO).toFixed(2) } : undefined)
        : er.get("SALES");
    const salesCur = sales ? D(sales.current) : ZERO;
    const income = np ? "recursos" : "ingresos";
    blocks.push({ kind: "heading", text: `1. Actividad de ${ent}` });
    const act: string[] = [i.entity.mainActivity ? `${Ent} se dedica a ${i.entity.mainActivity.trim().replace(/\.$/, "")}.` : need("actividad principal (datos de la entidad)")];
    const months = monthsBetween(i.fiscalYear.startDate, end);
    if (months !== 12) act.push(`El ejercicio fue irregular, de ${months} meses.`);
    if (sales) {
        const avg = salesCur.div(months);
        let line = `Los ${income} del ejercicio fueron de ${ars(salesCur)}. El promedio mensual de ${income} fue de ${ars(avg.toDecimalPlaces(2))}`;
        if (i.comparative?.startDate && sales.prior !== null) {
            const pm = monthsBetween(i.comparative.startDate, i.comparative.endDate);
            const pavg = D(sales.prior).div(pm);
            if (!pavg.isZero()) {
                const change = avg.div(pavg).sub(1);
                line += `, un ${ratio(change.abs(), D(1), true)} ${change.isNegative() ? "menos" : "más"} en términos reales que el promedio mensual del ejercicio anterior (${ars(pavg.toDecimalPlaces(2))}${pm !== 12 ? `, sobre ${pm} meses` : ""})`;
            }
        }
        act.push(`${line}.`);
    }
    blocks.push({ kind: "paragraph", text: act.join(" ") });
    if (textOf(t.activityContext)) blocks.push(...paragraphs(t.activityContext!));

    // 2. Situación patrimonial y resultados.
    const f = i.figures;
    const result = er.get("RESULT");
    const res = result ? D(result.current) : ZERO;
    const equity = D(f.equity);
    blocks.push({ kind: "heading", text: np ? "2. Situación patrimonial, recursos y gastos" : "2. Situación patrimonial y resultados" });
    const outcome = np
        ? (res.isNegative() ? `un déficit de ${ars(res.abs())}` : res.isZero() ? "recursos iguales a los gastos" : `un superávit de ${ars(res)}`)
        : (res.isNegative() ? `una pérdida de ${ars(res.abs())}` : res.isZero() ? "un resultado nulo" : `una ganancia de ${ars(res)}`);
    blocks.push({ kind: "paragraph", text: `El ejercicio cerró con ${outcome}. El patrimonio neto al cierre es de ${ars(equity)}.` });
    const withPrior = prior !== null && i.comparative !== null;
    const cols = [{ header: "Concepto", width: 260 }, { header: `${fmtDate(end)} $`, width: 100, align: "right" as const }, ...(withPrior ? [{ header: `${fmtDate(i.comparative!.endDate)} $`, width: 100, align: "right" as const }] : [])];
    const pr = (k: keyof MemoriaFigures) => (withPrior ? [amount(prior![k])] : []);
    blocks.push({ kind: "heading", text: "2.1 Estructura patrimonial" });
    blocks.push({ kind: "table", columns: cols, rows: [
        { cells: ["Activo corriente", amount(f.currentAssets), ...pr("currentAssets")] },
        { cells: ["Activo no corriente", amount(f.nonCurrentAssets), ...pr("nonCurrentAssets")] },
        { cells: ["Total del activo", amount(f.assets), ...pr("assets")], bold: true, rule: true },
        { cells: ["Pasivo corriente", amount(f.currentLiabilities), ...pr("currentLiabilities")] },
        { cells: ["Pasivo no corriente", amount(f.nonCurrentLiabilities), ...pr("nonCurrentLiabilities")] },
        { cells: ["Total del pasivo", amount(f.liabilities), ...pr("liabilities")], bold: true, rule: true },
        { cells: ["Patrimonio neto", amount(f.equity), ...pr("equity")], bold: true, rule: true },
    ] });
    blocks.push({ kind: "heading", text: np ? "2.2 Recursos y gastos" : "2.2 Resultados" });
    blocks.push({ kind: "table", columns: cols, rows: i.er.map((r): TableRow => ({ cells: [r.label, amount(r.current), ...(withPrior ? [amount(r.prior)] : [])], bold: r.subtotal, rule: r.subtotal })) });
    // Gastos principales y su peso sobre los ingresos.
    const top = [...i.expenses].filter((e) => !D(e.total).isZero()).sort((a, c) => D(c.total).abs().cmp(D(a.total).abs())).slice(0, 3);
    const selling = er.get("SELLING"), admin = er.get("ADMIN");
    const opex = (selling ? D(selling.current) : ZERO).add(admin ? D(admin.current) : ZERO).abs();
    const expl: string[] = [];
    if (top.length && !salesCur.isZero()) expl.push(`Los principales gastos del ejercicio fueron: ${top.map((e) => `${e.label.toLowerCase()}, ${ars(D(e.total).abs())} (${ratio(D(e.total).abs(), salesCur, true)} de los ${income})`).join("; ")}.`);
    if (!opex.isZero() && !salesCur.isZero()) expl.push(np
        ? `Los gastos de administración y otros gastos operativos representaron el ${ratio(opex, salesCur, true)} de los recursos.`
        : `Los gastos de comercialización y administración representaron el ${ratio(opex, salesCur, true)} de los ingresos.`);
    if (expl.length) blocks.push({ kind: "paragraph", text: expl.join(" ") });
    // Indicadores (sección 9 de la especificación).
    const gross = er.get("GROSS");
    const n = (v: string | null | undefined) => (v === null || v === undefined ? null : D(v));
    const salesP = n(sales?.prior), resP = n(result?.prior), grossP = n(gross?.prior);
    const opexP = selling?.prior != null || admin?.prior != null ? D(selling?.prior ?? 0).add(D(admin?.prior ?? 0)).abs() : null;
    const row = (label: string, cur: [Dec, Dec], pri: [Dec | null, Dec | null], pct = false): TableRow => ({
        cells: [label, ratio(cur[0], cur[1], pct), ...(withPrior ? [pri[0] !== null && pri[1] !== null ? ratio(pri[0], pri[1], pct) : "—"] : [])],
    });
    const P = withPrior ? prior! : null;
    const pd = (k: keyof MemoriaFigures) => (P ? D(P[k]) : null);
    blocks.push({ kind: "heading", text: "2.3 Indicadores" });
    blocks.push({ kind: "table", columns: [{ header: "Indicador", width: 260 }, { header: fmtDate(end), width: 100, align: "right" }, ...(withPrior ? [{ header: fmtDate(i.comparative!.endDate), width: 100, align: "right" as const }] : [])], rows: [
        row("Liquidez corriente (activo corriente / pasivo corriente)", [D(f.currentAssets), D(f.currentLiabilities)], [pd("currentAssets"), pd("currentLiabilities")]),
        row("Solvencia (patrimonio neto / pasivo)", [equity, D(f.liabilities)], [pd("equity"), pd("liabilities")]),
        row("Endeudamiento (pasivo / patrimonio neto)", [D(f.liabilities), equity], [pd("liabilities"), pd("equity")]),
        row("Inmovilización (activo no corriente / activo)", [D(f.nonCurrentAssets), D(f.assets)], [pd("nonCurrentAssets"), pd("assets")], true),
        ...(np ? [
            row("Superávit (déficit) / recursos", [res, salesCur], [resP, salesP], true),
            row("Gastos de administración y otros gastos operativos / recursos", [opex, salesCur], [opexP, salesP], true),
        ] : [
            row("Rentabilidad sobre ventas (resultado / ingresos)", [res, salesCur], [resP, salesP], true),
            row("Margen bruto (ganancia bruta / ingresos)", [gross ? D(gross.current) : ZERO, salesCur], [grossP, salesP], true),
            row("Gastos de comercialización y administración / ingresos", [opex, salesCur], [opexP, salesP], true),
        ]),
    ] });
    if (textOf(t.situationComments)) blocks.push(...paragraphs(t.situationComments!));

    // 3. Hechos relevantes.
    blocks.push({ kind: "heading", text: "3. Hechos relevantes del ejercicio" });
    const factRows = (list: MemoriaFact[]): TableRow[] => list.map((x) => ({ cells: [fmtDate(x.date), x.text, x.amount === null ? "" : `${ars(D(x.amount))}${x.nominal ? " nominales" : ""}`] }));
    const factCols = [{ header: "Fecha", width: 60 }, { header: "Hecho", width: 300 }, { header: "Importe", width: 110, align: "right" as const }];
    if (i.facts.length) blocks.push({ kind: "table", columns: factCols, rows: factRows(i.facts) });
    else blocks.push({ kind: "paragraph", text: np ? "No hay actas ni otros hechos registrados en el ejercicio." : "No hay actas, aportes, préstamos de socios ni movimientos de capital registrados en el ejercicio." });
    if (i.subsequent.length) {
        blocks.push({ kind: "paragraph", bold: true, text: "Hechos posteriores al cierre." });
        blocks.push({ kind: "table", columns: factCols, rows: factRows(i.subsequent) });
    }
    if (textOf(t.debtRegularization)) blocks.push({ kind: "paragraph", text: `Obligaciones fiscales y previsionales. ${t.debtRegularization!.trim()}` });

    // 4. Continuidad y perspectivas.
    const close = i.equityClose;
    const retained = D(close.retained);
    const threshold = D(close.legalReserve).add(D(close.otherReserves)).add(D(close.capital).add(D(close.capitalAdj)).div(2));
    // Arts. 94 inc. 5 y 206 de la Ley 19.550: sólo sociedades.
    const alertActive = !np && retained.isNegative() && retained.abs().gt(threshold);
    const alertMessage = alertActive
        ? `Posible encuadre arts. 206 / 94 inc. 5 LGS: los resultados no asignados negativos (${ars(retained.abs())}) superan las reservas más el 50 % del capital con su ajuste (${ars(threshold)}).`
        : null;
    blocks.push({ kind: "heading", text: `4. Continuidad de ${ent} y perspectivas` });
    const uncertainty = res.isNegative() || !equity.isPositive() || D(f.currentLiabilities).gt(D(f.currentAssets));
    if (i.goingConcernNote !== null && uncertainty)
        blocks.push({ kind: "paragraph", text: `Al cierre existen circunstancias que pueden generar dudas importantes sobre la capacidad de ${ent} para continuar como empresa en funcionamiento, tal como se informa en la Nota ${i.goingConcernNote} y en el informe del auditor.` });
    blocks.push(...(textOf(t.outlook) ? paragraphs(t.outlook!) : [{ kind: "paragraph" as const, text: need("medidas y plan de la administración para el próximo ejercicio (perspectivas)") }]));
    for (const c of i.pendingCapitalization)
        blocks.push({ kind: "paragraph", text: `Capitalización de los aportes. Los aportes irrevocables integrados el ${fmtDate(c.date)} por ${ars(D(c.amount))} nominales${i.contributionsNote ? ` (Nota ${i.contributionsNote})` : ""} prevén: ${c.terms.trim().replace(/\.$/, "")}.` });
    if (alertActive) {
        blocks.push({ kind: "paragraph", text: `Situación frente a la Ley 19.550. ${textOf(t.lgsPosition) ?? need("posición de la administración frente a los arts. 94 inc. 5 y 206 de la Ley 19.550")}` });
        if (t.lgsNoteInEecc === null) req.push("decisión del contador: si los estados contables incluyen una nota sobre los arts. 94/206");
    } else if (textOf(t.lgsPosition)) blocks.push({ kind: "paragraph", text: `Situación frente a la Ley 19.550. ${t.lgsPosition!.trim()}` });

    // 5. Propuesta sobre el resultado.
    if (np) {
        // CENCyA 28: sin reserva legal ni dividendos; el superávit queda no asignado o se reserva para fines específicos.
        blocks.push({ kind: "heading", text: "5. Propuesta sobre el superávit (déficit) del ejercicio" });
        if (res.isZero()) blocks.push({ kind: "paragraph", text: `${b.Organ} informa que el ejercicio no arrojó superávit ni déficit.` });
        else if (res.isNegative()) blocks.push({ kind: "paragraph", text: `${b.Organ} ${b.proposes} que el déficit del ejercicio de ${ars(res.abs())} se mantenga en superávits (déficits) no asignados. Con esa imputación, los superávits no asignados al ${fmtDate(end)} ${retained.isNegative() ? `quedan negativos en ${ars(retained.abs())}` : `ascienden a ${ars(retained)}`}.` });
        else blocks.push({ kind: "paragraph", text: `${b.Organ} ${b.proposes} el siguiente destino para el superávit del ejercicio de ${ars(res)}: ${textOf(t.resultProposal) ?? need("destino del superávit (superávits no asignados o reservados para fines específicos)")}` });
        if (res.isNegative() && textOf(t.resultProposal)) blocks.push(...paragraphs(t.resultProposal!));
    } else {
    blocks.push({ kind: "heading", text: "5. Propuesta sobre el resultado del ejercicio" });
    if (!res.isPositive()) {
        blocks.push({ kind: "paragraph", text: res.isZero()
            ? `${b.Organ} informa que el ejercicio no arrojó resultado a distribuir.`
            : `${b.Organ} propone a ${b.meeting} que la pérdida del ejercicio de ${ars(res.abs())} se mantenga en resultados no asignados. Con esa imputación, los resultados no asignados al ${fmtDate(end)} ${retained.isNegative() ? `quedan negativos en ${ars(retained.abs())} y no hay resultados distribuibles` : `ascienden a ${ars(retained)}`}.` });
        if (textOf(t.resultProposal)) blocks.push(...paragraphs(t.resultProposal!));
    } else {
        // Art. 70 LGS: 5 % de las ganancias hasta el 20 % del capital (con su ajuste), después de absorber pérdidas acumuladas.
        const base = res.add(Prisma.Decimal.min(ZERO, D(i.retainedOpening)));
        const cap = D(close.capital).add(D(close.capitalAdj)).mul("0.2");
        const room = Prisma.Decimal.max(ZERO, cap.sub(D(close.legalReserve)));
        const reserve = base.isPositive() ? Prisma.Decimal.min(base.mul("0.05"), room).toDecimalPlaces(2) : ZERO;
        const parts: string[] = [];
        if (!base.isPositive()) parts.push(`La ganancia del ejercicio de ${ars(res)} absorbe pérdidas acumuladas de ejercicios anteriores; no corresponde constituir reserva legal.`);
        else if (reserve.isZero()) parts.push("La reserva legal ya alcanza el 20 % del capital con su ajuste (art. 70 de la Ley 19.550).");
        else parts.push(`${b.Organ} propone destinar ${ars(reserve)} a la reserva legal (5 % de las ganancias, art. 70 de la Ley 19.550).`);
        const balance = base.isPositive() ? base.sub(reserve) : ZERO;
        if (balance.isPositive()) parts.push(`Sobre el saldo de ${ars(balance)}: ${textOf(t.resultProposal) ?? need("destino del saldo del resultado (dividendos, otras reservas o resultados no asignados)")}`);
        blocks.push({ kind: "paragraph", text: parts.join(" ") });
    }
    }
    if (textOf(t.feesProposal)) blocks.push(...paragraphs(t.feesProposal!));
    if (textOf(t.closingText)) blocks.push(...paragraphs(t.closingText!));

    // Lugar y fecha: la fecha es la de aprobación por la administración (no entra en la huella).
    if (!textOf(t.place)) req.push("lugar de la Memoria");
    const hash = createHash("sha256").update(JSON.stringify({ v: MEMORIA_MODEL.version, blocks, place: textOf(t.place), lgs: t.lgsNoteInEecc })).digest("hex");
    const status = !i.approval.approvedOn ? "DRAFT" : i.approval.approvedHash === hash ? "APPROVED" : "OUTDATED";
    const approvedOn = status === "APPROVED" ? i.approval.approvedOn : null;
    blocks.push({ kind: "spacer" });
    blocks.push({ kind: "paragraph", text: `${textOf(t.place) ?? missing("lugar")}, ${approvedOn ? `${longDate(approvedOn)}.` : missing("fecha de aprobación por la administración")}` });

    return {
        model: MEMORIA_MODEL,
        title: "MEMORIA DEL ÓRGANO DE ADMINISTRACIÓN",
        subtitle: `Ejercicio económico${fy ? ` N° ${fy}` : ""}, iniciado el ${fmtDate(i.fiscalYear.startDate)} y finalizado el ${fmtDate(end)}`,
        blocks,
        missing: req,
        alert: { active: alertActive, message: alertMessage, decisionMissing: alertActive && t.lgsNoteInEecc === null },
        hash,
        status,
        approvedOn,
        texts: t,
        reviewNotice: np ? ESFL_MEMORIA_NOTICE : null,
    };
}

// ——— Validación de lo que carga el usuario ———

export class MemoriaInputError extends Error {
    constructor(message: string, readonly field: string) { super(message); }
}
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** Textos de la Memoria: cada campo es opcional; null o vacío lo borra. */
export function memoriaTextsInput(raw: unknown): Partial<MemoriaTexts> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MemoriaInputError("datos inválidos", "texts");
    const r = raw as Record<string, unknown>;
    const out: Partial<MemoriaTexts> = {};
    for (const k of MEMORIA_TEXT_FIELDS) {
        if (!(k in r)) continue;
        const v = r[k];
        if (v === null || v === "") { out[k] = null; continue; }
        if (typeof v !== "string") throw new MemoriaInputError("texto inválido", k);
        const s = v.replace(/\r\n?/g, "\n").trim();
        if (s.length > MEMORIA_TEXT_MAX[k]) throw new MemoriaInputError(`El texto supera los ${MEMORIA_TEXT_MAX[k]} caracteres.`, k);
        if (CONTROL.test(s)) throw new MemoriaInputError("El texto tiene caracteres no válidos.", k);
        out[k] = s || null;
    }
    if ("place" in r) {
        const v = r.place;
        if (v === null || v === "") out.place = null;
        else if (typeof v !== "string" || v.trim().length > 150 || CONTROL.test(v) || /[\r\n]/.test(v)) throw new MemoriaInputError("Lugar inválido (hasta 150 caracteres, una línea).", "place");
        else out.place = v.trim();
    }
    if ("lgsNoteInEecc" in r) {
        const v = r.lgsNoteInEecc;
        if (v !== null && typeof v !== "boolean") throw new MemoriaInputError("decisión inválida", "lgsNoteInEecc");
        out.lgsNoteInEecc = v;
    }
    return out;
}

/** Fecha de aprobación: real, posterior al cierre y no futura. */
export function approvalDateInput(raw: unknown, endDate: string, today: string): string {
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw)
        throw new MemoriaInputError("Fecha de aprobación inválida.", "approvedOn");
    if (raw <= endDate) throw new MemoriaInputError("La Memoria se aprueba después del cierre del ejercicio.", "approvedOn");
    if (raw > today) throw new MemoriaInputError("La fecha de aprobación no puede ser futura.", "approvedOn");
    return raw;
}
