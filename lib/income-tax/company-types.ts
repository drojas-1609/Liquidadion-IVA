import type { CapChoices } from "./monotributo-cap-types";
import type { AssetSale } from "./asset-sales-types";
import type { CreditKey } from "./types";
import type { Withholding } from "./withholdings";

/** Datos de Ganancias de sociedades que carga el estudio. Sin cálculo: también los usa la pantalla. */
export const addMonths = (month: string, n: number) => { const [y, m] = month.split("-").map(Number), t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };

/** ¿La cuenta o el detalle es del impuesto a los débitos y créditos? «25.412» es un error frecuente en planes importados. */
export const isBankTax = (name: string) => /25\.?41[23]|\bidcb\b|d[eé]b(?:itos|\.)? y (?:los )?cr[eé]d|cr[eé]d(?:itos|\.)? y (?:los )?d[eé]b/i.test(name);

/** Renglones de «Ajustes – Fuente argentina» del F.713 que carga el estudio. */
export const COMPANY_ADJUSTMENT_LABEL = {
    DEPRECIATION: "Amortización de bienes",
    VALUATION: "Diferencia de valuación",
    LIMIT: "Gasto con tope (autos, representación)",
    NOT_DEDUCTIBLE: "Gasto no deducible",
    OTHER: "Otro ajuste",
} as const;
export type CompanyAdjustmentKind = keyof typeof COMPANY_ADJUSTMENT_LABEL;
export interface CompanyAdjustment { kind: CompanyAdjustmentKind; sign: "ADD" | "SUBTRACT"; amount: string; note: string }

/** Ajuste dinámico (art. 106 inc. d): positive suma a la ganancia. */
export const MOVEMENT = {
    PURCHASE: { label: "Compra de bienes que no se computan", positive: true },
    WITHDRAWAL: { label: "Retiro del titular o de socios, o fondos a terceros", positive: true },
    DIVIDEND: { label: "Dividendos pagados", positive: true },
    REDUCTION: { label: "Reducción de capital", positive: true },
    FEES: { label: "Honorarios pagados por encima del tope", positive: true },
    CONTRIBUTION: { label: "Aporte o aumento de capital", positive: false },
    DISPOSAL: { label: "Venta de bienes muebles no amortizables (costo)", positive: false },
} as const;
export type MovementKind = keyof typeof MOVEMENT;
export interface Movement { kind: MovementKind; month: string; amount: string; note: string }

/** Con qué se canceló cada anticipo. */
export const ADVANCE_KIND = { PAID: "Pagado", PRIOR_BALANCE: "Saldo a favor", BANK_TAX: "Déb. y créd." } as const;
export type AdvanceKind = keyof typeof ADVANCE_KIND;

/** ¿El bien parece un auto? Sólo para proponerlo: una camioneta de carga o un camión no tienen tope. */
export const looksLikeCar = (name: string) => /\bautos?\b|autom[oó]vil|automotor|rodado|veh[ií]culo|camioneta|sed[aá]n|\bsuv\b/i.test(name);

/** Auto con tope (art. 92 inc. l). assetId: bien de uso del que salió; vacío, cargado a mano. depreciation: amortización, alquiler o leasing que está como gasto. */
export interface Car { assetId: string; name: string; depreciation: string; years: number; expenses: string }

/** Renta del exterior, en pesos. income: antes del impuesto de allá. booked: lo que el balance ya tiene, con signo. securities: venta de acciones, cuotas, fondos, títulos o monedas digitales (art. 132). */
export interface ForeignIncome { note: string; income: string; expenses: string; tax: string; booked: string; securities: boolean; country?: string }

/** Clases cuyas pérdidas sólo bajan ganancias del mismo tipo (art. 25). */
export const SPECIFIC_KIND = {
    SECURITIES: "Acciones, cuotas, fondos comunes, títulos y monedas digitales",
    DERIVATIVES: "Derivados que no son de cobertura",
} as const;
export type SpecificKind = keyof typeof SPECIFIC_KIND;
/** Resultado de ventas o rescates de una clase. result: el impositivo; booked: lo que el balance ya tiene. Los dos con signo. */
export interface SpecificResult { kind: SpecificKind; note: string; result: string; booked: string }

export interface CompanyData {
    /** Sociedad simple que optó por tributar como sociedad de capital (art. 73 inc. a) punto 8). */
    opted: boolean;
    adjustments: CompanyAdjustment[];
    /** Importadas de «Mis Retenciones». */
    withholdings: Withholding[];
    /** Importes que el estudio corrigió en lo que la app calcula sola. En cero: descartado. */
    auto: Record<string, string>;
    /** Bienes de uso que parecen autos y no llevan tope. */
    uncapped: string[];
    /** Honorarios a directores o socios administradores. booked: ya están como gasto en el balance. */
    directors: { amount: string; people: number; booked: boolean };
    cars: Car[];
    /** Proveedor con factura C → qué vende, para el tope de compras a monotributistas. */
    monotributistas: CapChoices;
    /** Bienes de uso muebles vendidos en el ejercicio, con o sin reemplazo. */
    sales: AssetSale[];
    /** Título VIII. losses y credits: mes de cierre → pérdida del exterior e impuesto pagado afuera que quedaron sin usar. securitiesLosses: las específicas del art. 132. */
    foreign: { items: ForeignIncome[]; losses: Record<string, string>; securitiesLosses: Record<string, string>; credits: Record<string, string> };
    /** Resultados de naturaleza específica. losses: clase → mes de cierre → pérdida que queda, en pesos de ese cierre. */
    specific: { items: SpecificResult[]; losses: Record<SpecificKind, Record<string, string>> };
    /** Gastos de representación registrados y sueldos pagados en el ejercicio, base del tope (art. 91 inc. h). Vacío: lo que dicen los libros. */
    representation: { amount: string; wages: string };
    /** Donaciones a entidades reconocidas, registradas como gasto. */
    donations: string;
    /** Cuenta → ¿se computa en el ajuste estático? Sólo lo que el estudio cambió. */
    exposed: Record<string, boolean>;
    /** Valor al inicio de los bienes no computables vendidos en el ejercicio (art. 106 inc. a), anteúltimo párrafo). */
    soldAssets: string;
    movements: Movement[];
    /** Mes de cierre (AAAA-MM) → pérdida que queda, en pesos de ese cierre. */
    losses: Record<string, string>;
    credits: Partial<Record<CreditKey, string>>;
    /** base: vacía, la del ejercicio anterior. paid: número de anticipo → con qué se canceló; si hay algo, reemplaza a credits.ADVANCE. */
    advances: { base: string; paid: Record<string, Partial<Record<AdvanceKind, string>>> };
    /** Sociedad simple: CUIT del socio → retiros y sueldos que el balance tomó como gasto (art. 92 inc. b). */
    withdrawals: Record<string, string>;
}
export const EMPTY_COMPANY: CompanyData = { withholdings: [], auto: {}, uncapped: [], monotributistas: {}, opted: false, adjustments: [], directors: { amount: "0.00", people: 0, booked: true }, cars: [], sales: [], foreign: { items: [], losses: {}, securitiesLosses: {}, credits: {} }, specific: { items: [], losses: { SECURITIES: {}, DERIVATIVES: {} } }, representation: { amount: "", wages: "" }, donations: "0.00", exposed: {}, soldAssets: "0.00", movements: [], losses: {}, credits: {}, advances: { base: "", paid: {} }, withdrawals: {} };
