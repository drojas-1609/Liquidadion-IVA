import { cleanWithholdings, isWithholdings, type Withholding } from "./withholdings";
import { isCountry } from "./treaties";
import { isCapChoices, type CapChoices } from "./monotributo-cap-types";
import { isDate, parseSales, type AssetSale } from "./asset-sales-types";
import type { Movement, MovementKind } from "./company-types";
import { EMPTY_WEALTH, parseWealth, type YearWealth } from "./wealth-types";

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

/**
 * Rentas que no salen de las facturas de la app. scale: categoría que va a la escala; flat: alícuota propia
 * (arts. 94, tercer párrafo, y 95 a 99); foreign: fuente extranjera, se determina aparte (título VIII); ninguna: exenta, sólo se informa.
 */
export const INCOME_KINDS = {
    RENT: { label: "1ª · Alquileres gravados", scale: 1 },
    CAPITAL: { label: "2ª · Intereses de préstamos, regalías y otras rentas de capital", scale: 2 },
    DERIVATIVES: { label: "2ª · Futuros, opciones y otros derivados que no son de cobertura", scale: 2 },
    COMPANY_SHARE: { label: "3ª · Participación en una sociedad simple", scale: 3 },
    BUSINESS: { label: "3ª · Otra empresa o comercio propio", scale: 3 },
    DIRECTOR: { label: "4ª · Honorarios de director o síndico (S.A., S.A.S.)", scale: 4 },
    MANAGING_PARTNER: { label: "4ª · Retribución de socio administrador (S.R.L. y otras)", scale: 4 },
    PROFESSIONAL: { label: "4ª · Profesión u oficio", scale: 4 },
    SALARY: { label: "4ª · Sueldo en relación de dependencia", scale: 4 },
    PENSION: { label: "4ª · Jubilación o pensión", scale: 4 },
    DIVIDENDS: { label: "2ª · Dividendos y utilidades (7 %)", flat: 7 },
    INVESTMENT_5: { label: "2ª · Inversiones en pesos sin ajuste (5 %)", flat: 5 },
    INVESTMENT_15: { label: "2ª · Inversiones en moneda extranjera o con ajuste, y monedas digitales (15 %)", flat: 15 },
    SHARES: { label: "2ª · Venta de acciones o cuotas sociales sin exención (15 %)", flat: 15 },
    PROPERTY: { label: "2ª · Venta de inmuebles comprados desde 2018 (15 %)", flat: 15 },
    FOREIGN: { label: "Exterior · Dividendos, intereses, alquileres y otras (sin ventas de acciones, títulos ni inmuebles)", foreign: true },
    FOREIGN_SALES: { label: "Exterior · Venta de acciones, títulos, fondos y monedas digitales (15 %)", flat: 15 },
    FOREIGN_PROPERTY: { label: "Exterior · Venta de inmuebles comprados desde 2018 (15 %)", flat: 15 },
    MONOTRIBUTO: { label: "Exenta · Ingresos del monotributo sin factura en la app" },
    EXEMPT: { label: "Exenta o no computable · Otra" },
} as const satisfies Record<string, { label: string; scale?: Category; flat?: number; foreign?: true }>;
export type IncomeKind = keyof typeof INCOME_KINDS;
/** Art. 82 incs. a) a c): tienen su propia deducción especial. Sus descuentos son deducciones generales, no gastos. */
export const WAGES: readonly IncomeKind[] = ["SALARY", "PENSION"];
/** expenses: gastos, pérdida o, en sueldos y jubilaciones, los descuentos del recibo. country: sólo en rentas del exterior. */
export interface OtherIncome { kind: IncomeKind; amount: string; expenses: string; note: string; country?: string }
export const isForeignKind = (k: IncomeKind) => k.startsWith("FOREIGN");
/** Art. 98: una sola clase para compensar pérdidas, aunque tengan alícuotas distintas (art. 25, segundo párrafo). */
export const MARKET: readonly IncomeKind[] = ["INVESTMENT_5", "INVESTMENT_15", "SHARES"];
export const kindInfo = (k: IncomeKind): { label: string; scale?: Category; flat?: number; foreign?: true } => INCOME_KINDS[k];

/** Arts. 85 y afines: lo que se pagó en el año. El tope lo aplica el cálculo. */
export const DEDUCTION_LABEL = {
    SELF_EMPLOYED: "Aportes de autónomos",
    PENSION_FUND: "Aportes a cajas de profesionales, provinciales o municipales",
    HEALTH_FUND: "Aportes obligatorios a obra social",
    LIFE_INSURANCE: "Seguro de vida",
    RETIREMENT_INSURANCE: "Seguro de retiro privado",
    MORTGAGE: "Intereses del crédito hipotecario de la vivienda",
    RENT: "Alquiler de la vivienda (sólo si no tiene ningún inmueble)",
    RENT_TENTH: "Alquiler de la vivienda, 10 % adicional (contrato registrado en RELI)",
    EDUCATION: "Educación de hijos hasta 24 años",
    DOMESTIC: "Personal de casas particulares",
    OTHER: "Otras del art. 85 (importe ya computable)",
    HEALTH_PLAN: "Cuota de medicina prepaga",
    MEDICAL_FEES: "Honorarios médicos facturados y sin reintegro",
    DONATIONS: "Donaciones a entidades reconocidas",
} as const;
export type DeductionKey = keyof typeof DEDUCTION_LABEL;

/** Deducciones generales de fuente extranjera (arts. 159 y 160): sólo la parte que corresponde al exterior. */
export const FOREIGN_DEDUCTION_LABEL = {
    PENSION: "Aportes obligatorios a la jubilación y la seguridad social de otros países",
    INTEREST: "Intereses de deudas usadas para obtener rentas del exterior",
    OTHER: "Otras del exterior (importe ya computable)",
} as const;
export type ForeignDeductionKey = keyof typeof FOREIGN_DEDUCTION_LABEL;

export const CREDIT_LABEL = {
    BANK_TAX: "Impuesto a los débitos y créditos (parte computable)",
    WITHHOLDING: "Retenciones de Ganancias",
    PERCEPTION: "Percepciones de Ganancias",
    ADVANCE: "Anticipos pagados",
    PRIOR_BALANCE: "Saldo a favor del año anterior",
} as const;
export type CreditKey = keyof typeof CREDIT_LABEL;
/** En sociedades, el impuesto de afuera se carga con cada renta del exterior. */
export const PERSON_CREDIT_LABEL = { FOREIGN_TAX: "Impuesto a la renta pagado en el exterior", MONOTRIBUTO: "Impuesto integrado del monotributo pagado después de la exclusión", ...CREDIT_LABEL } as const;
export type PersonCreditKey = keyof typeof PERSON_CREDIT_LABEL;

/** Ajuste estático de la empresa unipersonal: lo que se computa al cierre anterior (art. 106 incs. a) y b)). */
export const OPENING_ASSETS = {
    CASH: "Caja, bancos y billeteras",
    RECEIVABLES: "Créditos por ventas y otros créditos",
    INVENTORY: "Mercadería y materiales",
    OTHER_ASSETS: "Otros activos que se computan",
    VAT: "Saldo de IVA a favor",
} as const;
export const OPENING_LIABILITIES = {
    TRADE: "Deudas con proveedores",
    BANK: "Deudas con bancos",
    TAX_SOCIAL: "Deudas fiscales y de sueldos, sin Ganancias",
    OTHER_LIABILITIES: "Otras deudas",
} as const;
export type OpeningKey = keyof typeof OPENING_ASSETS | keyof typeof OPENING_LIABILITIES;
/** Movimientos del ajuste dinámico que puede tener una empresa unipersonal. */
export const PERSON_MOVEMENTS = ["WITHDRAWAL", "PURCHASE", "CONTRIBUTION", "DISPOSAL"] as const satisfies readonly MovementKind[];
export interface YearInflation {
    opening: Partial<Record<OpeningKey, string>>;
    /** El saldo de IVA a favor se computa sólo si el estudio lo marca: la ley no lo nombra. */
    vatComputed: boolean;
    /** Retiros del titular en todo el año: van en doce partes iguales. */
    drawings: string;
    movements: Movement[];
    /** Importe corregido de lo que la app toma sola. M: movimiento de los libros; F: bien de uso. */
    auto: Record<string, string>;
}
/** Fila que la app calcula sola, con la corrección del estudio. auto: lo que calcula; used: lo que se usa. */
export interface AutoRow { key: string; name: string; note?: string; adds: boolean; auto: string; used: string; corrected: boolean }

/** Vacío: según la condición actual del cliente. TO_*: cambió durante el año; from es el primer día del régimen nuevo. */
export const REGIME_LABEL = { GENERAL: "Régimen general todo el año", MONOTRIBUTO: "Monotributo todo el año", TO_GENERAL: "Pasó del monotributo al régimen general", TO_MONOTRIBUTO: "Pasó del régimen general al monotributo" } as const;
export interface YearRegime {
    kind: "" | keyof typeof REGIME_LABEL;
    from: string;
    /** Deduce las compras de los 12 meses anteriores: el estudio confirma el tope de ingresos y que no lo usó antes. */
    priorPurchases: boolean;
}

/** Decisión del estudio sobre lo que la app toma de la contabilidad y de los bienes de uso. Sin dato: automático. */
export interface BookChoice { category?: Category | 0; amount?: string; car?: "FULL" | "CAPPED" }

export interface YearData {
    /** Importadas de «Mis Retenciones». */
    withholdings: Withholding[];
    /** A:cuenta, F:bien de uso o WAGES → lo que el estudio cambió. */
    books: Record<string, BookChoice>;
    regime: YearRegime;
    modality: Modality | null;
    family: Relative[];
    /** Deducción especial, art. 30 inc. c) ap. 1. La cuarta categoría no necesita personalWork. */
    special: { personalWork: boolean; newProfessional: boolean; contributionsPaid: boolean };
    deductions: Partial<Record<DeductionKey, string>>;
    credits: Partial<Record<PersonCreditKey, string>>;
    /** Jubilado que no paga Bienes Personales, o sólo por su única vivienda (art. 30, anteúltimos párrafos). */
    pensioner: boolean;
    incomes: OtherIncome[];
    /** Año → pérdida impositiva que todavía queda, en pesos de ese año. */
    losses: Record<string, string>;
    /** Igual que losses, para las inversiones del art. 98. */
    investmentLosses: Record<string, string>;
    /** Igual que losses, para los derivados que no son de cobertura. */
    derivativeLosses: Record<string, string>;
    /** Igual que losses, para FOREIGN_SALES (art. 132). */
    foreignSalesLosses: Record<string, string>;
    /** Igual que losses, para FOREIGN_PROPERTY: específica por criterio del titular, el art. 132 no los nombra. */
    foreignPropertyLosses: Record<string, string>;
    /** Igual que losses, para el exterior: pérdidas e impuesto pagado afuera que quedaron sin usar. */
    foreign: { losses: Record<string, string>; credits: Record<string, string> };
    foreignDeductions: Partial<Record<ForeignDeductionKey, string>>;
    /** Código de actividad → categoría. NONE: ventas sin actividad. */
    activities: Record<string, Category>;
    /** Categoría de los gastos sin decisión propia. */
    defaultExpense: Category | null;
    /** Proveedor → categoría; 0: no computable. */
    suppliers: Record<string, Category | 0>;
    /** Proveedor con factura C → qué vende, para el tope de compras a monotributistas. */
    monotributistas: CapChoices;
    adjustments: Adjustment[];
    /** Bienes de uso muebles vendidos en el año, con o sin reemplazo. */
    sales: AssetSale[];
    /** Ajuste por inflación impositivo de la empresa unipersonal (arts. 105 a 108). */
    inflation: YearInflation;
    /** Bienes, deudas y lo que explica su variación, para el monto consumido. */
    wealth: YearWealth;
}
export const NONE = "-";
export const EMPTY_YEAR: YearData = { withholdings: [], books: {}, monotributistas: {}, regime: { kind: "", from: "", priorPurchases: false }, modality: null, family: [], special: { personalWork: false, newProfessional: false, contributionsPaid: false }, deductions: {}, credits: {}, pensioner: false, incomes: [], losses: {}, investmentLosses: {}, derivativeLosses: {}, foreignSalesLosses: {}, foreignPropertyLosses: {}, foreign: { losses: {}, credits: {} }, foreignDeductions: {}, activities: {}, defaultExpense: null, suppliers: {}, adjustments: [], sales: [], inflation: { opening: {}, vatComputed: false, drawings: "0.00", movements: [], auto: {} }, wealth: EMPTY_WEALTH };

export const isHumanCuit = (cuit: string) => /^2[0-7]\d{9}$/.test(cuit.replace(/\D/g, ""));

type Result = { ok: true; value: YearData } | { ok: false; error: string };
const bad = (error: string): Result => ({ ok: false, error });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCategory = (v: unknown): v is Category => CATEGORIES.includes(v as Category);
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;
const amounts = (v: unknown, labels: object) => isObject(v) && Object.entries(v).every(([k, a]) => Object.hasOwn(labels, k) && typeof a === "string" && AMOUNT.test(a) && Number(a) > 0);

/** En cero: el estudio descarta lo que la app toma de la contabilidad. */
const AUTOMATIC = ["SELF_EMPLOYED", "BANK_TAX", "WITHHOLDING", "PERCEPTION", "ADVANCE"];
const amountsOrZero = (v: unknown, labels: object) => amounts(isObject(v) ? Object.fromEntries(Object.entries(v).filter(([k, a]) => !(AUTOMATIC.includes(k) && a === "0.00"))) : v, labels);

/** Los años guardados en etapas anteriores no traen todos los campos. */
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
    const { modality = null, family = [], special = EMPTY_YEAR.special, deductions = {}, credits = {}, pensioner = false, incomes = [], losses = {}, investmentLosses = {}, derivativeLosses = {}, foreignSalesLosses = {}, foreignPropertyLosses = {}, foreign = EMPTY_YEAR.foreign, foreignDeductions = {}, sales = [], inflation = EMPTY_YEAR.inflation, wealth = EMPTY_WEALTH, regime = EMPTY_YEAR.regime, monotributistas = {} } = body;
    const { books = {}, withholdings = [] } = body;
    if (!isWithholdings(withholdings)) return bad("Revisá las retenciones importadas.");
    if (!isObject(books) || Object.keys(books).length > 2000) return bad("Revisá lo tomado de la contabilidad.");
    const choices: Record<string, BookChoice> = {};
    for (const [k, c] of Object.entries(books)) {
        if (!/^([AF]:\w{1,40}|WAGES)$/.test(k) || !isObject(c)) return bad("Revisá lo tomado de la contabilidad.");
        if (c.category !== undefined && c.category !== 0 && !isCategory(c.category)) return bad("Revisá la categoría de lo tomado de la contabilidad.");
        if (c.amount !== undefined && !(typeof c.amount === "string" && AMOUNT.test(c.amount))) return bad("Revisá los importes corregidos de la contabilidad.");
        if (c.car !== undefined && c.car !== "FULL" && c.car !== "CAPPED") return bad("Indicá si el auto lleva tope.");
        const next: BookChoice = { ...(c.category !== undefined && { category: c.category as Category | 0 }), ...(c.amount !== undefined && { amount: c.amount as string }), ...(c.car !== undefined && { car: c.car as BookChoice["car"] }) };
        if (Object.keys(next).length > 0) choices[k] = next;
    }
    if (!isCapChoices(monotributistas)) return bad("Revisá qué venden los proveedores monotributistas.");
    if (!isObject(regime) || !(regime.kind === "" || (typeof regime.kind === "string" && Object.hasOwn(REGIME_LABEL, regime.kind))) || typeof regime.from !== "string" || typeof regime.priorPurchases !== "boolean") return bad("Revisá el régimen del año.");
    const changed = regime.kind === "TO_GENERAL" || regime.kind === "TO_MONOTRIBUTO";
    if (changed && !isDate(regime.from)) return bad("Completá desde qué día rige el cambio de régimen.");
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
    if (!amountsOrZero(deductions, DEDUCTION_LABEL)) return bad("Cada deducción lleva un importe mayor que cero.");
    if (!amounts(foreignDeductions, FOREIGN_DEDUCTION_LABEL)) return bad("Cada deducción del exterior lleva un importe mayor que cero.");
    if (!amountsOrZero(credits, PERSON_CREDIT_LABEL)) return bad("Cada pago a cuenta lleva un importe mayor que cero.");
    if (typeof pensioner !== "boolean") return bad("Revisá los datos de la jubilación.");
    if (!Array.isArray(incomes) || incomes.length > 100) return bad("Revisá las otras rentas.");
    const others: OtherIncome[] = [];
    for (const r of incomes as unknown[]) {
        if (!isObject(r) || typeof r.kind !== "string" || !Object.hasOwn(INCOME_KINDS, r.kind)) return bad("Elegí el tipo de cada renta.");
        if (typeof r.amount !== "string" || !AMOUNT.test(r.amount) || typeof r.expenses !== "string" || !AMOUNT.test(r.expenses) || (Number(r.amount) === 0 && Number(r.expenses) === 0)) return bad("Cada renta lleva un importe, o su pérdida.");
        if (typeof r.note !== "string" || r.note.length > 300) return bad("El detalle de la renta admite hasta 300 caracteres.");
        if (!isCountry(r.country)) return bad("Revisá el país de la renta del exterior.");
        others.push({ kind: r.kind as IncomeKind, amount: r.amount, expenses: r.expenses, note: r.note.trim(), ...(r.country && isForeignKind(r.kind as IncomeKind) && { country: r.country }) });
    }
    const byYear = (v: unknown) => isObject(v) && Object.entries(v).every(([y, a]) => /^20\d\d$/.test(y) && typeof a === "string" && AMOUNT.test(a) && Number(a) > 0);
    if (!isObject(foreign) || !byYear(foreign.losses) || !byYear(foreign.credits)) return bad("Revisá las pérdidas y los impuestos del exterior de años anteriores.");
    const sold = parseSales(sales);
    if (!sold.ok) return sold;
    const assets = parseWealth(wealth);
    if (!assets.ok) return assets;
    if (!byYear(losses) || !byYear(investmentLosses) || !byYear(derivativeLosses) || !byYear(foreignSalesLosses) || !byYear(foreignPropertyLosses)) return bad("Cada pérdida anterior lleva un importe mayor que cero.");
    if (!isObject(inflation) || !isObject(inflation.opening) || !Object.entries(inflation.opening).every(([k, a]) => (Object.hasOwn(OPENING_ASSETS, k) || Object.hasOwn(OPENING_LIABILITIES, k)) && typeof a === "string" && AMOUNT.test(a)) || typeof inflation.vatComputed !== "boolean" || typeof inflation.drawings !== "string" || !AMOUNT.test(inflation.drawings) || !Array.isArray(inflation.movements) || inflation.movements.length > 300) return bad("Revisá los datos del ajuste por inflación.");
    const { auto: own = {} } = inflation;
    if (!isObject(own) || Object.keys(own).length > 2000 || !Object.entries(own).every(([k, a]) => /^[MF]:\w{1,40}$/.test(k) && typeof a === "string" && AMOUNT.test(a))) return bad("Revisá los importes corregidos del ajuste por inflación.");
    const movements: Movement[] = [];
    for (const m of inflation.movements as unknown[]) {
        if (!isObject(m) || !PERSON_MOVEMENTS.includes(m.kind as never) || typeof m.month !== "string" || !/^20\d\d-(0[1-9]|1[0-2])$/.test(m.month) || typeof m.amount !== "string" || !AMOUNT.test(m.amount) || Number(m.amount) === 0 || typeof m.note !== "string" || m.note.length > 300) return bad("Cada movimiento del ajuste por inflación lleva tipo, mes e importe mayor que cero.");
        movements.push({ kind: m.kind as MovementKind, month: m.month, amount: m.amount, note: m.note.trim() });
    }
    return { ok: true, value: {
        books: choices, withholdings: cleanWithholdings(withholdings),
        monotributistas: { ...monotributistas },
        regime: { kind: regime.kind as YearRegime["kind"], from: changed ? regime.from : "", priorPurchases: regime.kind === "TO_GENERAL" && regime.priorPurchases },
        inflation: { opening: { ...inflation.opening as YearInflation["opening"] }, vatComputed: inflation.vatComputed, drawings: inflation.drawings, movements, auto: { ...own as Record<string, string> } },
        pensioner, incomes: others, losses: { ...losses as YearData["losses"] }, investmentLosses: { ...investmentLosses as YearData["losses"] }, derivativeLosses: { ...derivativeLosses as YearData["losses"] }, foreignSalesLosses: { ...foreignSalesLosses as YearData["losses"] }, foreignPropertyLosses: { ...foreignPropertyLosses as YearData["losses"] }, foreign: { losses: { ...foreign.losses as object }, credits: { ...foreign.credits as object } }, foreignDeductions: { ...foreignDeductions as YearData["foreignDeductions"] },
        modality: modality as Modality | null, family: relatives,
        special: { personalWork: special.personalWork as boolean, newProfessional: special.newProfessional as boolean, contributionsPaid: special.contributionsPaid as boolean },
        deductions: { ...deductions as YearData["deductions"] }, credits: { ...credits as YearData["credits"] }, activities: Object.fromEntries(activities) as YearData["activities"], defaultExpense: body.defaultExpense as Category | null, suppliers: Object.fromEntries(suppliers) as YearData["suppliers"], adjustments, sales: sold.value, wealth: assets.value } };
}
