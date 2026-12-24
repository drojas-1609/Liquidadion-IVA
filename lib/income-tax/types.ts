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
/** Simplificada: Ley 27.799. El impuesto es el mismo; cambia la forma de presentarlo. */
export const MODALITY_LABEL = { GENERAL: "Régimen general", SIMPLIFIED: "Declaración simplificada" } as const;
export type Modality = keyof typeof MODALITY_LABEL;

export const RELATIVE_LABEL = { SPOUSE: "Cónyuge o conviviente", CHILD: "Hijo o hija menor de 18", DISABLED_CHILD: "Hijo o hija con incapacidad para trabajar" } as const;
export interface Relative { kind: keyof typeof RELATIVE_LABEL; months: number; share: 50 | 100 }

/** Arts. 85 y afines: lo que se pagó en el año. El tope lo aplica el cálculo. */
export const DEDUCTION_LABEL = {
    SELF_EMPLOYED: "Aportes de autónomos",
    PENSION_FUND: "Aportes a cajas de profesionales, provinciales o municipales",
    HEALTH_FUND: "Aportes obligatorios a obra social",
    LIFE_INSURANCE: "Seguro de vida",
    RETIREMENT_INSURANCE: "Seguro de retiro privado",
    MORTGAGE: "Intereses del crédito hipotecario de la vivienda",
    RENT: "Alquiler de la vivienda (sólo si no tiene ningún inmueble)",
    EDUCATION: "Educación de hijos hasta 24 años",
    DOMESTIC: "Personal de casas particulares",
    OTHER: "Otras del art. 85 (importe ya computable)",
    HEALTH_PLAN: "Cuota de medicina prepaga",
    MEDICAL_FEES: "Honorarios médicos facturados y sin reintegro",
    DONATIONS: "Donaciones a entidades reconocidas",
} as const;
export type DeductionKey = keyof typeof DEDUCTION_LABEL;

export const CREDIT_LABEL = {
    BANK_TAX: "Impuesto a los débitos y créditos (parte computable)",
    WITHHOLDING: "Retenciones de Ganancias",
    PERCEPTION: "Percepciones de Ganancias",
    ADVANCE: "Anticipos pagados",
    PRIOR_BALANCE: "Saldo a favor del año anterior",
} as const;
export type CreditKey = keyof typeof CREDIT_LABEL;

export interface YearData {
    modality: Modality | null;
    family: Relative[];
    /** Deducción especial, art. 30 inc. c) ap. 1. La cuarta categoría no necesita personalWork. */
    special: { personalWork: boolean; newProfessional: boolean; contributionsPaid: boolean };
    deductions: Partial<Record<DeductionKey, string>>;
    credits: Partial<Record<CreditKey, string>>;
    /** Código de actividad → categoría. NONE: ventas sin actividad. */
    activities: Record<string, Category>;
    /** Categoría de los gastos sin decisión propia. */
    defaultExpense: Category | null;
    /** Proveedor → categoría; 0: no computable. */
    suppliers: Record<string, Category | 0>;
    adjustments: Adjustment[];
}
export const NONE = "-";
export const EMPTY_YEAR: YearData = { modality: null, family: [], special: { personalWork: false, newProfessional: false, contributionsPaid: false }, deductions: {}, credits: {}, activities: {}, defaultExpense: null, suppliers: {}, adjustments: [] };

export const isHumanCuit = (cuit: string) => /^2[0-7]\d{9}$/.test(cuit.replace(/\D/g, ""));

type Result = { ok: true; value: YearData } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCategory = (v: unknown): v is Category => CATEGORIES.includes(v as Category);
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
const amounts = (v: unknown, labels: object) => isObject(v) && Object.entries(v).every(([k, a]) => Object.hasOwn(labels, k) && typeof a === "string" && AMOUNT.test(a) && Number(a) > 0);

/** Los años guardados antes de la etapa 2 no traen modalidad, familia, deducciones ni pagos a cuenta. */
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
        if (typeof a.amount !== "string" || !AMOUNT.test(a.amount) || Number(a.amount) === 0) return bad("Cada ajuste lleva un importe mayor que cero: el motivo ya dice si suma o resta.");
        if (a.reason === "AMORTIZATION" && a.side !== "EXPENSE") return bad("La amortización es un gasto.");
        if (typeof a.note !== "string" || a.note.length > 300) return bad("La nota del ajuste admite hasta 300 caracteres.");
        adjustments.push({ side: a.side, category: a.category, reason: a.reason as AdjustmentReason, amount: a.amount, note: a.note.trim() });
    }
    const { modality = null, family = [], special = EMPTY_YEAR.special, deductions = {}, credits = {} } = body;
    if (modality !== null && !(typeof modality === "string" && Object.hasOwn(MODALITY_LABEL, modality))) return bad("Elegí la forma de presentación.");
    if (!Array.isArray(family) || family.length > 30) return bad("Revisá las cargas de familia.");
    const relatives: Relative[] = [];
    for (const r of family as unknown[]) {
        if (!isObject(r) || typeof r.kind !== "string" || !Object.hasOwn(RELATIVE_LABEL, r.kind) || !Number.isInteger(r.months) || Number(r.months) < 1 || Number(r.months) > 12 || (r.share !== 50 && r.share !== 100)) return bad("Cada carga de familia lleva de 1 a 12 meses y se computa al 50 % o al 100 %.");
        if (r.kind === "SPOUSE" && r.share !== 100) return bad("El cónyuge se computa al 100 %.");
        relatives.push({ kind: r.kind as Relative["kind"], months: Number(r.months), share: r.share });
    }
    if (relatives.reduce((n, r) => n + (r.kind === "SPOUSE" ? r.months : 0), 0) > 12) return bad("El cónyuge no puede sumar más de 12 meses en el año.");
    if (!isObject(special) || ![special.personalWork, special.newProfessional, special.contributionsPaid].every((v) => typeof v === "boolean")) return bad("Revisá los datos de la deducción especial.");
    if (!amounts(deductions, DEDUCTION_LABEL)) return bad("Cada deducción lleva un importe mayor que cero.");
    if (!amounts(credits, CREDIT_LABEL)) return bad("Cada pago a cuenta lleva un importe mayor que cero.");
    return { ok: true, value: {
        modality: modality as Modality | null, family: relatives,
        special: { personalWork: special.personalWork as boolean, newProfessional: special.newProfessional as boolean, contributionsPaid: special.contributionsPaid as boolean },
        deductions: { ...deductions as YearData["deductions"] }, credits: { ...credits as YearData["credits"] }, activities: Object.fromEntries(activities) as YearData["activities"], defaultExpense: body.defaultExpense as Category | null, suppliers: Object.fromEntries(suppliers) as YearData["suppliers"], adjustments } };
}
