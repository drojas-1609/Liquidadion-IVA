/**
 * Atributos de exposición de cada cuenta imputable para armar los estados
 * contables (EECC) automáticamente.
 *
 * Fuente: «Especificación funcional — Módulo contable, cierre de ejercicio y
 * emisión de EECC» v1.2 (24/11/2026, área Auditoría y Estados Contables del
 * estudio), sección 3. Los conceptos del Anexo IV (naturaleza del gasto) son
 * los del modelo de EECC emitido por el estudio, más los habituales del plan
 * modelo de la app. Lista cerrada: un concepto nuevo se agrega acá (no se
 * escribe libre en cada cuenta).
 *
 * Lógica pura, sin dependencias: apta para cliente y servidor.
 */

/** Rubro del estado de situación patrimonial. */
export const ESP_GROUPS = [
    "CASH_BANKS", "INVESTMENTS", "TRADE_RECEIVABLES", "OTHER_RECEIVABLES", "TAX_CREDITS", "INVENTORIES",
    "FIXED_ASSETS", "INTANGIBLES",
    "TRADE_PAYABLES", "TAX_PAYABLES", "PAYROLL_PAYABLES", "LOANS", "OTHER_PAYABLES", "PROVISIONS",
    "EQ_CAPITAL", "EQ_CAPITAL_ADJ", "EQ_CONTRIBUTIONS", "EQ_CONTRIBUTIONS_ADJ", "EQ_LEGAL_RESERVE", "EQ_OTHER_RESERVES", "EQ_RETAINED",
    "RESULT",
] as const;
export type EspGroup = (typeof ESP_GROUPS)[number];
export const ESP_GROUP_LABEL: Record<EspGroup, string> = {
    CASH_BANKS: "Caja y bancos", INVESTMENTS: "Inversiones", TRADE_RECEIVABLES: "Créditos por ventas", OTHER_RECEIVABLES: "Otros créditos",
    TAX_CREDITS: "Créditos impositivos", INVENTORIES: "Bienes de cambio", FIXED_ASSETS: "Bienes de uso", INTANGIBLES: "Activos intangibles",
    TRADE_PAYABLES: "Deudas comerciales", TAX_PAYABLES: "Deudas fiscales", PAYROLL_PAYABLES: "Deudas laborales y previsionales",
    LOANS: "Préstamos", OTHER_PAYABLES: "Otras deudas", PROVISIONS: "Previsiones",
    EQ_CAPITAL: "PN — Capital", EQ_CAPITAL_ADJ: "PN — Ajuste de capital", EQ_CONTRIBUTIONS: "PN — Aportes irrevocables",
    EQ_CONTRIBUTIONS_ADJ: "PN — Ajuste de aportes irrevocables", EQ_LEGAL_RESERVE: "PN — Reserva legal", EQ_OTHER_RESERVES: "PN — Otras reservas",
    EQ_RETAINED: "PN — Resultados no asignados", RESULT: "Cuenta de resultado",
};
/** Rubros de activo y de pasivo (el resto son patrimonio neto o resultado). */
export const ASSET_GROUPS: readonly EspGroup[] = ["CASH_BANKS", "INVESTMENTS", "TRADE_RECEIVABLES", "OTHER_RECEIVABLES", "TAX_CREDITS", "INVENTORIES", "FIXED_ASSETS", "INTANGIBLES"];
export const LIABILITY_GROUPS: readonly EspGroup[] = ["TRADE_PAYABLES", "TAX_PAYABLES", "PAYROLL_PAYABLES", "LOANS", "OTHER_PAYABLES", "PROVISIONS"];
export const isEquityGroup = (g: EspGroup) => g.startsWith("EQ_");
/** Rubros que exponen saldos con partes relacionadas en el Anexo V. */
export const ANNEX_V_GROUPS: readonly EspGroup[] = ["TRADE_RECEIVABLES", "OTHER_RECEIVABLES", "TRADE_PAYABLES", "OTHER_PAYABLES", "LOANS"];

/** Clasificación corriente / no corriente del ESP. «Según plazo» la resuelve el vencimiento de cada saldo. */
export const TERM_CLASSES = ["CURRENT", "NON_CURRENT", "BY_MATURITY"] as const;
export type TermClass = (typeof TERM_CLASSES)[number];
export const TERM_CLASS_LABEL: Record<TermClass, string> = { CURRENT: "Corriente", NON_CURRENT: "No corriente", BY_MATURITY: "Según plazo" };

/** Renglón del estado de resultados. */
export const ER_GROUPS = ["SALES", "COST", "SELLING", "ADMIN", "FINANCING", "FIN_HOLDING", "OTHER_INCOME_EXPENSE", "INCOME_TAX"] as const;
export type ErGroup = (typeof ER_GROUPS)[number];
export const ER_GROUP_LABEL: Record<ErGroup, string> = {
    SALES: "Ingresos por ventas y servicios", COST: "Costo de los bienes vendidos y servicios prestados", SELLING: "Gastos de comercialización",
    ADMIN: "Gastos de administración", FINANCING: "Gastos de financiación", FIN_HOLDING: "Resultados financieros y por tenencia",
    OTHER_INCOME_EXPENSE: "Otros ingresos y egresos", INCOME_TAX: "Impuesto a las ganancias",
};

/** Función del gasto (columnas del Anexo IV). */
export const EXPENSE_FUNCTIONS = ["COST", "SELLING", "ADMIN", "FINANCING"] as const;
export type ExpenseFunction = (typeof EXPENSE_FUNCTIONS)[number];
export const EXPENSE_FUNCTION_LABEL: Record<ExpenseFunction, string> = {
    COST: "Costo de los servicios / bienes", SELLING: "Comercialización", ADMIN: "Administración", FINANCING: "Financiación",
};

/** Naturaleza del gasto (filas del Anexo IV, con nombre de concepto y no de cuenta). Lista cerrada. */
export const EXPENSE_NATURES = [
    "DEPRECIATION", "SALARIES", "SOCIAL_CHARGES", "STAFF_OTHER", "FEES", "IIBB", "OTHER_TAXES", "BANK_EXPENSES",
    "FREIGHT", "FUEL", "MAINTENANCE", "ADVERTISING", "RENT", "UTILITIES", "INSURANCE", "STATIONERY", "SOFTWARE",
    "CLEANING", "MATERIALS", "SUBCONTRACTS", "TRAVEL", "PAYMENT_FEES", "OPERATING", "GENERAL", "SUNDRY_ADMIN", "INTEREST",
] as const;
export type ExpenseNature = (typeof EXPENSE_NATURES)[number];
export const EXPENSE_NATURE_LABEL: Record<ExpenseNature, string> = {
    DEPRECIATION: "Amortizaciones (Anexos I y II)", SALARIES: "Sueldos y jornales", SOCIAL_CHARGES: "Cargas sociales", STAFF_OTHER: "Gastos de personal",
    FEES: "Honorarios profesionales", IIBB: "Impuesto sobre los ingresos brutos",
    OTHER_TAXES: "Impuestos, tasas y contribuciones", BANK_EXPENSES: "Gastos bancarios", FREIGHT: "Fletes y transporte",
    FUEL: "Combustibles y lubricantes", MAINTENANCE: "Gastos de mantenimiento", ADVERTISING: "Publicidad", RENT: "Alquileres",
    UTILITIES: "Servicios públicos", INSURANCE: "Seguros", STATIONERY: "Librería y papelería", SOFTWARE: "Software e informática",
    CLEANING: "Artículos de limpieza", MATERIALS: "Materiales e insumos", SUBCONTRACTS: "Servicios de terceros",
    TRAVEL: "Viáticos y movilidad", PAYMENT_FEES: "Comisiones de medios de pago", OPERATING: "Gastos de explotación",
    GENERAL: "Gastos generales", SUNDRY_ADMIN: "Gastos varios de administración", INTEREST: "Intereses",
};

/** Anexo en el que se detalla la cuenta (numeración del estudio, especificación 8.6; el IV sale de la naturaleza y función). */
export const ANNEXES = ["I", "II", "III", "V", "VI"] as const;
export type Annex = (typeof ANNEXES)[number];
export const ANNEX_LABEL: Record<Annex, string> = {
    I: "Anexo I — Bienes de uso", II: "Anexo II — Activos intangibles", III: "Anexo III — Costo", V: "Anexo V — Partes relacionadas", VI: "Anexo VI — Inversiones",
};

/** Clasificación para el estado de flujo de efectivo. */
export const CASH_FLOW_CLASSES = ["CASH", "CASH_EQUIVALENT", "OPERATING", "INVESTING", "FINANCING"] as const;
export type CashFlowClass = (typeof CASH_FLOW_CLASSES)[number];
export const CASH_FLOW_LABEL: Record<CashFlowClass, string> = {
    CASH: "Efectivo", CASH_EQUIVALENT: "Equivalente de efectivo", OPERATING: "Actividades operativas", INVESTING: "Actividades de inversión", FINANCING: "Actividades de financiación",
};

/** Atributos EECC de una cuenta. `null` = sin definir (bloquea el armado si la cuenta tiene saldo). */
export interface EeccAttributes {
    espGroup: EspGroup | null;
    termClass: TermClass | null;
    /** Partida monetaria (no se reexpresa en el AXI). */
    monetary: boolean | null;
    erGroup: ErGroup | null;
    expenseFunction: ExpenseFunction | null;
    expenseNature: ExpenseNature | null;
    annex: Annex | null;
    cashFlow: CashFlowClass | null;
    relatedParty: boolean;
}

export const EMPTY_ATTRIBUTES: EeccAttributes = {
    espGroup: null, termClass: null, monetary: null, erGroup: null, expenseFunction: null, expenseNature: null, annex: null, cashFlow: null, relatedParty: false,
};

export const ATTRIBUTE_KEYS = ["espGroup", "termClass", "monetary", "erGroup", "expenseFunction", "expenseNature", "annex", "cashFlow", "relatedParty"] as const;
