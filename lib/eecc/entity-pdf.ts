/**
 * Datos de la sociedad leídos del PDF de los EECC del ejercicio anterior
 * (carátula y «Datos de la entidad»). Lógica pura sobre las filas del PDF.
 *
 * Pedido del estudio (14/12/2026): si el EECC anterior lo hizo otro estudio y
 * se sube para el comparativo, los datos de la sociedad que falten se proponen
 * desde ese PDF. Es una PROPUESTA: el contador la revisa y la guarda (P1).
 *
 * Los rótulos cambian de un estudio a otro («Denominación del Ente», «de la
 * Empresa», «de la entidad»…), el valor puede venir en la misma fila o en la
 * siguiente y las fechas, en números o en palabras («24 de mayo de 2019»).
 * Lo que no se reconoce queda vacío: se carga a mano.
 */
import type { PdfRow } from "../bank-statements/pdf-rows";

export interface EntityReading {
    legalName: string | null;
    cuit: string | null;
    legalAddress: string | null;
    legalLocality: string | null;
    legalProvince: string | null;
    mainActivity: string | null;
    secondaryActivities: string | null;
    statuteRegisteredOn: string | null;
    registryReference: string | null;
    registryCorrelative: string | null;
    lastAmendmentOn: string | null;
    noAmendments: boolean | null;
    duration: string | null;
    controlBody: string | null;
    /** N° del ejercicio económico de ESE EECC (el anterior). */
    fyNumber: number | null;
}

export const PROVINCES = [
    "Buenos Aires", "Ciudad Autónoma de Buenos Aires", "CABA", "Catamarca", "Chaco", "Chubut", "Córdoba", "Corrientes", "Entre Ríos", "Formosa", "Jujuy",
    "La Pampa", "La Rioja", "Mendoza", "Misiones", "Neuquén", "Río Negro", "Salta", "San Juan", "San Luis", "Santa Cruz", "Santa Fe",
    "Santiago del Estero", "Tierra del Fuego", "Tucumán",
];
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** Primera fecha del texto («24/05/2019», «24-5-19» o «24 de mayo de 2019») en AAAA-MM-DD. */
export function findDate(text: string): string | null {
    const ok = (y: number, m: number, d: number) => {
        if (y < 100) y += y >= 50 ? 1900 : 2000;
        const dt = new Date(Date.UTC(y, m - 1, d));
        return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
    };
    const n = text.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
    if (n) return ok(Number(n[3]), Number(n[2]), Number(n[1]));
    const w = fold(text).match(/\b(\d{1,2})\s*(?:º|°)?\s+de\s+([a-z]+)\s+(?:de|del)\s+(\d{4})\b/);
    if (w) { const m = MONTHS.indexOf(w[2] === "setiembre" ? "septiembre" : w[2]); if (m >= 0) return ok(Number(w[3]), m + 1, Number(w[1])); }
    return null;
}

const clean = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s:.\-–]+|[\s.;,–-]+$/g, "").trim();

type Pat = RegExp;
const LABELS: Record<string, Pat[]> = {
    legalName: [/^denominaci[oó]n(?:\s+(?:de\s+la\s+empresa|del\s+ente|de\s+la\s+entidad|social|de\s+la\s+sociedad))?\s*:\s*(.*)$/i],
    cuit: [/^c\.?\s*u\.?\s*i\.?\s*t\.?(?:\s*n\s*[°º.])?\s*:?\s*(.*)$/i],
    legalAddress: [/^domicilio\s+legal\s*:?\s*(.*)$/i],
    mainActivity: [/^actividad(?:es)?\s+principal(?:es)?\s*:?\s*(.*)$/i, /^actividad(?:es)?\s*:\s*(.*)$/i, /^objeto\s+social\s*:\s*(.*)$/i],
    duration: [/^(?:plazo\s+de\s+)?duraci[oó]n(?:\s+de\s+la\s+(?:entidad|sociedad))?\s*:?\s*(.*)$/i, /^fecha\s+de\s+vencimiento\s+del\s+(?:contrato|estatuto)[^:]*:\s*(.*)$/i],
    statuteRegisteredOn: [/fecha\s+de\s+inscripci[oó]n\s+en\s+el\s+registro[^:]*:\s*(.*)$/i, /inscripta?\s+en\s+(?:el\s+)?(?:rpc|registro\s+p[uú]blico(?:\s+de\s+comercio)?)\s*(?:el\s+)?(.*)$/i, /^inscripci[oó]n\s+(?:en\s+el\s+)?rpc\s+(.*)$/i, /^-?\s*del\s+estatuto\s*:\s*(.*)$/i],
    registryReference: [/identificaci[oó]n\s+de\s+registro[^:]*:\s*(.*)$/i],
    registryCorrelative: [/n\s*[°º.]?\s*correlativo[^:]*:\s*(.*)$/i],
    lastAmendment: [/^-?\s*de\s+la\s+[uú]ltima\s+modificaci[oó]n[^:]*:\s*(.*)$/i, /^modificaciones\s*:\s*(.*)$/i],
    controlBody: [/^organismo\s+de\s+control\s*:\s*(.*)$/i],
};
const ANY_LABEL = Object.values(LABELS).flat();
const looksLikeLabel = (t: string) => ANY_LABEL.some((p) => p.test(t)) || /^[^:]{2,60}:\s*$/.test(t);

/** Valores del rótulo, en orden: en la misma fila o, si quedó vacío, en la fila siguiente (si no es otro rótulo). */
function valuesOf(lines: readonly string[], key: string, nextLine = true): string[] {
    const found: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        for (const p of LABELS[key]) {
            const m = lines[i].match(p);
            if (!m) continue;
            const same = clean(m[1] ?? "");
            if (same !== "") { found.push(same); break; }
            const next = lines[i + 1];
            if (nextLine && next && !looksLikeLabel(next)) { found.push(clean(next)); break; }
        }
    }
    return found;
}
const valueOf = (lines: readonly string[], key: string, nextLine = true) => valuesOf(lines, key, nextLine)[0] ?? null;

/** Corta la denominación después del tipo societario (en carátulas a dos columnas se pega el texto vecino). */
const LEGAL_SUFFIX = /^(.*?\b(?:S\.?\s?A\.?\s?S\.?|S\.?\s?R\.?\s?L\.?|S\.?\s?A\.?\s?U\.?|S\.?\s?A\.?|S\.?\s?C\.?\s?S\.?))(?=\s|$)/i;
// Sin clean(): el punto final es parte de la sigla («S.R.L.»).
export const trimLegalName = (name: string) => (name.match(LEGAL_SUFFIX)?.[1] ?? name).replace(/\s+/g, " ").replace(/^[\s:–-]+|[\s,;:–-]+$/g, "").slice(0, 200);

const REGISTRY_RE = /\b(?:en\s+el\s+)?(tomo\s+[\wº°]+\s*[,;]?\s*(?:n[uú]mero|n\s*[°º.]|registro)?\s*[\w°º]*\s*[,;]?\s*(?:folios?\s*)[\d/\-y ]+)/i;

/** Lee las primeras páginas (carátula y datos de la entidad). */
export function readEntityFromPdf(rows: readonly PdfRow[], maxPages = 6): EntityReading {
    const lines = rows.filter((r) => r.page <= maxPages).map((r) => r.text.replace(/\s+/g, " ").trim()).filter(Boolean);
    const out: EntityReading = {
        legalName: null, cuit: null, legalAddress: null, legalLocality: null, legalProvince: null, mainActivity: null, secondaryActivities: null,
        statuteRegisteredOn: null, registryReference: null, registryCorrelative: null, lastAmendmentOn: null, noAmendments: null, duration: null, controlBody: null, fyNumber: null,
    };
    const name = valueOf(lines, "legalName");
    out.legalName = name ? trimLegalName(name) : null;
    const cuit = valueOf(lines, "cuit")?.match(/\d{2}-?\d{8}-?\d/);
    out.cuit = cuit ? cuit[0].replace(/-/g, "") : null;

    // El domicilio aparece varias veces (carátula, datos de la entidad): el más completo.
    const address = valuesOf(lines, "legalAddress").sort((a, b) => b.split(",").length - a.split(",").length)[0] ?? null;
    if (address) {
        const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
        const prov = parts.length >= 2 ? PROVINCES.find((p) => fold(p) === fold(parts[parts.length - 1]).replace(/^(?:provincia\s+de\s+)/, "")) : undefined;
        if (prov && parts.length >= 3) { out.legalProvince = prov; out.legalLocality = parts[parts.length - 2]; out.legalAddress = parts.slice(0, -2).join(", "); }
        else if (prov) { out.legalProvince = prov; out.legalAddress = parts[0]; }
        else out.legalAddress = address;
    }

    const act = valueOf(lines, "mainActivity");
    if (act) {
        const parts = act.split(/\s+\/\s+|;\s*/).map(clean).filter(Boolean);
        out.mainActivity = parts[0]?.slice(0, 300) ?? null;
        out.secondaryActivities = parts.length > 1 ? parts.slice(1).join("; ").slice(0, 600) : null;
    }

    const dur = valueOf(lines, "duration");
    out.duration = dur ? dur.slice(0, 100) : null;

    for (const p of LABELS.statuteRegisteredOn) {
        for (const l of lines) {
            const m = l.match(p);
            const d = m ? findDate(m[1] ?? "") : null;
            if (d) { out.statuteRegisteredOn = d; break; }
        }
        if (out.statuteRegisteredOn) break;
    }

    const ref = valueOf(lines, "registryReference");
    const refMatch = (ref && REGISTRY_RE.exec(ref)) || lines.map((l) => REGISTRY_RE.exec(l)).find(Boolean);
    out.registryReference = refMatch ? clean(refMatch[1]).replace(/^(\w)/, (c) => c.toUpperCase()).slice(0, 200) : ref ? ref.slice(0, 200) : null;

    // Sólo en la misma fila: si quedó vacío, la fila siguiente es otra cosa.
    const corr = valueOf(lines, "registryCorrelative", false);
    out.registryCorrelative = corr && !/^-|ejercicio/i.test(corr) ? corr.slice(0, 100) : null;

    const amend = valueOf(lines, "lastAmendment");
    if (amend) {
        if (/\b(no\s+(posee|registra|tiene)|sin\s+modificaci|ninguna)\b/i.test(fold(amend))) out.noAmendments = true;
        else { const d = findDate(amend); if (d) out.lastAmendmentOn = d; }
    }

    const body = valueOf(lines, "controlBody");
    out.controlBody = body && !findDate(body) ? body.slice(0, 150) : null;

    for (const l of lines) {
        const m = fold(l).match(/ejercicio\s+economico\s+(?:regular\s+)?n\s*[°º.o]*\s*(\d{1,3})\b/);
        if (m) { out.fyNumber = Number(m[1]); break; }
    }
    return out;
}
