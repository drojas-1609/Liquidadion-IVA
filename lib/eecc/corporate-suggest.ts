/**
 * Propuesta para completar «Datos de la sociedad» (pedido del estudio, 14/12/2026):
 *  1) lo que ya está en la ficha del cliente (nombre, domicilio, actividades de
 *     ARCA, cierre del ejercicio cargado);
 *  2) lo que falte, del PDF de los EECC anteriores subido para el comparativo
 *     (cuando los hizo otro estudio), sólo si el CUIT del PDF es el del cliente;
 *  3) el resto, a mano (p. ej. si es la primera vez que presenta EECC).
 * Sólo se proponen campos VACÍOS; nada se guarda sin que el contador lo revise.
 */
import type { EntityReading } from "./entity-pdf";
import type { LegalForm } from "./entity";

export type SuggestSource = "PROFILE" | "PDF";
export interface CorporateSuggestion { field: string; value: string | boolean | number; source: SuggestSource }
export interface SuggestInput {
    current: Record<string, unknown> | null;
    client: { name: string; cuit: string; address: string | null };
    /** Actividades ARCA de la ficha, en el orden en que se cargaron (la constancia lista primero la principal). */
    arcaActivities: { code: string; description: string }[];
    /** Cierre del ejercicio más reciente cargado (AAAA-MM-DD). */
    lastFyEnd: string | null;
    pdf: { reading: EntityReading; sourceName: string } | null;
}

const digits = (s: string) => s.replace(/\D/g, "");

/** Tipo societario a partir de la denominación (sólo los inequívocos). */
export function legalFormFromName(name: string): LegalForm | null {
    const n = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
    if (/\bS\.?\s?A\.?\s?S\.?(\s|$)/.test(n)) return "SAS";
    if (/\bS\.?\s?R\.?\s?L\.?(\s|$)/.test(n)) return "SRL";
    if (/\bS\.?\s?A\.?\s?U\.?(\s|$)/.test(n)) return "SAU";
    if (/\bS\.?\s?A\.?(\s|$)/.test(n)) return "SA";
    if (/\bASOCIACION CIVIL\b/.test(n)) return "CIVIL_ASSOCIATION";
    if (/\bFUNDACION\b/.test(n)) return "FOUNDATION";
    return null;
}

export function suggestCorporate(input: SuggestInput): { suggestions: CorporateSuggestion[]; warnings: string[] } {
    const cur = input.current ?? {};
    const isEmpty = (f: string) => cur[f] === null || cur[f] === undefined || cur[f] === "";
    const out: CorporateSuggestion[] = [];
    const taken = new Set<string>();
    const add = (field: string, value: string | boolean | number | null | undefined, source: SuggestSource) => {
        if (value === null || value === undefined || value === "" || taken.has(field) || !isEmpty(field)) return;
        taken.add(field); out.push({ field, value, source });
    };
    const warnings: string[] = [];

    // 1) Ficha del cliente.
    const name = input.client.name.trim();
    add("legalName", name, "PROFILE");
    add("legalForm", legalFormFromName(name), "PROFILE");
    add("legalAddress", input.client.address?.trim() || null, "PROFILE");
    const [main, ...rest] = input.arcaActivities;
    if (main) add("mainActivity", `${main.description} (${main.code})`.slice(0, 300), "PROFILE");
    if (rest.length) add("secondaryActivities", rest.map((a) => `${a.description} (${a.code})`).join("; ").slice(0, 600), "PROFILE");
    if (input.lastFyEnd && isEmpty("fiscalCloseDay") && isEmpty("fiscalCloseMonth")) {
        add("fiscalCloseDay", Number(input.lastFyEnd.slice(8, 10)), "PROFILE");
        add("fiscalCloseMonth", String(Number(input.lastFyEnd.slice(5, 7))), "PROFILE");
    }

    // 2) PDF de los EECC anteriores.
    const pdf = input.pdf?.reading;
    if (pdf) {
        if (pdf.cuit && digits(pdf.cuit) !== digits(input.client.cuit)) {
            warnings.push(`El PDF «${input.pdf!.sourceName}» es de otro CUIT: no se toman sus datos de la sociedad.`);
        } else {
            if (!pdf.cuit) warnings.push(`No se encontró el CUIT en «${input.pdf!.sourceName}»: verificá que los datos sean de esta sociedad.`);
            add("legalName", pdf.legalName, "PDF");
            if (pdf.legalName) add("legalForm", legalFormFromName(pdf.legalName), "PDF");
            add("legalAddress", pdf.legalAddress, "PDF");
            add("legalLocality", pdf.legalLocality, "PDF");
            add("legalProvince", pdf.legalProvince, "PDF");
            add("mainActivity", pdf.mainActivity, "PDF");
            add("secondaryActivities", pdf.secondaryActivities, "PDF");
            add("statuteRegisteredOn", pdf.statuteRegisteredOn, "PDF");
            add("registryReference", pdf.registryReference, "PDF");
            add("registryCorrelative", pdf.registryCorrelative, "PDF");
            add("duration", pdf.duration, "PDF");
            add("controlBody", pdf.controlBody, "PDF");
            if (cur.noAmendments !== true && isEmpty("lastAmendmentOn") && isEmpty("lastAmendmentReference")) {
                if (pdf.noAmendments) add("noAmendments", true, "PDF");
                else add("lastAmendmentOn", pdf.lastAmendmentOn, "PDF");
            }
        }
    }
    return { suggestions: out, warnings };
}
