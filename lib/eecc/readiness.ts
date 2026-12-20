import { missingAttributes, validateAttributes } from "./attributes";
import type { EeccAttributes } from "./catalog";
import { JURISDICTION_NORMS_V1, type Jurisdiction } from "./jurisdictions-v1";

/**
 * «INFORMACIÓN FALTANTE» de la etapa E1: lo que falta cargar para armar los
 * EECC de un ejercicio (especificación v1.2, principio P1 y sección 2). Cada
 * faltante bloquea el definitivo; el borrador puede salir con la marca.
 *
 * Lógica pura: recibe los datos ya leídos de la base.
 */

export interface ReadinessInput {
    corporate: {
        legalForm: string | null; legalName: string | null; legalAddress: string | null; legalLocality: string | null; legalProvince: string | null;
        mainActivity: string | null; statuteRegisteredOn: string | null; registryReference: string | null;
        noAmendments: boolean; lastAmendmentOn: string | null; duration: string | null; controlBody: string | null;
        jurisdiction: Jurisdiction | null; fiscalCloseDay: number | null; fiscalCloseMonth: number | null;
        nonProfit?: boolean;
    } | null;
    cuit: string | null;
    partners: { sharePercent: string | null }[];
    officers: { signsStatements: boolean }[];
    capitalEvents: number;
    fiscalYear: { endDate: string; number: number | null; entitySize: string | null } | null;
    activeAuditors: number;
    /** Cuentas imputables con saldo o movimientos en el ejercicio. */
    accounts: { code: string; name: string; attributes: EeccAttributes }[];
}

export interface MissingItem { area: "ENTITY" | "PARTNERS" | "FISCAL_YEAR" | "NORMS" | "AUDITOR" | "CHART"; message: string }

const CORPORATE_REQUIRED: [keyof NonNullable<ReadinessInput["corporate"]>, string][] = [
    ["legalForm", "tipo societario"], ["legalName", "denominación según estatuto"], ["legalAddress", "domicilio legal"],
    ["legalLocality", "localidad del domicilio legal"], ["legalProvince", "provincia del domicilio legal"], ["mainActivity", "actividad principal"],
    ["statuteRegisteredOn", "fecha de inscripción del estatuto"], ["registryReference", "identificación de registro"],
    ["duration", "duración de la sociedad"], ["controlBody", "organismo de control"], ["jurisdiction", "jurisdicción del Consejo Profesional"],
];

export function eeccReadiness(i: ReadinessInput): MissingItem[] {
    const out: MissingItem[] = [];
    const c = i.corporate;
    const isBlank = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
    if (isBlank(i.cuit)) out.push({ area: "ENTITY", message: "CUIT de la sociedad" });
    if (!c) {
        out.push({ area: "ENTITY", message: "datos societarios (no se cargó ninguno)" });
    } else {
        for (const [k, label] of CORPORATE_REQUIRED) if (c[k] === null || String(c[k]).trim() === "") out.push({ area: "ENTITY", message: label });
        if (!c.noAmendments && isBlank(c.lastAmendmentOn)) out.push({ area: "ENTITY", message: "fecha de la última modificación del estatuto (o marcar que no tiene)" });
        if (c.fiscalCloseDay === null || c.fiscalCloseMonth === null) out.push({ area: "ENTITY", message: "fecha de cierre del ejercicio según estatuto" });
        if (c.jurisdiction) {
            const norm = JURISDICTION_NORMS_V1[c.jurisdiction];
            if (norm.status !== "CONFIRMED") for (const m of norm.missing) out.push({ area: "NORMS", message: `${norm.name}: ${m}` });
        }
    }
    // Una entidad sin fines de lucro no tiene socios con participación ni capital suscripto (asociados y patrimonio social).
    const esfl = c?.nonProfit ?? false;
    if (esfl) { /* sin socios ni capital que controlar */ }
    else if (i.partners.length === 0) out.push({ area: "PARTNERS", message: "socios o accionistas" });
    else {
        const blank = (p: { sharePercent: unknown }) => p.sharePercent === null || String(p.sharePercent).trim() === "";
        const shares = i.partners.map((p) => (blank(p) ? NaN : Number(String(p.sharePercent).replace(",", "."))));
        if (i.partners.some(blank)) out.push({ area: "PARTNERS", message: "participación de cada socio" });
        // Lo guardado siempre es un número (validatePartner); esto cubre datos cargados por otra vía.
        else if (shares.some((x) => !Number.isFinite(x))) out.push({ area: "PARTNERS", message: "participación de cada socio (hay un valor que no es un número)" });
        // Cada participación entre 0 y 100 %: un total de 100 no alcanza (-50 y 150 también suman 100).
        else if (shares.some((x) => x <= 0 || x > 100)) out.push({ area: "PARTNERS", message: "participación de cada socio (mayor que 0 y hasta 100 %)" });
        else {
            // Se suma primero y se redondea el total (a 6 decimales, por la coma flotante); el mensaje muestra la suma tal cual.
            const total = Math.round(shares.reduce((s, x) => s + x, 0) * 1e6) / 1e6;
            if (total !== 100) out.push({ area: "PARTNERS", message: `las participaciones suman ${total.toLocaleString("es-AR", { maximumFractionDigits: 6 })} % (deben sumar 100 %)` });
        }
    }
    if (!esfl && i.capitalEvents === 0) out.push({ area: "PARTNERS", message: "composición del capital (suscripción e integración)" });
    if (!i.officers.some((o) => o.signsStatements)) out.push({ area: "PARTNERS", message: "quién firma los EECC por la administración" });
    if (!i.fiscalYear) out.push({ area: "FISCAL_YEAR", message: "ejercicio contable" });
    else {
        if (i.fiscalYear.number === null) out.push({ area: "FISCAL_YEAR", message: "número de ejercicio económico" });
        if (isBlank(i.fiscalYear.entitySize)) out.push({ area: "FISCAL_YEAR", message: "clasificación del ente (EP / EM) con su fundamento" });
        if (c && c.fiscalCloseDay !== null && c.fiscalCloseMonth !== null) {
            const [, m, d] = i.fiscalYear.endDate.split("-").map(Number);
            if (m !== c.fiscalCloseMonth || d !== c.fiscalCloseDay) {
                out.push({ area: "FISCAL_YEAR", message: `el ejercicio cierra el ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")} y el estatuto fija el ${String(c.fiscalCloseDay).padStart(2, "0")}/${String(c.fiscalCloseMonth).padStart(2, "0")}: revisar si es irregular` });
            }
        }
    }
    if (i.activeAuditors === 0) out.push({ area: "AUDITOR", message: "contador del estudio que firma el informe (Configuración)" });
    const nonProfit = esfl;
    for (const a of i.accounts) {
        // Un rubro o renglón de otro modelo (p. ej., la entidad cambió de tipo) también bloquea.
        const check = validateAttributes(a.attributes, { nonProfit });
        const miss = check.ok ? missingAttributes(a.attributes, nonProfit) : [check.error];
        if (miss.length) out.push({ area: "CHART", message: `cuenta ${a.code} ${a.name}: ${miss.join(", ")}` });
    }
    // E6a: los datos y el plan de cuentas ya admiten el modelo CENCyA 28; los estados de ese modelo llegan en la E6b.
    if (nonProfit) out.push({ area: "NORMS", message: "modelo CENCyA 28 (entidades sin fines de lucro): la app ya arma los estados y anexos en pantalla, pero todavía no el PDF, la memoria ni el informe" });
    return out;
}
