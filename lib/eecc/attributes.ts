import type { AccountRole } from "@/lib/accounting/chart-models";
import {
    ANNEXES, ANNEX_V_GROUPS, ASSET_GROUPS, ATTRIBUTE_KEYS, CASH_FLOW_CLASSES, EMPTY_ATTRIBUTES, ER_GROUPS, ESFL_ONLY_ER_GROUPS, ESFL_ONLY_ESP_GROUPS, ESP_GROUPS,
    EXPENSE_DESTINATIONS, EXPENSE_FUNCTIONS, EXPENSE_NATURES, FOR_PROFIT_ONLY_ESP_GROUPS, LIABILITY_GROUPS, RESOURCE_TYPES, TERM_CLASSES,
    isEquityGroup,
    type Annex, type CashFlowClass, type EeccAttributes, type ErGroup, type EspGroup, type ExpenseDestination, type ExpenseFunction, type ExpenseNature,
    type ResourceType, type TermClass,
} from "./catalog";

/**
 * Sugerencia y validación de los atributos EECC de las cuentas.
 *
 * La SUGERENCIA es una propuesta para que el estudio la revise: se arma con el
 * capítulo (Activo, Pasivo, PN, Ingresos, Egresos), el rubro (cuenta de nivel
 * 2), el nombre y el uso automático (rol) de la cuenta. Nunca se aplica sola
 * sobre una cuenta que ya tiene atributos cargados. Lo que no se puede deducir
 * queda en `null` (sin definir).
 */

export interface AccountForAttributes { code: string; name: string; role: string | null; imputable: boolean }

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const has = (text: string, ...words: string[]) => words.some((w) => text.includes(w));
/** Palabra entera (para términos cortos como «gas» o «luz», que aparecen dentro de otras palabras). */
const hasWord = (text: string, ...words: string[]) => words.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(text));

type Chapter = "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";

/** Capítulo por el nombre de la cuenta de nivel 1 (el número no alcanza: un plan importado puede ordenar distinto). */
export function chapterOf(name: string, code: string): Chapter | null {
    const n = norm(name);
    // Un capítulo combinado («Pasivo y patrimonio neto») no dice si la cuenta es deuda o patrimonio: sin sugerencia por nombre.
    if (has(n, "patrimonio") && has(n, "pasivo")) return null;
    if (has(n, "patrimonio")) return "EQUITY";
    if (has(n, "pasivo")) return "LIABILITY";
    if (has(n, "activo")) return "ASSET";
    if (has(n, "ingreso", "positiv", "ganancia")) return "INCOME";
    if (has(n, "egreso", "gasto", "negativ", "perdida", "costo")) return "EXPENSE";
    // Plan de la app sin nombre reconocible: numeración estándar.
    return ({ "1": "ASSET", "2": "LIABILITY", "3": "EQUITY", "4": "INCOME", "5": "EXPENSE" } as const)[code.split(".")[0] as "1"] ?? null;
}

const ROLE_ESP: Partial<Record<AccountRole, EspGroup>> = {
    CASH: "CASH_BANKS", BANK: "CASH_BANKS", CARD_COLLECTIONS: "CASH_BANKS", WALLET: "CASH_BANKS", BROKER: "CASH_BANKS", INTERNAL_TRANSFER: "CASH_BANKS",
    FAL: "INVESTMENTS", CUSTOMERS: "TRADE_RECEIVABLES",
    VAT_CREDIT: "TAX_CREDITS", VAT_PERCEPTIONS: "TAX_CREDITS", VAT_RETENTIONS: "TAX_CREDITS", VAT_TECH_BALANCE: "TAX_CREDITS", VAT_FREE_BALANCE: "TAX_CREDITS",
    IIBB_RETENTIONS: "TAX_CREDITS", IIBB_PERCEPTIONS: "TAX_CREDITS", IIBB_SIRCREB: "TAX_CREDITS", IIBB_SIRTAC: "TAX_CREDITS", IIBB_BALANCE: "TAX_CREDITS", IIBB_PAYMENTS: "TAX_CREDITS",
    NATIONAL_PERCEPTIONS: "TAX_CREDITS", IDCB_COMPUTABLE: "TAX_CREDITS", PURCHASES: "INVENTORIES",
    SUPPLIERS: "TRADE_PAYABLES", CARD_INSTALLMENTS: "TRADE_PAYABLES",
    SALARIES_PAYABLE: "PAYROLL_PAYABLES", SOCIAL_SECURITY_PAYABLE: "PAYROLL_PAYABLES", UNION_PAYABLE: "PAYROLL_PAYABLES", FAL_PAYABLE: "PAYROLL_PAYABLES",
    VAT_DEBIT: "TAX_PAYABLES", VAT_PAYABLE: "TAX_PAYABLES", IIBB_PAYABLE: "TAX_PAYABLES",
};

function espFromNames(chapter: Chapter, rubro: string, name: string): EspGroup | null {
    const r = norm(rubro), n = norm(name);
    if (chapter === "ASSET") {
        if (has(r, "caja", "banco", "disponibilidad")) return "CASH_BANKS";
        if (has(r, "inversion")) return "INVESTMENTS";
        if (has(r, "credito") && has(r, "venta")) return "TRADE_RECEIVABLES";
        if (hasWord(n, "iva") || has(n, "iibb", "ingresos brutos", "ganancias", "impuesto", "percepci", "retenci", "sircreb", "sirtac")) return "TAX_CREDITS";
        if (has(r, "impositiv", "fiscal")) return "TAX_CREDITS";
        if (has(r, "credito")) return "OTHER_RECEIVABLES";
        if (has(r, "bienes de cambio", "mercader", "materiales", "insumo", "existencia")) return "INVENTORIES";
        // Intangibles antes que bienes de uso: «Propiedad intelectual» no es propiedad, planta y equipo.
        if (has(r, "intangible", "propiedad intelectual", "marcas", "patentes", "licencias")) return "INTANGIBLES";
        if (has(r, "bienes de uso", "propiedad", "planta", "equipo")) return "FIXED_ASSETS";
        return null;
    }
    if (chapter === "LIABILITY") {
        // «Previsiones» son provisiones; «Cargas previsionales» son deudas sociales.
        if (has(r, "previsi") && !has(r, "previsional")) return "PROVISIONS";
        if (has(r, "comercial", "proveedor")) return "TRADE_PAYABLES";
        if (has(r, "remunerac", "laboral", "social", "previsional", "sueldo")) return "PAYROLL_PAYABLES";
        if (has(r, "fiscal", "impositiv")) return "TAX_PAYABLES";
        if (has(r, "bancari", "financier", "prestamo")) return "LOANS";
        if (has(r, "otras deudas", "otros pasivos")) return "OTHER_PAYABLES";
        return null;
    }
    if (chapter === "EQUITY") {
        const aporte = has(n, "aporte");
        // Sólo el capital y los aportes llevan el ajuste en una cuenta aparte; el ajuste de
        // reservas o resultados se expone dentro de la propia reserva o resultado.
        if (has(n, "ajuste") && aporte) return "EQ_CONTRIBUTIONS_ADJ";
        if (has(n, "ajuste") && has(n, "capital")) return "EQ_CAPITAL_ADJ";
        if (aporte) return "EQ_CONTRIBUTIONS";
        if (has(n, "capital")) return "EQ_CAPITAL";
        if (has(n, "cuenta particular", "retiro")) return "EQ_CONTRIBUTIONS";
        if (has(n, "reserva legal")) return "EQ_LEGAL_RESERVE";
        if (has(n, "reserva")) return "EQ_OTHER_RESERVES";
        if (has(n, "resultado", "no asignado")) return "EQ_RETAINED";
        return null;
    }
    return "RESULT";
}

function erFromNames(chapter: Chapter, rubro: string, name: string): ErGroup | null {
    const r = norm(rubro), n = norm(name);
    if (has(n, "impuesto a las ganancias") && !has(n, "anticipo")) return "INCOME_TAX";
    if (chapter === "INCOME") {
        if (has(r, "venta", "servicio") && !has(r, "otros")) return "SALES";
        if (has(r, "financier", "tenencia")) return "FIN_HOLDING";
        return "OTHER_INCOME_EXPENSE";
    }
    if (has(r, "costo")) return "COST";
    if (has(r, "comercializ")) return "SELLING";
    if (has(r, "administra")) return "ADMIN";
    if (has(r, "financier")) return "FIN_HOLDING";
    if (has(r, "ganancias")) return "INCOME_TAX";
    if (has(r, "otros egresos", "otros gastos")) return "OTHER_INCOME_EXPENSE";
    return null;
}

export function natureFromName(name: string): ExpenseNature | null {
    const n = norm(name);
    const rules: [ExpenseNature, string[]][] = [
        ["DEPRECIATION", ["amortizaci", "depreciaci"]],
        ["SOCIAL_CHARGES", ["cargas sociales", "contribuciones patronales", "fondo de asistencia laboral"]],
        ["SALARIES", ["sueldo", "jornal", "remuneraci"]],
        ["STAFF_OTHER", ["indemnizaci", "personal"]],
        ["IIBB", ["ingresos brutos", "iibb"]],
        ["SUBCONTRACTS", ["subcontrat", "servicios de terceros"]],
        ["FEES", ["honorario"]],
        ["BANK_EXPENSES", ["bancari", "debitos y creditos", "billetera"]],
        ["PAYMENT_FEES", ["medios de pago", "tarjeta"]],
        ["INTEREST", ["interes", "recargo"]],
        ["FREIGHT", ["flete", "acarreo", "transporte"]],
        ["FUEL", ["combustible", "lubricante"]],
        ["MAINTENANCE", ["mantenimiento", "reparaci"]],
        ["ADVERTISING", ["publicidad", "propaganda"]],
        ["RENT", ["alquiler"]],
        ["UTILITIES", ["servicios publicos", "telefon", "internet", "energia electrica"]],
        ["INSURANCE", ["seguro"]],
        ["STATIONERY", ["papeleria", "libreria", "utiles"]],
        ["SOFTWARE", ["software", "informatic", "licencia"]],
        ["CLEANING", ["limpieza"]],
        ["MATERIALS", ["materiales", "insumos", "mercaderias vendidas", "embalaje"]],
        ["TRAVEL", ["viatico", "movilidad"]],
        ["OTHER_TAXES", ["impuesto", "tasa", "contribucion"]],
    ];
    if (has(n, "varios")) return "SUNDRY_ADMIN";
    // «Bienes personales» es un impuesto, no un gasto en personal.
    if (has(n, "bienes personales")) return "OTHER_TAXES";
    for (const [nature, words] of rules) if (has(n, ...words)) return nature;
    if (hasWord(n, "luz", "gas", "agua")) return "UTILITIES";
    return null;
}

const ER_FUNCTION: Partial<Record<ErGroup, ExpenseFunction>> = { COST: "COST", SELLING: "SELLING", ADMIN: "ADMIN", FINANCING: "FINANCING", FIN_HOLDING: "FINANCING" };

/**
 * Propuesta de atributos para una cuenta imputable. `parents` son todas las
 * cuentas del plan (para leer el capítulo y el rubro). Devuelve `null` si la
 * cuenta no es imputable.
 */
export function suggestAttributes(account: AccountForAttributes, parents: ReadonlyMap<string, string>): EeccAttributes | null {
    if (!account.imputable) return null;
    const segs = account.code.split(".");
    const chapterName = parents.get(segs[0]) ?? "";
    const rubroName = parents.get(segs.slice(0, 2).join(".")) ?? "";
    const chapter = chapterOf(chapterName, account.code);
    if (!chapter) return { ...EMPTY_ATTRIBUTES };
    const out: EeccAttributes = { ...EMPTY_ATTRIBUTES };
    const n = norm(account.name);

    if (chapter === "INCOME" || chapter === "EXPENSE") {
        out.espGroup = "RESULT";
        out.monetary = false;
        out.erGroup = erFromNames(chapter, rubroName, account.name);
        if (chapter === "EXPENSE" && out.erGroup && ER_FUNCTION[out.erGroup]) {
            out.expenseFunction = ER_FUNCTION[out.erGroup]!;
            // El costo de lo vendido se arma en el Anexo III (no es un concepto del Anexo IV).
            out.expenseNature = has(n, "costo de", "costos de") ? null : natureFromName(account.name);
        }
        if (out.erGroup === "COST") out.annex = "III";
        out.cashFlow = "OPERATING";
        return out;
    }

    // Partidas pendientes de imputación: no se sugiere rubro; se reclasifican antes del cierre.
    if (account.role === "SUSPENSE" || has(n, "pendientes de imputacion")) return out;
    // El rubro por rol sólo vale si coincide con el capítulo del plan (un rol de cliente bajo Pasivo no da un rubro de Activo).
    const roleGroup = account.role ? ROLE_ESP[account.role as AccountRole] : undefined;
    const byRole = roleGroup && (chapter === "ASSET" ? ASSET_GROUPS : chapter === "LIABILITY" ? LIABILITY_GROUPS : []).includes(roleGroup) ? roleGroup : undefined;
    out.espGroup = byRole ?? espFromNames(chapter, rubroName, account.name);
    const g = out.espGroup;
    if (!g) return out;
    if (isEquityGroup(g)) {
        out.monetary = false;
        out.cashFlow = g === "EQ_CAPITAL" || g === "EQ_CONTRIBUTIONS" ? "FINANCING" : null;
        return out;
    }
    // Monetarias: dinero y derechos/obligaciones a cobrar o pagar en moneda.
    out.monetary = !(["INVENTORIES", "FIXED_ASSETS", "INTANGIBLES"] as EspGroup[]).includes(g) && !(g === "INVESTMENTS" && has(n, "accion", "cedear"))
        // Los anticipos que fijan precio (a proveedores, de clientes) son no monetarios; los impositivos, monetarios.
        && !(has(n, "anticipo") && !hasWord(n, "iva") && !has(n, "impuesto", "ganancias", "iibb", "ingresos brutos"));
    out.termClass = (["FIXED_ASSETS", "INTANGIBLES"] as EspGroup[]).includes(g) ? "NON_CURRENT" : "CURRENT";
    if (g === "FIXED_ASSETS") out.annex = "I";
    if (g === "INTANGIBLES") out.annex = "II";
    if (g === "INVESTMENTS") out.annex = "VI";
    if (g === "INVENTORIES") out.annex = "III";
    out.cashFlow = g === "CASH_BANKS" ? "CASH" : g === "FIXED_ASSETS" || g === "INTANGIBLES" || g === "INVESTMENTS" ? "INVESTING" : g === "LOANS" ? "FINANCING" : "OPERATING";
    if (has(n, "socio", "accionista")) {
        out.relatedParty = true;
        // Anexo V y flujo de financiación sólo para créditos, deudas y préstamos con socios; un bien o una inversión conserva su anexo y su flujo.
        // Los créditos por ventas y las deudas comerciales con socios siguen siendo operativos.
        if (ANNEX_V_GROUPS.includes(g)) { out.annex = "V"; if (g !== "TRADE_RECEIVABLES" && g !== "TRADE_PAYABLES") out.cashFlow = "FINANCING"; }
    }
    return out;
}

export type AttributesResult = { ok: true; value: EeccAttributes } | { ok: false; field: string; error: string };

const pick = <T extends string>(list: readonly T[], v: unknown): T | null | undefined =>
    v === null || v === undefined || v === "" ? null : (list as readonly unknown[]).includes(v) ? (v as T) : undefined;

/**
 * Valida los atributos que manda el editor del plan (coherencia entre ellos
 * incluida). Con `entity` también controla que el rubro y el renglón sean del
 * modelo de la entidad: CENCyA 27 (con fines de lucro) o CENCyA 28 (sin fines
 * de lucro).
 */
export function validateAttributes(raw: unknown, entity?: { nonProfit: boolean }): AttributesResult {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, field: "attributes", error: "atributos inválidos" };
    const r = raw as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!(ATTRIBUTE_KEYS as readonly string[]).includes(k)) return { ok: false, field: k, error: "campo no admitido" };
    const espGroup = pick<EspGroup>(ESP_GROUPS, r.espGroup);
    const termClass = pick<TermClass>(TERM_CLASSES, r.termClass);
    const erGroup = pick<ErGroup>(ER_GROUPS, r.erGroup);
    const expenseFunction = pick<ExpenseFunction>(EXPENSE_FUNCTIONS, r.expenseFunction);
    const expenseNature = pick<ExpenseNature>(EXPENSE_NATURES, r.expenseNature);
    const annex = pick<Annex>(ANNEXES, r.annex);
    const cashFlow = pick<CashFlowClass>(CASH_FLOW_CLASSES, r.cashFlow);
    const resourceType = pick<ResourceType>(RESOURCE_TYPES, r.resourceType);
    const expenseDestination = pick<ExpenseDestination>(EXPENSE_DESTINATIONS, r.expenseDestination);
    for (const [field, v] of Object.entries({ espGroup, termClass, erGroup, expenseFunction, expenseNature, annex, cashFlow, resourceType, expenseDestination })) {
        if (v === undefined) return { ok: false, field, error: "valor no admitido" };
    }
    if (r.monetary !== undefined && r.monetary !== null && typeof r.monetary !== "boolean") return { ok: false, field: "monetary", error: "indicá sí o no" };
    if (r.relatedParty !== undefined && typeof r.relatedParty !== "boolean") return { ok: false, field: "relatedParty", error: "indicá sí o no" };
    const v: EeccAttributes = {
        espGroup: espGroup!, termClass: termClass!, monetary: (r.monetary as boolean | null | undefined) ?? null, erGroup: erGroup!,
        expenseFunction: expenseFunction!, expenseNature: expenseNature!, annex: annex!, cashFlow: cashFlow!, relatedParty: r.relatedParty === true,
        resourceType: resourceType!, expenseDestination: expenseDestination!,
    };
    if (entity) {
        const esflOnly = (v.espGroup && ESFL_ONLY_ESP_GROUPS.includes(v.espGroup)) || (v.erGroup && ESFL_ONLY_ER_GROUPS.includes(v.erGroup)) || v.resourceType || v.expenseDestination;
        if (!entity.nonProfit && esflOnly) return { ok: false, field: v.resourceType ? "resourceType" : v.expenseDestination ? "expenseDestination" : v.erGroup && ESFL_ONLY_ER_GROUPS.includes(v.erGroup) ? "erGroup" : "espGroup", error: "es del modelo para entidades sin fines de lucro (CENCyA 28) y esta entidad tiene fines de lucro" };
        if (entity.nonProfit && v.espGroup && FOR_PROFIT_ONLY_ESP_GROUPS.includes(v.espGroup)) return { ok: false, field: "espGroup", error: "una entidad sin fines de lucro no tiene reserva legal: usá «superávits reservados»" };
    }
    if (v.resourceType && v.erGroup !== "SALES") return { ok: false, field: "resourceType", error: "el tipo de recurso es sólo para las cuentas de recursos" };
    if (v.expenseDestination && v.erGroup !== "ORDINARY") return { ok: false, field: "expenseDestination", error: "el destino del gasto es sólo para los gastos ordinarios" };
    if (v.espGroup === "RESULT") {
        if (v.termClass) return { ok: false, field: "termClass", error: "una cuenta de resultado no se clasifica en corriente o no corriente" };
        if ((v.expenseFunction || v.expenseNature) && !(["COST", "SELLING", "ADMIN", "FINANCING", "FIN_HOLDING", "ORDINARY"] as (ErGroup | null)[]).includes(v.erGroup)) {
            return { ok: false, field: "expenseFunction", error: "la función y la naturaleza del gasto son para cuentas de costo o gastos" };
        }
    } else if (!v.espGroup) {
        if (v.termClass || v.erGroup || v.expenseFunction || v.expenseNature) return { ok: false, field: "espGroup", error: "elegí primero el rubro" };
    } else {
        if (v.erGroup || v.expenseFunction || v.expenseNature) return { ok: false, field: "erGroup", error: "una cuenta patrimonial no lleva renglón del estado de resultados" };
        if (isEquityGroup(v.espGroup) && v.termClass) return { ok: false, field: "termClass", error: "el patrimonio neto no se clasifica en corriente o no corriente" };
    }
    if (v.annex === "I" && v.espGroup !== "FIXED_ASSETS") return { ok: false, field: "annex", error: "el Anexo I es para bienes de uso" };
    if (v.annex === "II" && v.espGroup !== "INTANGIBLES") return { ok: false, field: "annex", error: "el Anexo II es para activos intangibles" };
    if (v.annex === "III" && v.espGroup !== "INVENTORIES" && !(v.espGroup === "RESULT" && v.erGroup === "COST")) return { ok: false, field: "annex", error: "el Anexo III es para bienes de cambio y el costo de lo vendido" };
    if (v.annex === "VI" && v.espGroup !== "INVESTMENTS") return { ok: false, field: "annex", error: "el Anexo VI es para inversiones" };
    if (v.annex === "V" && !v.relatedParty) return { ok: false, field: "annex", error: "el Anexo V es para cuentas con partes relacionadas" };
    if (v.annex === "V" && !(v.espGroup !== null && ANNEX_V_GROUPS.includes(v.espGroup))) return { ok: false, field: "annex", error: "el Anexo V es para créditos, deudas y préstamos con partes relacionadas" };
    return { ok: true, value: v };
}

/**
 * Atributos que faltan para que la cuenta pueda entrar en los estados. Sólo
 * importa en cuentas imputables; la lista vacía significa «completa».
 */
export function missingAttributes(a: EeccAttributes, nonProfit = false): string[] {
    const out: string[] = [];
    if (!a.espGroup) return ["rubro"];
    if (a.espGroup === "RESULT") {
        const annex = nonProfit ? "Anexo VIII" : "Anexo IV";
        if (!a.erGroup) out.push(nonProfit ? "renglón del estado de recursos y gastos" : "renglón del estado de resultados");
        if (a.erGroup && ["SELLING", "ADMIN", "FINANCING"].includes(a.erGroup) && !a.expenseFunction) out.push(`función del gasto (${annex})`);
        if (a.erGroup && ["SELLING", "ADMIN", "FINANCING", "ORDINARY"].includes(a.erGroup) && !a.expenseNature) out.push(`naturaleza del gasto (${annex})`);
        if (a.erGroup === "ORDINARY" && !a.expenseDestination) out.push("destino del gasto (fines generales, específicos o diversos)");
        if (nonProfit && a.erGroup === "SALES" && !a.resourceType) out.push("tipo de recurso (fines generales, específicos, diversos o subsidios)");
        return out;
    }
    if (a.monetary === null) out.push("monetaria sí/no");
    if (!isEquityGroup(a.espGroup) && !a.termClass) out.push("corriente / no corriente");
    if (([...ASSET_GROUPS, ...LIABILITY_GROUPS] as EspGroup[]).includes(a.espGroup) && !a.cashFlow) out.push("clasificación del flujo de efectivo");
    return out;
}

/** Atributos guardados en la fila de ChartAccount (columnas `eecc*`). */
export function attributesFromRow(r: {
    eeccEspGroup: string | null; eeccTermClass: string | null; eeccMonetary: boolean | null; eeccErGroup: string | null; eeccExpenseFunction: string | null;
    eeccExpenseNature: string | null; eeccAnnex: string | null; eeccCashFlow: string | null; eeccRelatedParty: boolean;
    eeccResourceType: string | null; eeccExpenseDestination: string | null;
}): EeccAttributes {
    return {
        espGroup: r.eeccEspGroup as EspGroup | null, termClass: r.eeccTermClass as TermClass | null, monetary: r.eeccMonetary,
        erGroup: r.eeccErGroup as ErGroup | null, expenseFunction: r.eeccExpenseFunction as ExpenseFunction | null,
        expenseNature: r.eeccExpenseNature as ExpenseNature | null, annex: r.eeccAnnex as Annex | null, cashFlow: r.eeccCashFlow as CashFlowClass | null,
        relatedParty: r.eeccRelatedParty,
        resourceType: r.eeccResourceType as ResourceType | null, expenseDestination: r.eeccExpenseDestination as ExpenseDestination | null,
    };
}
