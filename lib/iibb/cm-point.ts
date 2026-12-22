import { isJurisdictionCode } from "./jurisdictions";

export type Point = { article?: number | null; pointOfSale: number; jurisdiction: string | null; since: number; until: number | null };
const month = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) &&
    v >= 190001 && v <= 999912 && v % 100 >= 1 && v % 100 <= 12;

export function parsePoint(raw: unknown): Point | null {
    if (!raw || typeof raw !== "object") return null;
    const { pointOfSale, jurisdiction, since, until, article } = raw as Record<string, unknown>;
    if (typeof pointOfSale !== "number" || !Number.isInteger(pointOfSale) || pointOfSale < 1 || pointOfSale > 99999 ||
        (jurisdiction !== null && !isJurisdictionCode(jurisdiction)) || !month(since) ||
        (until !== null && (!month(until) || until < since))) return null;
    if (article != null && (typeof article !== "number" || !Number.isInteger(article) || article < 2 || article > 14)) return null;
    return { pointOfSale, jurisdiction, since, until, ...(article != null ? {article} : {}) };
}

// Versiones en orden descendente. Una baja explícita impide reactivar una regla previa.
export function pointsAt(history: Point[], period: number) {
    return new Map([...rulesAt(history,period)].map(([p,r])=>[p,r.jurisdiction]));
}
export function rulesAt(history: Point[], period: number) {
    const result = new Map<number, Point>();
    for (const p of history) {
        if (p.since <= period && (p.until === null || period <= p.until) && !result.has(p.pointOfSale))
            result.set(p.pointOfSale, p);
    }
    return result;
}
