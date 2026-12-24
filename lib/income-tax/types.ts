/** Ganancias de personas humanas: categorías de la ley (t.o. 2019) y lo que decide el estudio para cada año. */
export const CATEGORY_LABEL = { 1: "Primera · alquileres", 2: "Segunda · capitales", 3: "Tercera · comercio o empresa", 4: "Cuarta · profesión u oficio" } as const;
export type Category = keyof typeof CATEGORY_LABEL;
export const CATEGORIES = [1, 2, 3, 4] as const satisfies readonly Category[];

/** Art. 24: primera y tercera, por lo devengado; segunda y cuarta, por lo percibido. */
export const isCashBasis = (c: Category) => c === 2 || c === 4;

export const ADJUSTMENT_LABEL = {
    PRIOR_YEAR: "Facturado otro año, corresponde a éste (suma)",
    OTHER_YEAR: "Facturado este año, corresponde a otro (resta)",
    AMORTIZATION: "Amortización de bienes de uso (suma)",
    UNBILLED: "Sin comprobante en la app (suma)",
    DISCOUNT: "Otro ajuste que resta",
} as const;
export type AdjustmentReason = keyof typeof ADJUSTMENT_LABEL;
export const SUBTRACTS: readonly AdjustmentReason[] = ["OTHER_YEAR", "DISCOUNT"];

export interface Adjustment { side: "INCOME" | "EXPENSE"; category: Category; reason: AdjustmentReason; amount: string; note: string }
export interface YearData {
    /** Código de actividad → categoría. NONE: ventas sin actividad. */
    activities: Record<string, Category>;
    /** Categoría de los gastos sin decisión propia. */
    defaultExpense: Category | null;
    /** Proveedor → categoría; 0: no computable. */
    suppliers: Record<string, Category | 0>;
    adjustments: Adjustment[];
}
export const NONE = "-";
export const EMPTY_YEAR: YearData = { activities: {}, defaultExpense: null, suppliers: {}, adjustments: [] };

export const isHumanCuit = (cuit: string) => /^2[0-7]\d{9}$/.test(cuit.replace(/\D/g, ""));

type Result = { ok: true; value: YearData } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCategory = (v: unknown): v is Category => CATEGORIES.includes(v as Category);

export function parseYearData(body: unknown): Result {
    if (!isObject(body) || !isObject(body.activities) || !isObject(body.suppliers) || !Array.isArray(body.adjustments)) return bad("Datos inválidos.");
    const activities = Object.entries(body.activities), suppliers = Object.entries(body.suppliers);
    if (activities.length > 200 || suppliers.length > 5000 || body.adjustments.length > 200) return bad("Hay demasiados datos.");
    if (!activities.every(([k, v]) => /^(-|\d{1,12})$/.test(k) && isCategory(v))) return bad("Revisá la categoría de las actividades.");
    if (!suppliers.every(([k, v]) => /^(-|\d{1,3}\|\w{1,20})$/.test(k) && (v === 0 || isCategory(v)))) return bad("Revisá la categoría de los proveedores.");
    if (body.defaultExpense !== null && !isCategory(body.defaultExpense)) return bad("Revisá la categoría general de los gastos.");
    const adjustments: Adjustment[] = [];
    for (const a of body.adjustments as unknown[]) {
        if (!isObject(a) || (a.side !== "INCOME" && a.side !== "EXPENSE") || !isCategory(a.category) || typeof a.reason !== "string" || !Object.hasOwn(ADJUSTMENT_LABEL, a.reason)) return bad("Completá la categoría y el motivo de cada ajuste.");
        if (typeof a.amount !== "string" || !/^\d{1,16}(\.\d{1,2})?$/.test(a.amount) || Number(a.amount) === 0) return bad("Cada ajuste lleva un importe mayor que cero: el motivo ya dice si suma o resta.");
        if (a.reason === "AMORTIZATION" && a.side !== "EXPENSE") return bad("La amortización es un gasto.");
        if (typeof a.note !== "string" || a.note.length > 300) return bad("La nota del ajuste admite hasta 300 caracteres.");
        adjustments.push({ side: a.side, category: a.category, reason: a.reason as AdjustmentReason, amount: a.amount, note: a.note.trim() });
    }
    return { ok: true, value: { activities: Object.fromEntries(activities) as YearData["activities"], defaultExpense: body.defaultExpense as Category | null, suppliers: Object.fromEntries(suppliers) as YearData["suppliers"], adjustments } };
}
