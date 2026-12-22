/**
 * Notas a los estados contables (EECC E4c-3). Función pura: arma el texto de
 * cada nota con el modelo interno del estudio y las cifras del ejercicio.
 *
 * Modelo: MOD-B-01 «Notas generales» (estructura y redacción del estudio,
 * generalizadas). Ningún dato de un cliente forma parte del modelo: cada cifra
 * sale de los estados del ejercicio y lo que la app no sabe queda marcado como
 * «[INFORMACIÓN FALTANTE: …]» (spec P1: no inventar). El contador puede ajustar
 * el texto de cada nota para el ejercicio (EeccNoteText); el ajuste guarda la
 * versión del modelo sobre la que se hizo.
 *
 * Numeración fija de las cinco primeras (las referencias del ESP y del ER usan
 * la 1.3, la 4 y la 5): 1 bases, 2 empresa en funcionamiento, 3 criterios,
 * 4 composición, 5 resultados financieros y por tenencia. Las siguientes se
 * numeran en orden y sólo aparecen si corresponden.
 */
import { Prisma } from "@prisma/client";
import { D, ZERO, roundMoney } from "../decimal";
import type { EspGroup } from "./catalog";
import type { EntitySize } from "./entity";

type Dec = Prisma.Decimal;

export const NOTES_MODEL = { code: "MOD-B-01", name: "Notas generales", version: "1.0", status: "EN REVISIÓN" } as const;
export const MISSING = "[INFORMACIÓN FALTANTE";
const missing = (what: string) => `${MISSING}: ${what}]`;

export const NOTE_KEYS = [
    "BASES", "GOING_CONCERN", "CRITERIA", "COMPOSITION", "RFYT",
    "RELATED_PARTIES", "CONTRIBUTIONS", "CAPITAL", "AREA", "SUBSEQUENT", "DISTRIBUTION",
] as const;
export type NoteKey = (typeof NOTE_KEYS)[number];
export const isNoteKey = (v: unknown): v is NoteKey => typeof v === "string" && (NOTE_KEYS as readonly string[]).includes(v);
/** Notas que son tablas calculadas (no se editan como texto). */
export const TABLE_NOTES: readonly NoteKey[] = ["COMPOSITION", "RFYT"];

export const NOTE_TITLE: Record<NoteKey, string> = {
    BASES: "Bases de preparación de los estados contables",
    GOING_CONCERN: "Empresa en funcionamiento",
    CRITERIA: "Criterios de medición",
    COMPOSITION: "Composición de los principales rubros",
    RFYT: "Resultados financieros y por tenencia",
    RELATED_PARTIES: "Operaciones y saldos con partes relacionadas",
    CONTRIBUTIONS: "Aportes irrevocables a cuenta de futuras suscripciones",
    CAPITAL: "Capital social y reserva legal",
    AREA: "Modificación de saldos iniciales",
    SUBSEQUENT: "Hechos posteriores al cierre",
    DISTRIBUTION: "Restricción a la distribución de resultados",
};

export interface NotesInput {
    fiscalYear: { number: number | null; startDate: string; endDate: string; entitySize: EntitySize | null };
    /** Índices FACPCE por mes (aaaa-mm), del mes anterior al inicio hasta el cierre. */
    indices: ReadonlyMap<string, Dec>;
    /** Rubros del ESP con saldo (activo y pasivo). */
    groups: ReadonlySet<EspGroup>;
    totals: { currentAssets: Dec; currentLiabilities: Dec; equity: Dec; result: Dec };
    comparativeCoefficient: Dec | null;
    efeSynthetic: boolean;
    /** Saldos al cierre del EEPN (moneda de cierre). */
    equityClosing: { capital: Dec; contributions: Dec; retained: Dec };
    /** Movimientos del EEPN que necesitan explicación. */
    equityMoves: { legalReserve: Dec; openingModified: Dec };
    relatedParties: { fullName: string; cuit: string; receivables: Dec; payables: Dec }[];
    contributions: { partner: string; integratedOn: string; amount: Dec; agreementOn: string | null; conversionTerms: string | null }[];
    capitalEvents: { kind: string; date: string; shareClass: string; quantity: Dec; nominalValue: Dec; subscribedAmount: Dec; paidInAmount: Dec }[];
    /** Textos ajustados por el contador para el ejercicio. */
    texts: { noteKey: string; templateVersion: string; body: string }[];
    /** Entidad sin fines de lucro (CENCyA 28): leyendas del modelo y exención de ganancias. */
    esfl?: { incomeTaxExempt: boolean } | null;
}

export interface Note {
    key: NoteKey;
    number: number;
    title: string;
    table: boolean;
    /** Texto vigente (ajustado o del modelo); null en las notas que son tablas. */
    body: string | null;
    /** Texto del modelo con las cifras del ejercicio. */
    model: string | null;
    edited: boolean;
    /** Ajuste hecho sobre otra versión del modelo. */
    outdated: boolean;
    /** Faltantes («[INFORMACIÓN FALTANTE: …]») que quedan en el texto vigente. */
    missing: string[];
}
export interface NotesIssue { level: "BLOCK" | "WARN"; code: string; message: string }
export interface NotesResult { model: typeof NOTES_MODEL; notes: Note[]; issues: NotesIssue[] }

// ── Formatos ────────────────────────────────────────────────────────────────

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const fmtDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const monthOf = (iso: string) => iso.slice(0, 7);
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} de ${ym.slice(0, 4)}`;
function previousMonth(iso: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(0);
    return d.toISOString().slice(0, 7);
}
const group3 = (int: string) => int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
/** «$1.234,56» (valor absoluto). */
export function ars(v: Dec): string {
    const [i, f] = roundMoney(v).abs().toFixed(2).split(".");
    return `$${group3(i)},${f}`;
}
const num = (v: Dec, decimals: number) => {
    const [i, f] = v.toFixed(decimals).split(".");
    return f ? `${group3(i)},${f}` : group3(i);
};
const pct = (v: Dec) => `${num(v.mul(100), 2)}%`;
const list = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join("; ")} y ${items[items.length - 1]}`);

export function missingIn(text: string): string[] {
    const out: string[] = [];
    const re = /\[INFORMACIÓN FALTANTE:\s*([^\]]*)\]/g;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1].trim());
    return out;
}

// ── Textos del modelo ───────────────────────────────────────────────────────

function bases(i: NotesInput): string {
    const end = fmtDate(i.fiscalYear.endDate);
    const out: string[] = [];
    out.push(`1.1 Normas contables aplicadas. Los estados contables se prepararon de acuerdo con la Resolución Técnica N° 54 (T.O. RT 59) de la FACPCE, Norma Unificada Argentina de Contabilidad, adoptada en la jurisdicción por ${missing("resolución del Consejo Profesional que adoptó la RT 54 y ejercicios para los que es obligatoria")}.`);
    const size = i.fiscalYear.entitySize;
    out.push(`1.2 Clasificación de la entidad. ${size === "SMALL" ? "De acuerdo con la RT 54, la Sociedad reviste el carácter de entidad pequeña (EP)."
        : size === "MEDIUM" ? "De acuerdo con la RT 54, la Sociedad reviste el carácter de entidad mediana (EM)."
        : size === "OTHER" ? "De acuerdo con la RT 54, la Sociedad no reviste el carácter de entidad pequeña ni de entidad mediana."
        : missing("clasificación de la entidad según la RT 54 (EP, EM o resto)")}`);
    const openM = previousMonth(i.fiscalYear.startDate), closeM = monthOf(i.fiscalYear.endDate);
    const open = i.indices.get(openM), close = i.indices.get(closeM);
    const idx = open && close && !open.isZero()
        ? `Se utilizó el índice de precios publicado por la FACPCE (Resolución JG N° 539/18), que pasó de ${num(open, 2)} (${monthName(openM)}) a ${num(close, 2)} (${monthName(closeM)}), una variación del ${pct(close.div(open).sub(1))} en el ejercicio.`
        : missing(`índice FACPCE de ${!open ? monthName(openM) : monthName(closeM)}`);
    const restated = i.contributions.map((c) => {
        const m = monthOf(c.integratedOn), x = i.indices.get(m);
        return x && close && !x.isZero()
            ? ` Los aportes irrevocables integrados el ${fmtDate(c.integratedOn)} se reexpresaron desde ${monthName(m)} (índice ${num(x, 2)}; coeficiente ${num(close.div(x), 6)}).`
            : ` ${missing(`índice FACPCE de ${monthName(m)} para reexpresar los aportes del ${fmtDate(c.integratedOn)}`)}`;
    });
    out.push(`1.3 Unidad de medida. Los estados contables están expresados en moneda homogénea del ${end} y reconocen en forma integral los efectos de la inflación, según la RT 54. ${idx} Las partidas se reexpresaron desde su fecha de origen o de su última medición a valores corrientes.${[...new Set(restated)].join("")}`);
    if (size === "SMALL") {
        const parts: string[] = [];
        if (i.efeSynthetic) parts.push("El estado de flujo de efectivo se presenta por el método directo en forma sintética (RT 54, párr. 666). Esta simplificación limita la información disponible para analizar la capacidad de la entidad de generar fondos y la forma en que los aplica (RT 54, párr. 667 c).");
        parts.push("Los resultados financieros y por tenencia, incluido el RECPAM, se presentan en una sola línea del estado de resultados y su composición se informa en la Nota 5.");
        if (!i.esfl?.incomeTaxExempt) parts.push(missing("método de reconocimiento del impuesto a las ganancias (impuesto corriente o diferido)"));
        parts.push("Estos estados contables deben leerse considerando las limitaciones que estas dispensas pueden provocar en la información.");
        out.push(`1.4 Simplificaciones utilizadas por la entidad pequeña. ${parts.join(" ")}`);
    }
    const n = size === "SMALL" ? 5 : 4;
    out.push(`1.${n} Uso de estimaciones. La preparación de estados contables requiere que la Administración realice estimaciones que afectan los importes de activos, pasivos, ingresos y gastos. Los resultados reales pueden diferir de esas estimaciones.`);
    out.push(`1.${n + 1} Información comparativa. ${i.fiscalYear.number === 1
        ? "Por tratarse del primer ejercicio económico de la Sociedad, no se presenta información comparativa."
        : i.comparativeCoefficient
            ? `Las cifras del ejercicio anterior se presentan con fines comparativos y se reexpresaron en moneda del ${end} (coeficiente ${num(i.comparativeCoefficient, 6)}).`
            : missing("cifras comparativas del ejercicio anterior")}`);
    return out.join("\n");
}

function goingConcern(i: NotesInput): string {
    const end = fmtDate(i.fiscalYear.endDate);
    const t = i.totals;
    const facts: string[] = [];
    if (t.result.isNegative()) facts.push(`una pérdida del ejercicio de ${ars(t.result)}`);
    if (!t.equity.isPositive()) facts.push(`un patrimonio neto ${t.equity.isZero() ? "nulo" : `negativo de ${ars(t.equity)}`}`);
    if (t.currentLiabilities.gt(t.currentAssets)) facts.push(`un pasivo corriente de ${ars(t.currentLiabilities)}, superior a su activo corriente de ${ars(t.currentAssets)}`);
    if (facts.length === 0) return `Los estados contables se prepararon sobre la base de empresa en funcionamiento. ${missing("confirmar que la Administración no identificó hechos o condiciones que generen dudas importantes sobre la capacidad de la Sociedad para continuar operando")}`;
    const equity = t.equity.isPositive()
        ? ` El patrimonio neto al cierre es de ${ars(t.equity)}${i.equityClosing.contributions.isPositive() ? `, que incluye aportes irrevocables de los socios por ${ars(i.equityClosing.contributions)} en moneda de cierre (Nota {CONTRIBUTIONS})` : ""}.`
        : "";
    return [
        `Al ${end} la Sociedad registra ${list(facts)}.${equity} Estas circunstancias indican la existencia de una incertidumbre significativa que puede generar dudas importantes sobre la capacidad de la Sociedad para continuar como empresa en funcionamiento.`,
        missing("planes de la Administración o compromisos de los socios para atender la situación (acta, fecha y alcance)"),
        "Los presentes estados contables se prepararon sobre la base de empresa en funcionamiento y no incluyen los ajustes que podrían resultar si la Sociedad no pudiera continuar operando.",
    ].join("\n");
}

function criteria(i: NotesInput): string {
    const g = i.groups;
    const has = (...x: EspGroup[]) => x.some((k) => g.has(k));
    const items: string[] = [];
    if (has("CASH_BANKS")) items.push("Caja y bancos. Se miden por su valor nominal.");
    if (has("TRADE_RECEIVABLES", "OTHER_RECEIVABLES")) items.push("Créditos. Se miden por su valor nominal, neto de previsiones para desvalorización si correspondiera, que no difiere significativamente de su valor descontado.");
    if (has("TAX_CREDITS")) items.push(`Créditos impositivos. Se miden por su valor nominal, neto de desvalorizaciones si correspondiera. ${missing("recuperabilidad de los saldos a favor y de los pagos a cuenta computables en ejercicios futuros")}`);
    if (has("INVENTORIES")) items.push(`Bienes de cambio. ${missing("criterio de medición (costo de reposición o de la última compra) y comparación con su valor recuperable")} El costo de las mercaderías vendidas se expone en el Anexo III.`);
    if (has("INVESTMENTS")) items.push(`Inversiones. ${missing("tipo de inversión y criterio de medición (valor razonable o costo)")} La diferencia entre su medición al cierre y su costo reexpresado se imputa a resultados financieros y por tenencia (Nota 5).`);
    if (has("FIXED_ASSETS")) items.push(`Bienes de uso. Se miden al costo de adquisición reexpresado según la Nota 1.3, neto de depreciaciones acumuladas (Anexo ${i.esfl ? "III" : "I"}). ${missing("método y tasas anuales de depreciación por clase, criterio para el año de alta y comparación con su valor recuperable")}`);
    if (has("INTANGIBLES")) items.push(`Activos intangibles. Se miden al costo reexpresado según la Nota 1.3, neto de amortizaciones acumuladas (Anexo ${i.esfl ? "V" : "II"}). ${missing("naturaleza, método y tasa de amortización")}`);
    if (has("TRADE_PAYABLES", "TAX_PAYABLES", "PAYROLL_PAYABLES", "LOANS", "OTHER_PAYABLES")) items.push("Deudas. Se miden por su valor nominal, que no difiere significativamente de su valor descontado.");
    if (has("PROVISIONS")) items.push(`Previsiones. ${missing("naturaleza de las previsiones y criterio de estimación")}`);
    items.push(i.esfl?.incomeTaxExempt
        ? `Impuesto a las ganancias. La Entidad está exenta del impuesto a las ganancias y no registra cargo por ese impuesto. ${missing("norma de la exención y certificado o resolución que la acredita (número y vigencia)")}`
        : `Impuesto a las ganancias. ${missing("método de reconocimiento (impuesto corriente o diferido) y origen del cargo del ejercicio")}`);
    if (i.esfl && i.equityClosing.capital.isZero() && i.equityClosing.contributions.isZero()) items.push("Patrimonio neto. Las cuentas se reexpresan según la Nota 1.3.");
    else items.push(`Patrimonio neto. Las cuentas se reexpresan según la Nota 1.3. ${i.equityClosing.contributions.isZero()
        ? "El capital se mantiene a su valor nominal y su reexpresión se expone en «Ajuste de capital»."
        : "El capital y los aportes irrevocables se mantienen a su valor nominal y su reexpresión se expone en «Ajuste de capital» y «Ajuste de aportes irrevocables», respectivamente."}`);
    items.push(`Estado de flujo de efectivo. Se considera efectivo a caja y bancos.${has("INVESTMENTS") ? ` ${missing("indicar si alguna inversión se considera equivalente de efectivo")}` : ""}`);
    return items.map((t, k) => `3.${k + 1} ${t}`).join("\n");
}

function relatedParties(i: NotesInput): string | null {
    const rows = i.relatedParties.filter((p) => !p.receivables.isZero() || !p.payables.isZero());
    if (rows.length === 0) return i.relatedParties.length ? "La Sociedad no mantiene saldos con partes relacionadas al cierre. Las transacciones del ejercicio con partes relacionadas se detallan en el Anexo V." : null;
    const items = rows.map((p) => {
        const parts = [
            ...(p.payables.isZero() ? [] : [`una deuda de ${ars(p.payables)}`]),
            ...(p.receivables.isZero() ? [] : [`un crédito de ${ars(p.receivables)}`]),
        ];
        return `con ${p.fullName} (CUIT ${p.cuit}), ${parts.join(" y ")}`;
    });
    return [
        `Al ${fmtDate(i.fiscalYear.endDate)} la Sociedad mantiene los siguientes saldos con partes relacionadas: ${list(items)}.`,
        missing("naturaleza de los saldos, condiciones (intereses y plazo de devolución) y fundamento de su clasificación corriente o no corriente"),
        "Las transacciones del ejercicio con partes relacionadas se detallan en el Anexo V.",
    ].join(" ");
}

function contributions(i: NotesInput): string | null {
    const close = i.indices.get(monthOf(i.fiscalYear.endDate));
    if (i.contributions.length === 0) {
        if (i.equityClosing.contributions.isZero()) return null;
        return `Al ${fmtDate(i.fiscalYear.endDate)} el patrimonio neto incluye aportes irrevocables por ${ars(i.equityClosing.contributions)} en moneda de cierre. ${missing("fecha de integración, aportantes y condiciones del acuerdo (RT 54, párr. 504)")}`;
    }
    const byDate = new Map<string, typeof i.contributions>();
    for (const c of i.contributions) byDate.set(c.integratedOn, [...(byDate.get(c.integratedOn) ?? []), c]);
    const sentences = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, cs]) => {
        const nominal = cs.reduce((t, c) => t.add(c.amount), ZERO);
        const x = i.indices.get(monthOf(date));
        const restated = close && x && !x.isZero() ? ` (${ars(nominal.mul(close).div(x))} en moneda de cierre)` : "";
        const who = cs.length === 1 ? cs[0].partner : list([...new Set(cs.map((c) => c.partner))]);
        return `El ${fmtDate(date)} ${who} ${cs.length === 1 ? "integró" : "integraron"} aportes irrevocables por ${ars(nominal)} nominales${restated}.`;
    });
    const agreed = i.contributions.every((c) => c.agreementOn && c.conversionTerms);
    const agreements = [...new Set(i.contributions.filter((c) => c.agreementOn && c.conversionTerms).map((c) => `Mediante acuerdo escrito del ${fmtDate(c.agreementOn!)} entre los aportantes y la Administración se estableció: ${c.conversionTerms!.trim().replace(/\.?$/, ".")}`))];
    return [
        ...sentences,
        ...agreements,
        agreed
            ? `${missing("aprobación de los aportes por la reunión de socios (acta y fecha)")} Por cumplir las condiciones del párrafo 504 de la RT 54, se exponen en el patrimonio neto.`
            : missing("acuerdo escrito con las condiciones del párrafo 504 de la RT 54 (mantenimiento, destino, plazo de conversión y tasa) y su aprobación por la reunión de socios"),
    ].join(" ");
}

function capital(i: NotesInput): string {
    const ev = i.capitalEvents.filter((e) => e.date <= i.fiscalYear.endDate);
    const sign = (k: string) => (k === "REDUCTION" ? -1 : 1);
    const shares = ev.filter((e) => e.kind !== "PAYMENT");
    const subscribed = shares.reduce((t, e) => t.add(e.subscribedAmount.mul(sign(e.kind))), ZERO);
    const paid = ev.reduce((t, e) => t.add(e.paidInAmount.mul(sign(e.kind))), ZERO);
    const quantity = shares.reduce((t, e) => t.add(e.quantity.mul(sign(e.kind))), ZERO);
    const nominals = [...new Set(shares.map((e) => e.nominalValue.toFixed(4)))];
    const classes = [...new Set(shares.map((e) => e.shareClass.trim()).filter(Boolean))];
    const out: string[] = [];
    if (subscribed.isPositive() && quantity.isPositive() && nominals.length === 1 && classes.length === 1) {
        out.push(`El capital suscripto${paid.equals(subscribed) ? " e integrado" : ""} es de ${ars(subscribed)}, representado por ${num(quantity, 0)} ${classes[0]} de valor nominal ${ars(D(nominals[0]))} cada una.${paid.equals(subscribed) ? "" : ` Al cierre se encuentran integrados ${ars(paid)}.`}`);
    } else {
        out.push(`El capital suscripto es de ${ars(subscribed.isPositive() ? subscribed : i.equityClosing.capital)}. ${missing("cantidad, clase y valor nominal de las acciones o cuotas e integración del capital")}`);
    }
    if (!i.equityMoves.legalReserve.isZero())
        out.push(`${missing("reunión de socios que aprobó los estados contables del ejercicio anterior y su fecha")} En el ejercicio se destinaron ${ars(i.equityMoves.legalReserve)} en moneda de cierre a la reserva legal.`);
    return out.join(" ");
}

function area(i: NotesInput): string | null {
    if (i.equityMoves.openingModified.isZero()) return null;
    return `Los resultados no asignados al inicio se ${i.equityMoves.openingModified.isPositive() ? "incrementaron" : "disminuyeron"} en ${ars(i.equityMoves.openingModified)} en moneda de cierre. ${missing("causa de la modificación (corrección de error o cambio de norma) y tratamiento de las cifras comparativas")}`;
}

function subsequent(): string {
    return `${missing("hechos posteriores al cierre hasta la fecha de emisión; si no existen, confirmar el texto que sigue")} No existen hechos ocurridos entre la fecha de cierre y la de emisión de estos estados contables que puedan modificar significativamente la situación patrimonial o los resultados del ejercicio.`;
}

function distribution(i: NotesInput): string | null {
    if (!i.equityClosing.retained.isNegative()) return null;
    return `Al ${fmtDate(i.fiscalYear.endDate)} los resultados no asignados son negativos en ${ars(i.equityClosing.retained)}, por lo que no existen resultados distribuibles.`;
}

// ── Armado ──────────────────────────────────────────────────────────────────

/** Leyendas de CENCyA 28 sobre el texto del modelo (entidad, recursos y gastos, superávits, asociados). */
export function esflWording(t: string): string {
    return t
        .replace(/la Sociedad/g, "la Entidad").replace(/La Sociedad/g, "La Entidad")
        .replace(/estado de resultados/g, "estado de recursos y gastos")
        .replace(/resultados no asignados/g, "superávits no asignados").replace(/Resultados no asignados/g, "Superávits no asignados")
        .replace(/la reunión de socios/g, "la Asamblea").replace(/los socios/g, "los asociados");
}

export function computeNotes(i: NotesInput): NotesResult {
    const drafts: [NoteKey, string | null][] = [
        ["BASES", bases(i)],
        ["GOING_CONCERN", goingConcern(i)],
        ["CRITERIA", criteria(i)],
        ["COMPOSITION", null],
        ["RFYT", null],
        ["RELATED_PARTIES", relatedParties(i)],
        ["CONTRIBUTIONS", contributions(i)],
        // Una entidad sin fines de lucro no tiene capital social ni distribuye resultados.
        ["CAPITAL", i.esfl ? null : capital(i)],
        ["AREA", area(i)],
        ["SUBSEQUENT", subsequent()],
        ["DISTRIBUTION", i.esfl ? null : distribution(i)],
    ].map(([k, body]) => [k, body !== null && i.esfl ? esflWording(body) : body] as [NoteKey, string | null]);
    const included = drafts.filter(([k, body]) => body !== null || TABLE_NOTES.includes(k));
    const numbers = new Map(included.map(([k], n) => [k, n + 1]));
    const ref = (text: string) => text.replace(/\{([A-Z_]+)\}/g, (_, k: string) => String(numbers.get(k as NoteKey) ?? "—"));
    const texts = new Map(i.texts.map((t) => [t.noteKey, t]));
    const notes: Note[] = included.map(([key, raw]) => {
        const table = TABLE_NOTES.includes(key);
        const model = raw === null ? null : ref(raw);
        const saved = table ? undefined : texts.get(key);
        const body = saved ? saved.body : model;
        return {
            key, number: numbers.get(key)!, title: NOTE_TITLE[key], table, body, model,
            edited: !!saved, outdated: !!saved && saved.templateVersion !== NOTES_MODEL.version,
            missing: body ? missingIn(body) : [],
        };
    });
    const issues: NotesIssue[] = [];
    const pending = notes.filter((n) => n.missing.length > 0);
    if (pending.length)
        issues.push({ level: "WARN", code: "NOTES_MISSING", message: `Notas con información faltante (${pending.map((n) => n.number).join(", ")}): completalas antes de emitir.` });
    const old = notes.filter((n) => n.outdated);
    if (old.length)
        issues.push({ level: "WARN", code: "NOTE_OUTDATED", message: `Notas ajustadas sobre otra versión del modelo (${old.map((n) => n.number).join(", ")}): revisá el texto contra el modelo ${NOTES_MODEL.code} v${NOTES_MODEL.version}.` });
    const orphan = i.texts.filter((t) => isNoteKey(t.noteKey) && !numbers.has(t.noteKey));
    if (orphan.length)
        issues.push({ level: "WARN", code: "NOTE_NOT_APPLICABLE", message: `Hay texto ajustado de notas que este ejercicio no muestra (${orphan.map((t) => NOTE_TITLE[t.noteKey as NoteKey]).join("; ")}).` });
    return { model: NOTES_MODEL, notes, issues };
}

export function serializeNotes(r: NotesResult) {
    return { model: r.model, notes: r.notes, issues: r.issues };
}
export type NotesView = ReturnType<typeof serializeNotes>;

/** Validación del texto ajustado de una nota: reemplazo completo, o null para volver al modelo. */
export const NOTE_BODY_MAX = 20000;
export function noteBodyInput(raw: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
    if (raw === null) return { ok: true, value: null };
    if (typeof raw !== "string") return { ok: false, error: "El texto de la nota es inválido." };
    const t = raw.replace(/\r\n?/g, "\n").trim();
    if (!t) return { ok: false, error: "La nota no puede quedar vacía: para volver al modelo usá «Restaurar modelo»." };
    if (Array.from(t).length > NOTE_BODY_MAX) return { ok: false, error: `La nota supera los ${num(D(NOTE_BODY_MAX), 0)} caracteres.` };
    for (const ch of t) {
        const c = ch.charCodeAt(0);
        if ((c < 0x20 && c !== 0x0a) || c === 0x7f) return { ok: false, error: "La nota tiene caracteres de control." };
    }
    return { ok: true, value: t };
}
