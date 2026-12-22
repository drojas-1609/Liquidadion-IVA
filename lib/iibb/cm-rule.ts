import { isJurisdictionCode } from "./jurisdictions";

export type Rule = { jurisdiction: string | null; article: number | null };
export const emptyRule: Rule = { jurisdiction: null, article: null };

export function parseRule(input: unknown) {
    if (!input || typeof input !== "object") return null;
    const { target, jurisdiction, article } = input as Record<string, unknown>;
    if (typeof target !== "string" || !/^(pv:(0|[1-9]\d{0,4})|inv:[a-zA-Z0-9_-]{1,128})$/.test(target)) return null;
    if (jurisdiction !== null && !isJurisdictionCode(jurisdiction)) return null;
    if (article !== null && (typeof article !== "number" || !Number.isInteger(article) || article < 2 || article > 14)) return null;
    return { target, jurisdiction, article };
}

export function regime(article: number | null) {
    return article === null ? "Pendiente" : article >= 6 && article <= 13 ? "Especial" : "General";
}

export function resolveCm(manual: Rule, pos: Rule, province: string | null, seat: string | null, habitual?: string | null, habitualArticle?:number|null) {
    const article=manual.article ?? pos.article ?? habitualArticle ?? null;
    // Art. 10: el PDV sólo sugiere la prestación. No inferirla del domicilio fiscal.
    if(article===10){
        province=null;
        seat=null;
    }
    return {
        jurisdiction: manual.jurisdiction ?? pos.jurisdiction ?? habitual ?? province ?? seat,
        source: manual.jurisdiction ? "Manual" : pos.jurisdiction ? "Punto de venta" : habitual ? "PDV habitual" : province ? "Ficha" : seat ? "Sede sugerida" : "Pendiente",
        article,
    };
}
