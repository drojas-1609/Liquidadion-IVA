import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Block } from "./statements-pdf";

/**
 * EECC E5c: informe de auditoría emitido por el auditor independiente
 * (especificación v1.2, sección 11; estructura del modelo del estudio,
 * generalizada). El auditor decide la opinión, los párrafos adicionales y la
 * fecha; el sistema arma el resto y propone el párrafo de empresa en
 * funcionamiento cuando la nota lo activa. Para una opinión modificada el texto
 * de la opinión y su fundamento los redacta el auditor (el sistema no los
 * inventa). Lo obligatorio que falta queda como [INFORMACIÓN FALTANTE: …] y
 * bloquea la fecha. Pura: no lee la base.
 */

type Dec = Prisma.Decimal;
const D = (v: string | number) => new Prisma.Decimal(v);
const ZERO = D(0);

export const AUDIT_REPORT_MODEL = { code: "MOD-A-INF", name: "Informe del auditor independiente", version: "1.0" } as const;
const missing = (what: string) => `[INFORMACIÓN FALTANTE: ${what}]`;

export const OPINIONS = ["FAVORABLE", "QUALIFIED", "ADVERSE", "DISCLAIMER"] as const;
export type Opinion = (typeof OPINIONS)[number];
export const OPINION_LABEL: Record<Opinion, string> = {
    FAVORABLE: "Favorable (no modificada)", QUALIFIED: "Con salvedades", ADVERSE: "Adversa", DISCLAIMER: "Abstención de opinión",
};

export interface AuditReportDecisions {
    opinion: Opinion | null;
    opinionText: string | null;
    basisText: string | null;
    goingConcern: boolean | null;
    emphasisText: string | null;
    otherMattersText: string | null;
    otherInfoText: string | null;
    booksTranscribed: boolean | null;
    booksText: string | null;
    sipaAccountIds: string[];
    sipaExigible: string | null;
    amlNormText: string | null;
    otherLegalText: string | null;
    place: string | null;
}
export const emptyAuditDecisions = (): AuditReportDecisions => ({
    opinion: null, opinionText: null, basisText: null, goingConcern: null, emphasisText: null, otherMattersText: null,
    otherInfoText: null, booksTranscribed: null, booksText: null, sipaAccountIds: [], sipaExigible: null,
    amlNormText: null, otherLegalText: null, place: null,
});

export interface SipaAccount { id: string; code: string; name: string; balance: string; closeMonthCredits: string }

export interface AuditReportInput {
    entity: { name: string; legalForm: string | null; cuit: string | null; address: string | null; locality: string | null; province: string | null; nonProfit?: boolean };
    /** CENCyA 28: estado de evolución del patrimonio neto y de recursos y gastos combinado (RT 54, párr. 733). */
    combinedStatement?: boolean;
    fiscalYear: { startDate: string; endDate: string };
    /** Norma contable adoptada y Consejo de la jurisdicción (null = sin confirmar). */
    norms: { standard: string | null; council: string | null };
    documents: { lastNote: number; annexRange: string };
    figures: { result: string; equity: string; currentAssets: string; currentLiabilities: string };
    goingConcernNote: number | null;
    /** Cuentas de «Deudas laborales y previsionales» (candidatas a SIPA). */
    sipaCandidates: SipaAccount[];
    memoria: { status: "DRAFT" | "APPROVED" | "OUTDATED"; approvedOn: string | null };
    /** Fecha (Argentina) de la última modificación de asientos del ejercicio. */
    lastEntryChange: string | null;
    decisions: AuditReportDecisions;
    issue: { reportDate: string | null; issuedHash: string | null };
    auditor: { fullName: string; title: string; registration: string; cuit: string } | null;
}

export interface SipaFigures { total: string; exigible: string; notDue: string; proposedExigible: string; overridden: boolean; accounts: SipaAccount[] }

export interface AuditReportView {
    model: typeof AUDIT_REPORT_MODEL;
    title: string;
    blocks: Block[];
    missing: string[];
    warnings: string[];
    goingConcern: { uncertainty: boolean };
    sipa: SipaFigures;
    hash: string;
    status: "DRAFT" | "ISSUED" | "OUTDATED";
    reportDate: string | null;
    /** Fecha mínima admitida para el informe (para la pantalla). */
    minDate: string | null;
    decisions: AuditReportDecisions;
    candidates: SipaAccount[];
}

// ——— Formato ———
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const longDate = (s: string) => `${Number(s.slice(8, 10))} de ${MONTHS[Number(s.slice(5, 7)) - 1]} de ${s.slice(0, 4)}`;
const group = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const ars = (d: Dec) => { const [i, f] = d.abs().toFixed(2).split("."); return `${d.isNegative() ? "-" : ""}$${group(i)},${f}`; };
const textOf = (t: string | null | undefined) => (t && t.trim() ? t.trim() : null);
const paragraphs = (t: string): Block[] => t.split(/\n+/).map((x) => x.trim()).filter(Boolean).map((text) => ({ kind: "paragraph" as const, text }));
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const maxDate = (...d: (string | null)[]) => d.filter((x): x is string => !!x).sort().at(-1) ?? null;

function bodies(legalForm: string | null, nonProfit: boolean) {
    if (nonProfit) {
        // Entidades sin fines de lucro: el informe se dirige al presidente y a los miembros del órgano de administración.
        const organ = legalForm === "FOUNDATION" ? "Consejo de Administración" : legalForm === "CIVIL_ASSOCIATION" ? "Comisión Directiva" : "órgano de administración";
        const art = organ === "Comisión Directiva" ? "la" : "el";
        const de = art === "la" ? "de la" : "del";
        return {
            addressees: `Presidente y miembros ${de} ${organ}`,
            Organ: `${art === "la" ? "La" : "El"} ${organ}`, organ: `${art} ${organ}`, ofOrgan: `${de} ${organ}`,
            memoria: `la Memoria ${de} ${organ}`,
        };
    }
    const sa = legalForm === "SA" || legalForm === "SAU";
    return {
        addressees: sa ? "Accionistas y Directores" : "Socios y Administrador",
        Organ: sa ? "El Directorio" : "El Administrador", organ: sa ? "el Directorio" : "el Administrador", ofOrgan: sa ? "del Directorio" : "del Administrador",
        memoria: sa ? "la Memoria del Directorio" : "la Memoria del órgano de administración",
    };
}

/**
 * Pasivo SIPA (b): saldo acreedor al cierre de las cuentas elegidas; lo no
 * exigible propuesto es lo devengado en el mes de cierre (vence después del
 * cierre), con tope en el saldo. El auditor puede corregir el exigible.
 */
export function sipaFigures(candidates: SipaAccount[], chosen: string[], override: string | null): SipaFigures {
    const accounts = candidates.filter((a) => chosen.includes(a.id));
    // En el libro el saldo deudor es positivo: el pasivo es el saldo acreedor.
    const total = accounts.reduce((s, a) => s.add(D(a.balance).neg()), ZERO);
    const credits = accounts.reduce((s, a) => s.add(D(a.closeMonthCredits)), ZERO);
    const notDueProposed = total.isPositive() ? Prisma.Decimal.min(credits, total) : ZERO;
    const proposedExigible = total.sub(notDueProposed);
    const exigible = override !== null ? D(override) : proposedExigible;
    return {
        total: total.toFixed(2), exigible: exigible.toFixed(2), notDue: total.sub(exigible).toFixed(2),
        proposedExigible: proposedExigible.toFixed(2), overridden: override !== null, accounts,
    };
}

export function computeAuditReport(i: AuditReportInput): AuditReportView {
    const np = i.entity.nonProfit ?? false;
    const b = bodies(i.entity.legalForm, np);
    const soc = np ? "la Entidad" : "la Sociedad";
    const d = i.decisions;
    const end = i.fiscalYear.endDate;
    const name = i.entity.name;
    const blocks: Block[] = [];
    const req: string[] = [];
    const warnings: string[] = [];
    const need = (what: string) => { req.push(what); return missing(what); };

    // Destinatarios.
    const addr = [i.entity.address, i.entity.locality, i.entity.province ? `Provincia de ${i.entity.province}` : null].filter(Boolean).join(", ");
    blocks.push({ kind: "paragraph", bold: true, text: `Señores ${b.addressees} de` });
    blocks.push({ kind: "paragraph", bold: true, text: name });
    blocks.push({ kind: "paragraph", text: `CUIT: ${i.entity.cuit ?? need("CUIT de la entidad")}` });
    blocks.push({ kind: "paragraph", text: `Domicilio legal: ${addr || need("domicilio legal (datos de la entidad)")}` });

    blocks.push({ kind: "heading", text: "Informe sobre la auditoría de los estados contables" });
    const opinion = d.opinion;
    const standard = i.norms.standard && i.norms.council ? `${i.norms.standard}, adoptada por el ${i.norms.council}` : need("norma contable adoptada por la jurisdicción (datos de la entidad)");
    const statementsList = !np ? "el estado de resultados, el estado de evolución del patrimonio neto"
        : i.combinedStatement ? "el estado de evolución del patrimonio neto y de recursos y gastos" : "el estado de recursos y gastos, el estado de evolución del patrimonio neto";
    const scope = `los estados contables de ${name} (en adelante, "${soc}"), que comprenden el estado de situación patrimonial al ${longDate(end)}, ${statementsList} y el estado de flujo de efectivo correspondientes al ejercicio económico finalizado en dicha fecha, así como las notas explicativas 1 a ${i.documents.lastNote} y los anexos ${i.documents.annexRange}, que incluyen un resumen de las políticas contables significativas`;
    const opinionHeading: Record<Opinion, string> = { FAVORABLE: "Opinión", QUALIFIED: "Opinión con salvedades", ADVERSE: "Opinión adversa", DISCLAIMER: "Abstención de opinión" };
    blocks.push({ kind: "heading", text: opinion ? opinionHeading[opinion] : "Opinión" });
    if (!opinion) {
        blocks.push({ kind: "paragraph", text: need("tipo de opinión (la decide el auditor)") });
    } else {
        blocks.push({ kind: "paragraph", text: `${opinion === "DISCLAIMER" ? "Fui contratado para auditar" : "He auditado"} ${scope}.` });
        if (opinion === "FAVORABLE") {
            blocks.push({ kind: "paragraph", text: `En mi opinión, los estados contables adjuntos presentan razonablemente, en todos los aspectos significativos, la situación patrimonial de ${name} al ${longDate(end)}, así como ${np ? "sus recursos y gastos" : "sus resultados"}, la evolución de su patrimonio neto y el flujo de su efectivo correspondientes al ejercicio económico finalizado en esa fecha, de conformidad con las normas contables profesionales argentinas (${standard}).` });
        } else {
            blocks.push(...(textOf(d.opinionText) ? paragraphs(d.opinionText!) : [{ kind: "paragraph" as const, text: need("párrafo de opinión modificada (lo redacta el auditor)") }]));
        }
    }

    // Fundamento.
    const basisHeading = opinion === "QUALIFIED" ? "Fundamento de la opinión con salvedades" : opinion === "ADVERSE" ? "Fundamento de la opinión adversa" : opinion === "DISCLAIMER" ? "Fundamento de la abstención de opinión" : "Fundamento de la opinión";
    blocks.push({ kind: "heading", text: basisHeading });
    if (opinion && opinion !== "FAVORABLE") blocks.push(...(textOf(d.basisText) ? paragraphs(d.basisText!) : [{ kind: "paragraph" as const, text: need("fundamento de la opinión modificada (lo redacta el auditor)") }]));
    if (opinion !== "DISCLAIMER") {
        const ethics = i.norms.council ? `del Código de Ética del ${i.norms.council}` : `del Código de Ética del ${need("Consejo Profesional de la jurisdicción")}`;
        const suffix = opinion === "QUALIFIED" ? " con salvedades" : opinion === "ADVERSE" ? " adversa" : "";
        blocks.push({ kind: "paragraph", text: `He llevado a cabo mi examen de conformidad con las normas de auditoría establecidas en la sección III.A de la Resolución Técnica N° 37 de la FACPCE, modificada por la Resolución Técnica N° 53. Mis responsabilidades de acuerdo con dichas normas se describen más adelante en la sección "Responsabilidades del auditor en relación con la auditoría de los estados contables". Soy independiente de ${soc} y he cumplido las demás responsabilidades de ética de conformidad con los requerimientos ${ethics} y de la Resolución Técnica N° 37. Considero que los elementos de juicio que he obtenido proporcionan una base suficiente y adecuada para mi opinión${suffix}.` });
    }

    // Empresa en funcionamiento (propuesta del sistema; decide el auditor).
    const result = D(i.figures.result), equity = D(i.figures.equity);
    const ca = D(i.figures.currentAssets), cl = D(i.figures.currentLiabilities);
    const uncertainty = i.goingConcernNote !== null && (result.isNegative() || !equity.isPositive() || cl.gt(ca));
    if (uncertainty && d.goingConcern === null) req.push("decisión del auditor sobre el párrafo de incertidumbre relacionada con empresa en funcionamiento");
    if (uncertainty && d.goingConcern !== false && opinion !== "DISCLAIMER") {
        const n = i.goingConcernNote!;
        const facts: string[] = [];
        if (result.isNegative()) facts.push(`${soc} incurrió en ${np ? "un déficit" : "una pérdida neta"} de ${ars(result.abs())} durante el ejercicio finalizado el ${longDate(end)}`);
        facts.push(`su patrimonio neto a esa fecha ${equity.isNegative() ? `es negativo en ${ars(equity.abs())}` : `asciende a ${ars(equity)}`}`);
        if (cl.gt(ca)) facts.push(`su pasivo corriente supera a su activo corriente en ${ars(cl.sub(ca))}`);
        const list = facts.length > 1 ? `${facts.slice(0, -1).join(", ")} y ${facts.at(-1)}` : facts[0];
        blocks.push({ kind: "heading", text: "Incertidumbre significativa relacionada con empresa en funcionamiento" });
        blocks.push({ kind: "paragraph", text: `Llamo la atención sobre la información contenida en la nota ${n} a los estados contables adjuntos, que indica que ${list}. Estos hechos o condiciones, junto con otras cuestiones expuestas en la nota ${n}, indican la existencia de una incertidumbre significativa que puede generar dudas importantes sobre la capacidad de ${soc} para continuar como empresa en funcionamiento. Mi opinión no ha sido modificada en relación con esta cuestión.` });
    }
    if (textOf(d.emphasisText)) {
        blocks.push({ kind: "heading", text: "Párrafo de énfasis" });
        const t = d.emphasisText!.trim();
        blocks.push(...paragraphs(/^sin modificar mi opini[oó]n/i.test(t) ? t : `Sin modificar mi opinión, ${t.charAt(0).toLowerCase()}${t.slice(1)}`));
    }
    if (textOf(d.otherMattersText)) {
        blocks.push({ kind: "heading", text: "Otras cuestiones" });
        blocks.push(...paragraphs(d.otherMattersText!));
    }

    // Otra información (Memoria).
    if (opinion !== "DISCLAIMER") {
        blocks.push({ kind: "heading", text: 'Información distinta de los estados contables y del informe de auditoría correspondiente ("otra información")' });
        blocks.push({ kind: "paragraph", text: `La otra información comprende ${b.memoria}. ${b.Organ} es responsable de la otra información. Mi opinión sobre los estados contables no cubre la otra información y, por lo tanto, no expreso ninguna forma de conclusión que proporcione un grado de seguridad sobre esta. En relación con mi auditoría de los estados contables, mi responsabilidad es leer la otra información y, al hacerlo, considerar si existe una incongruencia significativa entre ella y los estados contables o el conocimiento obtenido en la auditoría, o si parece que existe una incorrección significativa en la otra información. Si, basándome en el trabajo realizado, concluyo que existe una incorrección significativa en la otra información, estoy obligado a informarlo. ${textOf(d.otherInfoText) ?? "No tengo nada que informar al respecto."}` });
    }

    // Responsabilidades.
    blocks.push({ kind: "heading", text: `Responsabilidades ${b.ofOrgan} de ${soc} en relación con los estados contables` });
    blocks.push({ kind: "paragraph", text: `${b.Organ} de ${name} es responsable de la preparación y presentación razonable de los estados contables adjuntos de conformidad con las normas contables profesionales argentinas, y del control interno que considere necesario para permitir la preparación de estados contables libres de incorrecciones significativas, debidas a fraude o error.` });
    blocks.push({ kind: "paragraph", text: `En la preparación de los estados contables, ${b.organ} es responsable de evaluar la capacidad de ${soc} para continuar como empresa en funcionamiento, revelando, en caso de corresponder, las cuestiones relacionadas con esta y utilizando el principio contable de empresa en funcionamiento, excepto si tuviera intención de liquidar ${soc} o de cesar sus operaciones, o bien no existiera otra alternativa realista.` });
    blocks.push({ kind: "heading", text: "Responsabilidades del auditor en relación con la auditoría de los estados contables" });
    if (opinion === "DISCLAIMER") {
        blocks.push({ kind: "paragraph", text: "Mi responsabilidad es llevar a cabo una auditoría de los estados contables de conformidad con la Resolución Técnica N° 37 de la FACPCE, modificada por la Resolución Técnica N° 53, y emitir un informe de auditoría. Sin embargo, debido a la cuestión descripta en la sección «Fundamento de la abstención de opinión» de mi informe, no he podido obtener elementos de juicio suficientes y adecuados para proporcionar una base para expresar una opinión de auditoría sobre estos estados contables." });
    } else {
        blocks.push({ kind: "paragraph", text: "Mis objetivos son obtener una seguridad razonable de que los estados contables en su conjunto están libres de incorrección significativa, debida a fraude o error, y emitir un informe de auditoría que contenga mi opinión. Seguridad razonable es un alto grado de seguridad, pero no garantiza que una auditoría realizada de conformidad con la Resolución Técnica N° 37 siempre detecte una incorrección significativa cuando exista. Las incorrecciones pueden deberse a fraude o error y se consideran significativas si, individualmente o de forma agregada, puede preverse razonablemente que influyan en las decisiones económicas que los usuarios toman basándose en los estados contables." });
        blocks.push({ kind: "paragraph", text: "Como parte de una auditoría de conformidad con la Resolución Técnica N° 37, aplico mi juicio profesional y mantengo una actitud de escepticismo profesional durante toda la auditoría. También:" });
        for (const t of [
            "Identifico y evalúo los riesgos de incorrección significativa en los estados contables, debida a fraude o error, diseño y aplico procedimientos de auditoría para responder a dichos riesgos y obtengo elementos de juicio suficientes y adecuados para proporcionar una base para mi opinión. El riesgo de no detectar una incorrección significativa debida a fraude es más elevado que en el caso de una debida a error, ya que el fraude puede implicar colusión, falsificación, omisiones deliberadas, manifestaciones intencionadamente erróneas o la elusión del control interno.",
            `Obtengo conocimiento del control interno relevante para la auditoría con el fin de diseñar procedimientos de auditoría que sean apropiados en función de las circunstancias y no con la finalidad de expresar una opinión sobre la eficacia del control interno de ${soc}.`,
            `Evalúo si las políticas contables aplicadas son apropiadas, así como la razonabilidad de las estimaciones contables y la correspondiente información revelada por ${b.organ}.`,
            `Concluyo sobre lo apropiado de la utilización por ${b.organ} del principio contable de empresa en funcionamiento y, basándome en los elementos de juicio obtenidos, concluyo sobre si existe o no una incertidumbre significativa relacionada con hechos o con condiciones que pueden generar dudas importantes sobre la capacidad de ${soc} para continuar como empresa en funcionamiento. Si concluyo que existe una incertidumbre significativa, debo llamar la atención en mi informe sobre la correspondiente información revelada en los estados contables o, si dichas revelaciones no son adecuadas, debo expresar una opinión modificada. Mis conclusiones se basan en los elementos de juicio obtenidos hasta la fecha de mi informe. Sin embargo, hechos o condiciones futuros pueden ser causa de que ${soc} deje de ser una empresa en funcionamiento.`,
            "Evalúo la presentación general, la estructura y el contenido de los estados contables, incluida la información revelada, y si los estados contables representan las transacciones y hechos subyacentes de un modo que logren una presentación razonable.",
            `Me comunico con ${b.organ} de ${soc} en relación con, entre otras cuestiones, el alcance y el momento de realización de la auditoría planificados y los hallazgos significativos de la auditoría, así como cualquier deficiencia significativa del control interno que identifique en el transcurso de la auditoría.`,
        ]) blocks.push({ kind: "paragraph", text: `• ${t}` });
    }

    // Otros requerimientos legales y reglamentarios.
    blocks.push({ kind: "heading", text: "Informe sobre otros requerimientos legales y reglamentarios" });
    const a = d.booksTranscribed === true
        ? "Los estados contables adjuntos se encuentran transcriptos en el libro Inventarios y Balances y surgen de registros contables llevados, en sus aspectos formales, de conformidad con las disposiciones legales vigentes."
        : d.booksTranscribed === false
            ? (textOf(d.booksText) ?? need("situación de la transcripción en el libro Inventarios y Balances y de los registros contables"))
            : need("confirmación del auditor sobre la transcripción en el libro Inventarios y Balances");
    blocks.push({ kind: "paragraph", text: `a) ${a}` });
    const sipa = sipaFigures(i.sipaCandidates, d.sipaAccountIds, d.sipaExigible);
    if (!d.sipaAccountIds.length) req.push("cuentas del pasivo SIPA (las elige el auditor)");
    if (D(sipa.exigible).isNegative() || D(sipa.notDue).isNegative()) req.push("exigible SIPA corregido: no puede ser negativo ni superar el total");
    blocks.push({ kind: "paragraph", text: `b) Según surge de los registros contables de ${soc}, el pasivo devengado al ${longDate(end)} a favor del Sistema Integrado Previsional Argentino en concepto de aportes y contribuciones previsionales ${D(sipa.total).isZero() ? "era nulo" : `ascendía a ${ars(D(sipa.total))}, de los cuales ${ars(D(sipa.exigible))} eran exigibles y ${ars(D(sipa.notDue))} no exigibles a dicha fecha`}.` });
    blocks.push({ kind: "paragraph", text: `c) He aplicado los procedimientos sobre prevención del lavado de activos de origen delictivo y financiación del terrorismo previstos en ${textOf(d.amlNormText) ?? need("norma profesional vigente de prevención del lavado de activos (la cita el auditor)")}.` });
    if (textOf(d.otherLegalText)) blocks.push({ kind: "paragraph", text: `d) ${d.otherLegalText!.trim()}` });

    if (i.memoria.status !== "APPROVED") req.push("aprobación de la Memoria por la administración (antes del informe)");
    if (!i.auditor) req.push("auditor asignado al ejercicio");
    if (!textOf(d.place)) req.push("lugar del informe");
    if (opinion === "FAVORABLE" && uncertainty && d.goingConcern === false) warnings.push("La nota de empresa en funcionamiento está activa y se decidió no incluir el párrafo de incertidumbre: queda bajo responsabilidad del auditor.");
    if (sipa.overridden) warnings.push(`El exigible SIPA fue corregido por el auditor (propuesto: ${ars(D(sipa.proposedExigible))}).`);

    // Huella y fecha (la fecha no entra en la huella).
    const hash = createHash("sha256").update(JSON.stringify({ v: AUDIT_REPORT_MODEL.version, blocks, place: textOf(d.place), auditor: i.auditor })).digest("hex");
    const minDate = maxDate(addDays(end, 1), i.memoria.approvedOn, i.lastEntryChange);
    const issuedOk = !!i.issue.reportDate && i.issue.issuedHash === hash && i.memoria.status === "APPROVED" && (minDate === null || i.issue.reportDate >= minDate);
    const status = !i.issue.reportDate ? "DRAFT" : issuedOk ? "ISSUED" : "OUTDATED";
    const reportDate = status === "ISSUED" ? i.issue.reportDate : null;
    if (status === "OUTDATED") warnings.push("La fecha registrada quedó sin efecto: cambió el texto, la Memoria o hay un asiento modificado después de la fecha del informe.");

    blocks.push({ kind: "spacer" });
    blocks.push({ kind: "paragraph", text: `${textOf(d.place) ?? missing("lugar")}, ${reportDate ? `${longDate(reportDate)}.` : missing("fecha del informe (la fija el auditor)")}` });

    return {
        model: AUDIT_REPORT_MODEL,
        title: "INFORME DE AUDITORÍA EMITIDO POR EL AUDITOR INDEPENDIENTE",
        blocks, missing: req, warnings,
        goingConcern: { uncertainty },
        sipa, hash, status, reportDate, minDate, decisions: d, candidates: i.sipaCandidates,
    };
}

// ——— Validación de lo que carga el auditor ———

export class AuditReportInputError extends Error {
    constructor(message: string, readonly field: string) { super(message); }
}
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const TEXTS = { opinionText: 4000, basisText: 4000, emphasisText: 4000, otherMattersText: 4000, otherInfoText: 2000, booksText: 1000, amlNormText: 500, otherLegalText: 2000 } as const;

/** Decisiones del auditor: cada campo es opcional; null o vacío lo borra. */
export function auditDecisionsInput(raw: unknown, candidateIds: readonly string[]): Partial<AuditReportDecisions> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AuditReportInputError("datos inválidos", "decisions");
    const r = raw as Record<string, unknown>;
    const out: Partial<AuditReportDecisions> = {};
    for (const [k, max] of Object.entries(TEXTS) as [keyof typeof TEXTS, number][]) {
        if (!(k in r)) continue;
        const v = r[k];
        if (v === null || v === "") { out[k] = null; continue; }
        if (typeof v !== "string") throw new AuditReportInputError("texto inválido", k);
        const s = v.replace(/\r\n?/g, "\n").trim();
        if (s.length > max) throw new AuditReportInputError(`El texto supera los ${max} caracteres.`, k);
        if (CONTROL.test(s)) throw new AuditReportInputError("El texto tiene caracteres no válidos.", k);
        out[k] = s || null;
    }
    if ("opinion" in r) {
        if (r.opinion !== null && !(OPINIONS as readonly unknown[]).includes(r.opinion)) throw new AuditReportInputError("Tipo de opinión inválido.", "opinion");
        out.opinion = r.opinion as Opinion | null;
    }
    for (const k of ["goingConcern", "booksTranscribed"] as const) {
        if (!(k in r)) continue;
        if (r[k] !== null && typeof r[k] !== "boolean") throw new AuditReportInputError("decisión inválida", k);
        out[k] = r[k] as boolean | null;
    }
    if ("place" in r) {
        const v = r.place;
        if (v === null || v === "") out.place = null;
        else if (typeof v !== "string" || v.trim().length > 150 || CONTROL.test(v) || /[\r\n]/.test(v)) throw new AuditReportInputError("Lugar inválido (hasta 150 caracteres, una línea).", "place");
        else out.place = v.trim();
    }
    if ("sipaAccountIds" in r) {
        const v = r.sipaAccountIds;
        if (!Array.isArray(v) || v.length > 50 || !v.every((x) => typeof x === "string" && candidateIds.includes(x)) || new Set(v).size !== v.length)
            throw new AuditReportInputError("Cuentas SIPA inválidas: elegí cuentas de «Deudas laborales y previsionales».", "sipaAccountIds");
        out.sipaAccountIds = v as string[];
    }
    if ("sipaExigible" in r) {
        const v = r.sipaExigible;
        if (v === null || v === "") out.sipaExigible = null;
        else if (typeof v !== "string" || !/^\d{1,16}(\.\d{1,2})?$/.test(v)) throw new AuditReportInputError("Importe exigible inválido (hasta dos decimales, sin signo).", "sipaExigible");
        else out.sipaExigible = D(v).toFixed(2);
    }
    return out;
}

/** Fecha del informe: real, no futura y no anterior a la mínima admitida. */
export function reportDateInput(raw: unknown, minDate: string | null, today: string): string {
    if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw)
        throw new AuditReportInputError("Fecha del informe inválida.", "reportDate");
    if (raw > today) throw new AuditReportInputError("La fecha del informe no puede ser futura.", "reportDate");
    if (minDate && raw < minDate) throw new AuditReportInputError(`La fecha del informe no puede ser anterior al ${minDate.split("-").reverse().join("/")} (cierre, aprobación de la Memoria o último asiento modificado del ejercicio).`, "reportDate");
    return raw;
}
