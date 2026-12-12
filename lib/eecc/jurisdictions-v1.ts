/**
 * Normativa por jurisdicción — VERSIÓN 1 (11/12/2026). Parámetro versionado:
 * si una norma cambia se agrega `jurisdictions-v2.ts`, no se edita esta
 * versión (los EECC emitidos conservan la versión que usaron).
 *
 * Fuente: «Especificación funcional — Módulo contable, cierre de ejercicio y
 * emisión de EECC» v1.2 (24/11/2026), sección 1.1, con el estado de
 * verificación que registró el estudio en las fuentes oficiales de cada
 * Consejo. Santa Cruz: además, la parte resolutiva de la Res. CPCESC 697/2024
 * (arts. 1 y 2) en la documentación del área de Auditoría.
 *
 * Regla (especificación 1.1): si la jurisdicción no tiene la resolución de
 * adopción confirmada (número, vigencia y texto oficial), no se emite el
 * definitivo para esa sociedad.
 */

export const JURISDICTIONS = ["SANTA_CRUZ", "CABA", "TIERRA_DEL_FUEGO", "SAN_LUIS"] as const;
export type Jurisdiction = (typeof JURISDICTIONS)[number];

export interface JurisdictionNorm {
    code: Jurisdiction;
    name: string;
    /** Consejo Profesional donde se legaliza. */
    council: string;
    councilShort: string;
    /** Norma contable adoptada (texto para la Nota 1.1). `null` = sin confirmar. */
    adoptedStandard: string;
    adoptionResolution: string | null;
    /** Primer día de los ejercicios alcanzados (ejercicios INICIADOS desde esa fecha). */
    mandatoryForYearsStartingOn: string;
    interimPeriodsOfFirstYear: "INCLUDED" | "EXCLUDED";
    earlyApplication: string;
    /** CONFIRMED = número, vigencia y texto oficial verificados. */
    status: "CONFIRMED" | "INCOMPLETE";
    /** Lo que falta para confirmarla (INFORMACIÓN FALTANTE). */
    missing: string[];
    notes: string[];
}

export const JURISDICTION_NORMS_V1: Readonly<Record<Jurisdiction, JurisdictionNorm>> = {
    SANTA_CRUZ: {
        code: "SANTA_CRUZ", name: "Santa Cruz", council: "Consejo Profesional de Ciencias Económicas de la Provincia de Santa Cruz", councilShort: "C.P.C.E.S.C.",
        adoptedStandard: "Resolución Técnica N° 54 (T.O. RT N° 59) de la FACPCE, excepto el Capítulo 10 (Actividad agropecuaria)",
        adoptionResolution: "Resolución CPCESC N° 697/2024",
        mandatoryForYearsStartingOn: "2025-01-01", interimPeriodsOfFirstYear: "INCLUDED",
        earlyApplication: "Admitida para cualquier ejercicio anterior, a partir de la fecha de la resolución (art. 2).",
        status: "CONFIRMED", missing: [], notes: ["Deroga la Res. 679/2024 (art. 3)."],
    },
    CABA: {
        code: "CABA", name: "Ciudad Autónoma de Buenos Aires", council: "Consejo Profesional de Ciencias Económicas de la Ciudad Autónoma de Buenos Aires", councilShort: "C.P.C.E.C.A.B.A.",
        adoptedStandard: "Resolución Técnica N° 54 de la FACPCE",
        adoptionResolution: "Resolución P. N° 460/2024 (elevada al Consejo Directivo el 21/08/2024, Acta 1302)",
        mandatoryForYearsStartingOn: "2025-01-01", interimPeriodsOfFirstYear: "EXCLUDED",
        earlyApplication: "Admitida para ejercicios finalizados desde el 30/09/2024 inclusive.",
        status: "CONFIRMED", missing: [], notes: [],
    },
    TIERRA_DEL_FUEGO: {
        code: "TIERRA_DEL_FUEGO", name: "Tierra del Fuego", council: "Consejo Profesional de Ciencias Económicas de Tierra del Fuego", councilShort: "C.P.C.E.T.F.",
        adoptedStandard: "Resolución Técnica N° 59 (T.O. RT N° 54) de la FACPCE",
        adoptionResolution: "Resolución del Consejo Superior N° 085/2024 (Ushuaia, 13/08/2024), ad referéndum de la asamblea extraordinaria",
        mandatoryForYearsStartingOn: "2025-01-01", interimPeriodsOfFirstYear: "EXCLUDED",
        earlyApplication: "Admitida para ejercicios iniciados desde el 01/01/2023.",
        status: "CONFIRMED", missing: [],
        notes: [
            "Reemplaza la vigencia del 01/07/2024 que fijaba la Res. CS 083/23.",
            "Res. JG FACPCE 660/26, adoptada por el CPCETF (16/2026): dispensa transitoria de presentación para la primera aplicación. Leer su alcance antes de usarla.",
        ],
    },
    SAN_LUIS: {
        code: "SAN_LUIS", name: "San Luis", council: "Consejo Profesional de Ciencias Económicas de la Provincia de San Luis", councilShort: "C.P.C.E.P.S.L.",
        adoptedStandard: "Resolución Técnica N° 54 (T.O. RT N° 56) de la FACPCE",
        adoptionResolution: null,
        mandatoryForYearsStartingOn: "2025-01-01", interimPeriodsOfFirstYear: "INCLUDED",
        earlyApplication: "No admitida.",
        status: "INCOMPLETE", missing: ["número y fecha de la resolución de adopción del CPCEPSL (para la Nota 1.1)"],
        notes: ["Vigencia verificada por el estudio en la Secretaría Técnica del CPCEPSL."],
    },
};

export const JURISDICTION_LABEL: Record<Jurisdiction, string> = Object.fromEntries(JURISDICTIONS.map((j) => [j, JURISDICTION_NORMS_V1[j].name])) as Record<Jurisdiction, string>;
