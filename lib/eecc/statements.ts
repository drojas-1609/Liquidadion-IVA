/**
 * Estados contables básicos — etapa EECC E4a.
 * Lógica pura: arma el estado de situación patrimonial, el estado de resultados,
 * las notas de composición de rubros y de resultados financieros y por tenencia,
 * y los controles cruzados que dependen sólo de ellos.
 *
 * Fuente (especificación v1.2 del estudio, secciones 8.2, 8.3, 8.7 y 10):
 *  · Saldos al cierre del libro AJUSTADO (moneda homogénea de cierre): apertura
 *    ajustada + movimientos del ejercicio + asiento de AXI registrado.
 *  · Cada cuenta se ubica por sus atributos (lib/eecc/catalog.ts). Una cuenta con
 *    saldo y sin el atributo que hace falta bloquea (principio P1: no inventar).
 *  · Corriente / no corriente según el atributo de la cuenta; «según plazo» va a
 *    corriente con aviso mientras no haya vencimientos cargados (8.2: sin
 *    fundamento, una deuda va como corriente).
 *  · Estado de resultados con los renglones del CENCyA 27; los gastos de
 *    financiación se exponen dentro de resultados financieros y por tenencia
 *    (una línea, con composición en nota).
 *  · Comparativo: cifras del ejercicio anterior en su moneda de cierre (armadas
 *    por la app o leídas del PDF del EECC anterior y revisadas por el contador),
 *    reexpresadas a la moneda de cierre actual con el coeficiente de índices.
 *    Cada renglón se reexpresa y redondea por separado; la diferencia de
 *    redondeo que eso produce en el patrimonio neto se informa.
 *
 * Convención de entrada: saldo deudor positivo (Debe − Haber). En la salida,
 * activo, pasivo y patrimonio se exponen en positivo; en resultados, las
 * ganancias en positivo y las pérdidas en negativo.
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import {
    ASSET_GROUPS, LIABILITY_GROUPS, espGroupLabel, isEquityGroup,
    type ErGroup, type EspGroup, type ExpenseDestination, type ExpenseNature, type ResourceType, type TermClass,
} from "./catalog";

type Dec = Prisma.Decimal;

export interface StmtAccount {
    id: string; code: string; name: string; imputable: boolean;
    espGroup: EspGroup | null; termClass: TermClass | null; erGroup: ErGroup | null; expenseNature: ExpenseNature | null;
    /** Entidades sin fines de lucro (CENCyA 28). */
    resourceType?: ResourceType | null; expenseDestination?: ExpenseDestination | null;
}
export interface StmtBalance { accountId: string; amount: Dec }

/** Rubros de activo y pasivo en el orden del ESP. */
export const ESP_ASSET_ORDER: readonly EspGroup[] = ASSET_GROUPS;
export const ESP_LIABILITY_ORDER: readonly EspGroup[] = LIABILITY_GROUPS;
export type Term = "CURRENT" | "NON_CURRENT";

/** Renglones del estado de resultados (los gastos de financiación van dentro de FIN_HOLDING). */
export const ER_LINES = ["SALES", "COST", "SELLING", "ADMIN", "OTHER_INCOME_EXPENSE", "FIN_HOLDING", "INCOME_TAX"] as const;
/**
 * Renglones del estado de recursos y gastos (CENCyA 28): recursos por tipo,
 * gastos ordinarios por destino, gastos de los bienes consumidos o vendidos y
 * servicios prestados (Anexo VII), administración, otros gastos operativos y
 * depreciaciones (Anexo VIII), resultados financieros, otros ingresos y egresos
 * e impuesto a las ganancias.
 */
export const ESFL_ER_LINES = [
    "RES_GENERAL", "RES_SPECIFIC", "RES_SUNDRY", "RES_SUBSIDY", "ORD_GENERAL", "ORD_SPECIFIC", "ORD_SUNDRY", "COST",
    "ADMIN", "SELLING", "DEPRECIATION", "FIN_HOLDING", "OTHER_INCOME_EXPENSE", "INCOME_TAX",
] as const;
export type ErLine = (typeof ER_LINES)[number] | (typeof ESFL_ER_LINES)[number];
/** Todos los renglones de ambos modelos (para leer comparativos guardados). */
export const ALL_ER_LINES: readonly ErLine[] = [...new Set<ErLine>([...ER_LINES, ...ESFL_ER_LINES])];
export const erLinesFor = (nonProfit: boolean): readonly ErLine[] => (nonProfit ? ESFL_ER_LINES : ER_LINES);
export const ER_LINE_LABEL: Record<ErLine, string> = {
    SALES: "Ingresos por ventas y servicios",
    COST: "Costo de los bienes vendidos y servicios prestados",
    SELLING: "Gastos de comercialización",
    ADMIN: "Gastos de administración",
    OTHER_INCOME_EXPENSE: "Otros ingresos y egresos",
    FIN_HOLDING: "Resultados financieros y por tenencia, incluido el RECPAM",
    INCOME_TAX: "Impuesto a las ganancias",
    RES_GENERAL: "Recursos para fines generales", RES_SPECIFIC: "Recursos para fines específicos", RES_SUNDRY: "Recursos diversos",
    RES_SUBSIDY: "Subsidios recibidos", ORD_GENERAL: "Gastos para fines generales", ORD_SPECIFIC: "Gastos para fines específicos",
    ORD_SUNDRY: "Gastos diversos", DEPRECIATION: "Depreciaciones de bienes de uso y amortización de intangibles",
};
const ER_LINE_LABEL_ESFL: Partial<Record<ErLine, string>> = {
    COST: "Gastos por productos consumidos o vendidos o servicios prestados", SELLING: "Otros gastos operativos",
    FIN_HOLDING: "Otros resultados financieros y por tenencia (incluido el resultado por los cambios en el poder adquisitivo de la moneda)",
    OTHER_INCOME_EXPENSE: "Otros ingresos y egresos",
};
export const erLineLabel = (l: ErLine, nonProfit: boolean): string => (nonProfit ? ER_LINE_LABEL_ESFL[l] : undefined) ?? ER_LINE_LABEL[l];
// ORDINARY es del modelo CENCyA 28: en una entidad con fines de lucro lo rechaza la validación y la información faltante;
// si igual llegara, se suma a los gastos operativos para no perder el saldo.
export const erLineOf = (g: ErGroup): ErLine => (g === "FINANCING" ? "FIN_HOLDING" : g === "ORDINARY" ? "SELLING" : g);
const RES_LINE: Record<ResourceType, ErLine> = { GENERAL: "RES_GENERAL", SPECIFIC: "RES_SPECIFIC", SUNDRY: "RES_SUNDRY", SUBSIDY: "RES_SUBSIDY" };
const ORD_LINE: Record<ExpenseDestination, ErLine> = { GENERAL: "ORD_GENERAL", SPECIFIC: "ORD_SPECIFIC", SUNDRY: "ORD_SUNDRY" };
/**
 * Renglón de una cuenta de resultado según el modelo. En CENCyA 28 los recursos
 * van por tipo, los gastos ordinarios por destino y las depreciaciones de
 * administración y otros gastos operativos en su propio renglón. `null`: falta
 * el tipo de recurso o el destino del gasto.
 */
export function erLineFor(a: Pick<StmtAccount, "erGroup" | "expenseNature" | "resourceType" | "expenseDestination">, nonProfit: boolean): ErLine | null {
    const g = a.erGroup!;
    if (!nonProfit) return erLineOf(g);
    if (g === "SALES") return a.resourceType ? RES_LINE[a.resourceType] : null;
    if (g === "ORDINARY") return a.expenseDestination ? ORD_LINE[a.expenseDestination] : null;
    if (g === "FINANCING" || g === "FIN_HOLDING") return "FIN_HOLDING";
    if ((g === "ADMIN" || g === "SELLING") && a.expenseNature === "DEPRECIATION") return "DEPRECIATION";
    return g;
}

/** Componentes de la nota de resultados financieros y por tenencia. */
export const RFYT_COMPONENTS = ["INTEREST", "HOLDING", "RECPAM", "OTHER"] as const;
export type RfytComponent = (typeof RFYT_COMPONENTS)[number];
export const RFYT_LABEL: Record<RfytComponent, string> = {
    INTEREST: "Intereses y gastos financieros",
    HOLDING: "Resultados por tenencia",
    RECPAM: "Resultado por exposición al cambio en el poder adquisitivo de la moneda (RECPAM)",
    OTHER: "Otros resultados financieros",
};

/** Cifras del ejercicio anterior, tal como se presentaron (en su moneda de cierre). */
export interface ComparativeFigures {
    source: "APP" | "PDF";
    endDate: string;
    /** Índice del cierre actual ÷ índice del cierre anterior. */
    coefficient: Dec;
    esp: { group: EspGroup; term: Term; amount: Dec }[];
    /** Patrimonio neto total presentado. */
    equity: Dec;
    er: { line: ErLine; amount: Dec }[];
    /** Composición por cuenta (sólo si el ejercicio anterior está en la app). */
    composition?: { group: EspGroup; term: Term; accountId?: string | null; label: string; amount: Dec }[];
    rfyt?: { component: RfytComponent; amount: Dec }[];
}

export interface StmtInput {
    fiscalYear: { startDate: string; endDate: string };
    accounts: StmtAccount[];
    balances: StmtBalance[];
    axi: { posted: boolean; stale: boolean; recpamAccountId: string | null };
    /** Cuentas de resultado por tenencia (p. ej., la de valuación de inversiones). */
    holdingAccountIds: string[];
    comparative: ComparativeFigures | null;
    /** El ejercicio necesita comparativo (no es el primero de la entidad). */
    comparativeRequired: boolean;
    /** Entidad sin fines de lucro: estado de recursos y gastos y leyendas de CENCyA 28. */
    nonProfit?: boolean;
}

export interface StmtIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface EspRow { group: EspGroup; term: Term; label: string; ref: string; current: Dec; prior: Dec | null }
export interface EspSection { rows: EspRow[]; total: Dec; priorTotal: Dec | null }
export interface ErRow { key: ErLine | "GROSS" | "PRE_TAX" | "RESULT"; label: string; ref: string; subtotal: boolean; current: Dec; prior: Dec | null }
export interface NoteLine { accountId: string | null; label: string; current: Dec; prior: Dec | null }
export interface CompositionNote { number: string; group: EspGroup; term: Term; title: string; lines: NoteLine[]; total: Dec; priorTotal: Dec | null }
export interface RfytNote {
    number: string; lines: { component: RfytComponent; label: string; current: Dec; prior: Dec | null }[]; total: Dec; priorTotal: Dec | null;
    /** El comparativo trae el desglose por componente (sólo si el ejercicio anterior está en la app). */
    priorBreakdown: boolean;
}
export interface StmtControl { code: string; label: string; ok: boolean; difference: Dec; detail: string }

export interface StmtResult {
    /** FL = CENCyA 27 (con fines de lucro); ESFL = CENCyA 28. */
    model: "FL" | "ESFL";
    assets: { current: EspSection; nonCurrent: EspSection; total: Dec; priorTotal: Dec | null };
    liabilities: { current: EspSection; nonCurrent: EspSection; total: Dec; priorTotal: Dec | null };
    equity: { current: Dec; prior: Dec | null; priorRounding: Dec };
    liabilitiesAndEquity: { current: Dec; prior: Dec | null };
    er: ErRow[];
    result: { current: Dec; prior: Dec | null };
    compositionNotes: CompositionNote[];
    rfytNote: RfytNote;
    comparative: { source: "APP" | "PDF"; endDate: string; coefficient: Dec } | null;
    controls: StmtControl[];
    issues: StmtIssue[];
    blocked: boolean;
}

const label = (a: StmtAccount) => `${a.code} ${a.name}`;
const isAsset = (g: EspGroup) => ASSET_GROUPS.includes(g);
const isLiability = (g: EspGroup) => LIABILITY_GROUPS.includes(g);
const key = (g: EspGroup, t: Term) => `${g}:${t}`;
const restate = (amount: Dec, coef: Dec) => roundMoney(D(amount).mul(coef));
const fmtDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Componente de RFyT de una cuenta de resultados financieros o de financiación. */
export function rfytComponentOf(a: StmtAccount, recpamAccountId: string | null, holding: ReadonlySet<string>): RfytComponent {
    if (a.id === recpamAccountId) return "RECPAM";
    if (holding.has(a.id)) return "HOLDING";
    if (a.erGroup === "FINANCING" || a.expenseNature === "INTEREST" || a.expenseNature === "BANK_EXPENSES") return "INTEREST";
    return "OTHER";
}

/** Referencia del rubro a su nota o anexo (numeración provisoria de E4a: composición en la nota 4). */
function refFor(group: EspGroup, noteNumber: string, nonProfit: boolean): string {
    const annex: Partial<Record<EspGroup, string>> = nonProfit
        ? { FIXED_ASSETS: "Anexo III", INTANGIBLES: "Anexo V" }
        : { INVESTMENTS: "Anexo VI", INVENTORIES: "Anexo III", FIXED_ASSETS: "Anexo I", INTANGIBLES: "Anexo II" };
    return annex[group] ? `Nota ${noteNumber} y ${annex[group]}` : `Nota ${noteNumber}`;
}

export function computeStatements(input: StmtInput): StmtResult {
    const issues: StmtIssue[] = [];
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const holding = new Set(input.holdingAccountIds);
    const np = input.nonProfit ?? false;
    const erLineList = erLinesFor(np);

    if (!input.axi.posted) issues.push({ level: "BLOCK", code: "AXI_NOT_POSTED", message: "Falta registrar el ajuste por inflación del ejercicio: los estados se exponen en moneda homogénea." });
    else if (input.axi.stale) issues.push({ level: "BLOCK", code: "AXI_STALE", message: "Hubo cambios después de registrar el ajuste por inflación: recalculalo y registralo de nuevo." });

    // Saldos por cuenta (sólo los distintos de cero).
    const balance = new Map<string, Dec>();
    for (const b of input.balances) balance.set(b.accountId, D(balance.get(b.accountId) ?? ZERO).add(b.amount));

    const espAmounts = new Map<string, { group: EspGroup; term: Term; lines: NoteLine[] }>();
    const erAmounts = new Map<ErLine, Dec>(erLineList.map((l) => [l, ZERO]));
    const rfyt = new Map<RfytComponent, Dec>(RFYT_COMPONENTS.map((c) => [c, ZERO]));
    let equityAccounts = ZERO;
    let resultAccounts = ZERO;

    const sortedIds = [...balance.keys()].sort((a, b) => (byId.get(a)?.code ?? a).localeCompare(byId.get(b)?.code ?? b, "es", { numeric: true }));
    for (const id of sortedIds) {
        const amount = balance.get(id)!;
        if (amount.isZero()) continue;
        const a = byId.get(id);
        if (!a) { issues.push({ level: "BLOCK", code: "ACCOUNT_UNKNOWN", message: `Hay saldo en una cuenta que no está en el plan (${id}).` }); continue; }
        if (!a.espGroup) { issues.push({ level: "BLOCK", code: "NO_ESP_GROUP", message: `INFORMACIÓN FALTANTE: rubro de exposición de la cuenta ${label(a)}, que tiene saldo.`, accountId: id }); continue; }
        if (a.espGroup === "RESULT") {
            resultAccounts = resultAccounts.add(amount);
            if (!a.erGroup) { issues.push({ level: "BLOCK", code: "NO_ER_GROUP", message: `INFORMACIÓN FALTANTE: renglón del estado de ${np ? "recursos y gastos" : "resultados"} de la cuenta ${label(a)}.`, accountId: id }); continue; }
            const line = erLineFor(a, np);
            if (!line) {
                const what = a.erGroup === "SALES" ? "tipo de recurso (fines generales, específicos, diversos o subsidios)" : "destino del gasto ordinario";
                issues.push({ level: "BLOCK", code: a.erGroup === "SALES" ? "NO_RESOURCE_TYPE" : "NO_EXPENSE_DESTINATION", message: `INFORMACIÓN FALTANTE: ${what} de la cuenta ${label(a)}.`, accountId: id });
                continue;
            }
            if (!erAmounts.has(line)) { issues.push({ level: "BLOCK", code: "ER_LINE_MODEL", message: `La cuenta ${label(a)} tiene un renglón que no es del modelo de la entidad: revisá sus atributos.`, accountId: id }); continue; }
            erAmounts.set(line, erAmounts.get(line)!.sub(amount));
            if (line === "FIN_HOLDING") {
                const c = rfytComponentOf(a, input.axi.recpamAccountId, holding);
                rfyt.set(c, rfyt.get(c)!.sub(amount));
            }
            continue;
        }
        if (isEquityGroup(a.espGroup)) { equityAccounts = equityAccounts.sub(amount); continue; }
        let term: Term;
        if (a.termClass === "CURRENT" || a.termClass === "NON_CURRENT") term = a.termClass;
        else if (a.termClass === "BY_MATURITY") {
            term = "CURRENT";
            issues.push({ level: "WARN", code: "BY_MATURITY_AS_CURRENT", message: `La cuenta ${label(a)} se clasifica «según plazo» y no hay vencimientos cargados: se expone como corriente.`, accountId: id });
        } else { issues.push({ level: "BLOCK", code: "NO_TERM_CLASS", message: `INFORMACIÓN FALTANTE: clasificación corriente / no corriente de la cuenta ${label(a)}.`, accountId: id }); continue; }
        const presented = isAsset(a.espGroup) ? amount : amount.neg();
        if (presented.isNegative()) {
            issues.push({ level: "WARN", code: "CONTRA_BALANCE", message: `La cuenta ${label(a)} tiene saldo ${isAsset(a.espGroup) ? "acreedor en un rubro de activo" : "deudor en un rubro de pasivo"}: revisá si corresponde reclasificarla.`, accountId: id });
        }
        const k = key(a.espGroup, term);
        const slot = espAmounts.get(k) ?? { group: a.espGroup, term, lines: [] };
        slot.lines.push({ accountId: id, label: a.name, current: presented, prior: null });
        espAmounts.set(k, slot);
    }

    // Comparativo.
    const comp = input.comparative;
    if (!comp && input.comparativeRequired) {
        issues.push({ level: "BLOCK", code: "NO_COMPARATIVE", message: "INFORMACIÓN FALTANTE: cifras del ejercicio anterior (subí el PDF del EECC anterior o cargá el ejercicio anterior en la app)." });
    }
    const coef = comp?.coefficient ?? null;
    const priorEsp = new Map<string, Dec>();
    if (comp) {
        for (const r of comp.esp) {
            const k = key(r.group, r.term);
            priorEsp.set(k, D(priorEsp.get(k) ?? ZERO).add(restate(r.amount, coef!)));
            if (!espAmounts.has(k)) espAmounts.set(k, { group: r.group, term: r.term, lines: [] });
        }
    }

    // Notas de composición (nota 4) y renglones del ESP.
    const order = (g: EspGroup) => [...ESP_ASSET_ORDER, ...ESP_LIABILITY_ORDER].indexOf(g);
    const slots = [...espAmounts.values()].sort((a, b) =>
        (isAsset(a.group) ? 0 : 1) - (isAsset(b.group) ? 0 : 1) || (a.term === b.term ? 0 : a.term === "CURRENT" ? -1 : 1) || order(a.group) - order(b.group));
    const notes: CompositionNote[] = [];
    const rows: EspRow[] = [];
    slots.forEach((slot, i) => {
        const number = `4.${i + 1}`;
        const k = key(slot.group, slot.term);
        const current = sum(slot.lines.map((l) => l.current));
        let prior: Dec | null = comp ? (priorEsp.get(k) ?? ZERO) : null;
        let lines = slot.lines;
        if (comp?.composition) {
            const priorLines = comp.composition.filter((c) => c.group === slot.group && c.term === slot.term);
            // Por cuenta, no por nombre: dos cuentas del mismo rubro pueden llamarse igual.
            const lineKey = (accountId: string | null | undefined, lbl: string) => (accountId ? `id:${accountId}` : `label:${lbl}`);
            const merged = new Map<string, NoteLine>(lines.map((l) => [lineKey(l.accountId, l.label), { ...l, prior: ZERO }]));
            // Sin cuenta (cifras viejas), se busca por rótulo sólo si hay una única cuenta con ese nombre.
            const byLabel = (lbl: string) => { const ks = lines.filter((l) => l.label === lbl); return ks.length === 1 ? lineKey(ks[0].accountId, lbl) : null; };
            for (const p of priorLines) {
                const k2 = p.accountId ? lineKey(p.accountId, p.label) : (byLabel(p.label) ?? lineKey(null, p.label));
                const m = merged.get(k2) ?? { accountId: p.accountId ?? null, label: p.label, current: ZERO, prior: ZERO };
                m.prior = D(m.prior ?? ZERO).add(restate(p.amount, coef!));
                merged.set(k2, m);
            }
            lines = [...merged.values()];
            prior = sum(lines.map((l) => l.prior ?? ZERO));
        } else if (comp) {
            lines = [...lines.map((l) => ({ ...l, prior: ZERO })), ...(prior && !prior.isZero() ? [{ accountId: null, label: `Saldo al ${fmtDate(comp.endDate)} según EECC del ejercicio anterior`, current: ZERO, prior }] : [])];
        }
        const title = `${espGroupLabel(slot.group, np)}${slot.term === "NON_CURRENT" ? " (no corriente)" : ""}`;
        notes.push({ number, group: slot.group, term: slot.term, title, lines, total: current, priorTotal: prior });
        rows.push({ group: slot.group, term: slot.term, label: espGroupLabel(slot.group, np), ref: refFor(slot.group, number, np), current, prior });
    });

    const section = (pred: (r: EspRow) => boolean): EspSection => {
        const rs = rows.filter(pred);
        return { rows: rs, total: sum(rs.map((r) => r.current)), priorTotal: comp ? sum(rs.map((r) => r.prior ?? ZERO)) : null };
    };
    const assetsCurrent = section((r) => isAsset(r.group) && r.term === "CURRENT");
    const assetsNon = section((r) => isAsset(r.group) && r.term === "NON_CURRENT");
    const liabCurrent = section((r) => isLiability(r.group) && r.term === "CURRENT");
    const liabNon = section((r) => isLiability(r.group) && r.term === "NON_CURRENT");
    const assetsTotal = assetsCurrent.total.add(assetsNon.total);
    const liabTotal = liabCurrent.total.add(liabNon.total);
    const assetsPrior = comp ? assetsCurrent.priorTotal!.add(assetsNon.priorTotal!) : null;
    const liabPrior = comp ? liabCurrent.priorTotal!.add(liabNon.priorTotal!) : null;

    // Estado de resultados (o de recursos y gastos).
    const priorEr = new Map<ErLine, Dec>(erLineList.map((l) => [l, ZERO]));
    if (comp) for (const r of comp.er) if (priorEr.has(r.line)) priorEr.set(r.line, priorEr.get(r.line)!.add(restate(r.amount, coef!)));
    else if (!r.amount.isZero()) issues.push({ level: "BLOCK", code: "COMPARATIVE_MODEL", message: `El comparativo trae el renglón «${ER_LINE_LABEL[r.line]}», que no es del modelo de la entidad: revisá el comparativo.` });
    const cur = (l: ErLine) => erAmounts.get(l)!;
    const pri = (l: ErLine) => (comp ? priorEr.get(l)! : null);
    const add = (...xs: (Dec | null)[]) => (xs.some((x) => x === null) ? null : sum(xs as Dec[]));
    const sumCur = (ls: readonly ErLine[]) => sum(ls.map(cur));
    const sumPri = (ls: readonly ErLine[]) => add(...ls.map(pri));
    const line = (l: ErLine, ref = ""): ErRow => ({ key: l, label: erLineLabel(l, np), ref, subtotal: false, current: cur(l), prior: pri(l) });
    const nonZero = (l: ErLine) => !cur(l).isZero() || !(pri(l) ?? ZERO).isZero();
    let er: ErRow[];
    let result: Dec, resultP: Dec | null;
    if (!np) {
        const gross = cur("SALES").add(cur("COST"));
        const grossP = add(pri("SALES"), pri("COST"));
        const preTax = sum([gross, cur("SELLING"), cur("ADMIN"), cur("OTHER_INCOME_EXPENSE"), cur("FIN_HOLDING")]);
        const preTaxP = add(grossP, pri("SELLING"), pri("ADMIN"), pri("OTHER_INCOME_EXPENSE"), pri("FIN_HOLDING"));
        result = preTax.add(cur("INCOME_TAX"));
        resultP = add(preTaxP, pri("INCOME_TAX"));
        er = [
            line("SALES"),
            line("COST", "Anexo III"),
            { key: "GROSS", label: gross.isNegative() ? "Pérdida bruta" : "Ganancia bruta", ref: "", subtotal: true, current: gross, prior: grossP },
            line("SELLING", "Anexo IV"),
            line("ADMIN", "Anexo IV"),
            ...(nonZero("OTHER_INCOME_EXPENSE") ? [line("OTHER_INCOME_EXPENSE")] : []),
            line("FIN_HOLDING", "Nota 5"),
            { key: "PRE_TAX", label: "Ganancia (pérdida) antes del impuesto a las ganancias", ref: "", subtotal: true, current: preTax, prior: preTaxP },
            line("INCOME_TAX"),
            { key: "RESULT", label: "Ganancia (pérdida) del ejercicio", ref: "", subtotal: true, current: result, prior: resultP },
        ];
    } else {
        // CENCyA 28: superávit bruto = recursos + gastos ordinarios + gastos de lo consumido o vendido; los renglones sin importe no se exponen.
        const grossLines: ErLine[] = ["RES_GENERAL", "RES_SPECIFIC", "RES_SUNDRY", "RES_SUBSIDY", "ORD_GENERAL", "ORD_SPECIFIC", "ORD_SUNDRY", "COST"];
        const gross = sumCur(grossLines), grossP = sumPri(grossLines);
        const opLines: ErLine[] = ["ADMIN", "SELLING", "DEPRECIATION", "FIN_HOLDING", "OTHER_INCOME_EXPENSE"];
        const preTax = gross.add(sumCur(opLines)), preTaxP = add(grossP, sumPri(opLines));
        result = preTax.add(cur("INCOME_TAX"));
        resultP = add(preTaxP, pri("INCOME_TAX"));
        const ref: Partial<Record<ErLine, string>> = {
            RES_GENERAL: "Anexo IX", RES_SPECIFIC: "Anexo IX", RES_SUNDRY: "Anexo IX", RES_SUBSIDY: "Anexo IX",
            ORD_GENERAL: "Anexo VIII", ORD_SPECIFIC: "Anexo VIII", ORD_SUNDRY: "Anexo VIII", COST: "Anexo VII",
            ADMIN: "Anexo VIII", SELLING: "Anexo VIII", DEPRECIATION: "Anexo VIII", FIN_HOLDING: "Nota 5",
        };
        const shown = (ls: readonly ErLine[]) => ls.filter(nonZero).map((l) => line(l, ref[l] ?? ""));
        er = [
            ...shown(grossLines),
            { key: "GROSS", label: "Superávit (déficit) bruto", ref: "", subtotal: true, current: gross, prior: grossP },
            ...shown(opLines),
            { key: "PRE_TAX", label: "Superávit (déficit) antes del impuesto a las ganancias", ref: "", subtotal: true, current: preTax, prior: preTaxP },
            ...shown(["INCOME_TAX"]),
            { key: "RESULT", label: "Superávit (déficit) del ejercicio", ref: "", subtotal: true, current: result, prior: resultP },
        ];
    }

    // Patrimonio neto: cuentas de PN + resultado del ejercicio.
    const equity = equityAccounts.add(result);
    let equityPrior: Dec | null = null;
    let priorRounding = ZERO;
    if (comp) {
        const restatedEquity = restate(comp.equity, coef!);
        const residual = assetsPrior!.sub(liabPrior!);
        priorRounding = residual.sub(restatedEquity);
        equityPrior = restatedEquity.add(priorRounding);
        if (!priorRounding.isZero()) {
            const cents = rows.length + 1;
            const level = priorRounding.abs().greaterThan(D(cents).div(100)) ? "BLOCK" : "WARN";
            issues.push({ level, code: level === "BLOCK" ? "COMPARATIVE_UNBALANCED" : "COMPARATIVE_ROUNDING", message: level === "BLOCK"
                ? `Las cifras del ejercicio anterior no cuadran: activo − pasivo difiere del patrimonio neto en ${priorRounding.toFixed(2)} (más que el redondeo de la reexpresión). Revisá el comparativo.`
                : `Redondeo de la reexpresión del comparativo: ${priorRounding.toFixed(2)} imputado al patrimonio neto anterior.` });
        }
    }

    // Nota de resultados financieros y por tenencia.
    // Sin desglose del ejercicio anterior (comparativo leído del PDF), la nota muestra sólo su total.
    const priorRfyt = new Map<RfytComponent, Dec>(RFYT_COMPONENTS.map((c) => [c, ZERO]));
    const priorBroken = !!comp?.rfyt;
    if (comp?.rfyt) for (const r of comp.rfyt) priorRfyt.set(r.component, priorRfyt.get(r.component)!.add(restate(r.amount, coef!)));
    const rfytLines = RFYT_COMPONENTS
        .map((c) => ({ component: c, label: RFYT_LABEL[c], current: rfyt.get(c)!, prior: priorBroken ? priorRfyt.get(c)! : null }))
        .filter((l) => !l.current.isZero() || !(l.prior ?? ZERO).isZero());
    const rfytNote: RfytNote = {
        number: "5", lines: rfytLines, total: sum(rfytLines.map((l) => l.current)),
        priorTotal: !comp ? null : priorBroken ? sum(rfytLines.map((l) => l.prior ?? ZERO)) : pri("FIN_HOLDING")!,
        priorBreakdown: priorBroken,
    };

    // Controles cruzados (tolerancia $0,00).
    const controls: StmtControl[] = [];
    const ctl = (code: string, labelText: string, a: Dec, b: Dec, detail: string) =>
        controls.push({ code, label: labelText, ok: a.sub(b).isZero(), difference: a.sub(b), detail });
    ctl("X1", "Activo = Pasivo + Patrimonio neto (actual)", assetsTotal, liabTotal.add(equity), `${assetsTotal.toFixed(2)} vs ${liabTotal.add(equity).toFixed(2)}`);
    if (comp) ctl("X1", "Activo = Pasivo + Patrimonio neto (comparativo)", assetsPrior!, liabPrior!.add(equityPrior!), `${assetsPrior!.toFixed(2)} vs ${liabPrior!.add(equityPrior!).toFixed(2)}`);
    for (const n of notes) {
        const row = rows.find((r) => r.group === n.group && r.term === n.term)!;
        ctl("X2", `${n.title}: rubro = Nota ${n.number} (actual)`, row.current, sum(n.lines.map((l) => l.current)), "");
        if (comp) ctl("X2", `${n.title}: rubro = Nota ${n.number} (comparativo)`, row.prior ?? ZERO, sum(n.lines.map((l) => l.prior ?? ZERO)), "");
    }
    ctl("X3", np ? "Superávit (déficit) del estado de recursos y gastos = el incluido en el patrimonio neto" : "Resultado del estado de resultados = resultado incluido en el patrimonio neto", result, resultAccounts.neg(), "");
    ctl("X9", "Nota 5 = renglón de resultados financieros y por tenencia (actual)", rfytNote.total, cur("FIN_HOLDING"), "");
    if (comp) ctl("X9", "Nota 5 = renglón de resultados financieros y por tenencia (comparativo)", rfytNote.priorTotal!, pri("FIN_HOLDING")!, "");
    for (const c of controls) {
        if (!c.ok) issues.push({ level: "BLOCK", code: `CONTROL_${c.code}`, message: `Control ${c.code} no cumplido: ${c.label} (diferencia ${c.difference.toFixed(2)}).` });
    }

    return {
        model: np ? "ESFL" : "FL",
        assets: { current: assetsCurrent, nonCurrent: assetsNon, total: assetsTotal, priorTotal: assetsPrior },
        liabilities: { current: liabCurrent, nonCurrent: liabNon, total: liabTotal, priorTotal: liabPrior },
        equity: { current: equity, prior: equityPrior, priorRounding },
        liabilitiesAndEquity: { current: liabTotal.add(equity), prior: comp ? liabPrior!.add(equityPrior!) : null },
        er,
        result: { current: result, prior: resultP },
        compositionNotes: notes,
        rfytNote,
        comparative: comp ? { source: comp.source, endDate: comp.endDate, coefficient: comp.coefficient } : null,
        controls,
        issues,
        blocked: issues.some((i) => i.level === "BLOCK"),
    };
}

const s = (x: Dec | null) => (x === null ? null : x.toFixed(2));

/** Versión serializable (importes como texto con dos decimales). */
export function serializeStatements(r: StmtResult) {
    const sec = (x: EspSection) => ({ rows: x.rows.map((row) => ({ ...row, current: s(row.current)!, prior: s(row.prior) })), total: s(x.total)!, priorTotal: s(x.priorTotal) });
    return {
        model: r.model,
        assets: { current: sec(r.assets.current), nonCurrent: sec(r.assets.nonCurrent), total: s(r.assets.total)!, priorTotal: s(r.assets.priorTotal) },
        liabilities: { current: sec(r.liabilities.current), nonCurrent: sec(r.liabilities.nonCurrent), total: s(r.liabilities.total)!, priorTotal: s(r.liabilities.priorTotal) },
        equity: { current: s(r.equity.current)!, prior: s(r.equity.prior), priorRounding: s(r.equity.priorRounding)! },
        liabilitiesAndEquity: { current: s(r.liabilitiesAndEquity.current)!, prior: s(r.liabilitiesAndEquity.prior) },
        er: r.er.map((row) => ({ ...row, current: s(row.current)!, prior: s(row.prior) })),
        result: { current: s(r.result.current)!, prior: s(r.result.prior) },
        compositionNotes: r.compositionNotes.map((n) => ({ ...n, lines: n.lines.map((l) => ({ ...l, current: s(l.current)!, prior: s(l.prior) })), total: s(n.total)!, priorTotal: s(n.priorTotal) })),
        rfytNote: { ...r.rfytNote, lines: r.rfytNote.lines.map((l) => ({ ...l, current: s(l.current)!, prior: s(l.prior) })), total: s(r.rfytNote.total)!, priorTotal: s(r.rfytNote.priorTotal) },
        comparative: r.comparative ? { ...r.comparative, coefficient: r.comparative.coefficient.toFixed(6) } : null,
        controls: r.controls.map((c) => ({ ...c, difference: s(c.difference)! })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type StmtPaper = ReturnType<typeof serializeStatements>;
