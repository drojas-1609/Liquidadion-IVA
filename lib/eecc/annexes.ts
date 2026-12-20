/**
 * Anexos I, II, III, IV y VI de los estados contables — etapa EECC E4b.
 * Entidades sin fines de lucro (CENCyA 28, E6b): los mismos papeles se exponen
 * como Anexos III, V, VII y VIII (columnas por renglón del estado de recursos y
 * gastos), y se agrega el Anexo IX (recursos por cuenta y tipo).
 * Lógica pura, sin base de datos.
 *
 * Fuente (especificación v1.2 del estudio, 8.6 y controles X5–X8 y X12):
 *  · I y II (bienes de uso, intangibles): del papel de amortizaciones registrado
 *    (E3a), en moneda de cierre. El neto anterior es el neto al inicio reexpresado.
 *  · III (costo): existencia inicial + compras − existencia final = costo de las
 *    mercaderías vendidas; + costo de los servicios (columna Costo del Anexo IV)
 *    = costo del estado de resultados. Las compras surgen por diferencia
 *    (CMV + existencia final − existencia inicial), que es la identidad del
 *    método de diferencia de inventarios de E3b.
 *  · IV (gastos por naturaleza y función): filas = naturaleza del gasto, columnas
 *    = costo, comercialización y administración (los gastos de financiación van
 *    en la nota de resultados financieros). Una cuenta con saldo sin naturaleza
 *    bloquea.
 *  · VI (inversiones): de la planilla de inversiones registrada (E3c): valor de
 *    cotización y valor contable por inversión; costo reexpresado por cuenta.
 *
 * Importes en positivo (los gastos y costos como importes positivos).
 */
import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { EXPENSE_NATURES, EXPENSE_NATURE_LABEL, RESOURCE_TYPES, RESOURCE_TYPE_LABEL, type ErGroup, type EspGroup, type ExpenseFunction, type ExpenseNature, type ResourceType } from "./catalog";

type Dec = Prisma.Decimal;

export interface AnnexAccount {
    id: string; code: string; name: string;
    espGroup: EspGroup | null; erGroup: ErGroup | null; expenseFunction: ExpenseFunction | null; expenseNature: ExpenseNature | null;
    resourceType?: ResourceType | null;
}
export interface FaFiguresIn {
    costStart: Dec; additions: Dec; disposals: Dec; costEnd: Dec;
    accumStart: Dec; accumDisposals: Dec; depreciation: Dec; accumEnd: Dec;
    netEnd: Dec; netStart: Dec;
}
export type ModuleStatus = "NONE" | "PROPOSED" | "POSTED";
export interface InvestmentIn {
    accountId: string; description: string; kindLabel: string; currency: string;
    quantity: Dec; unitPrice: Dec; exchangeRate: Dec | null; maturityDate: string | null; value: Dec;
}
/** Importes de los estados que controlan los anexos (como se exponen: activos en positivo, costos y gastos en negativo). */
export interface StatementAmounts {
    esp: Record<"FIXED_ASSETS" | "INTANGIBLES" | "INVENTORIES" | "INVESTMENTS", { current: Dec; prior: Dec | null }>;
    er: Record<"COST" | "SELLING" | "ADMIN", { current: Dec; prior: Dec | null }>;
    /** Entidades sin fines de lucro: renglones del estado de recursos y gastos que controlan los Anexos VIII y IX. */
    esfl?: {
        ordinary: { current: Dec; prior: Dec | null }; depreciation: { current: Dec; prior: Dec | null };
        resources: Record<ResourceType, { current: Dec; prior: Dec | null }>;
    };
}
export const ANNEX3_KEYS = ["OPENING_STOCK", "PURCHASES", "CLOSING_STOCK", "CMV", "SERVICES", "TOTAL"] as const;
export type Annex3Key = (typeof ANNEX3_KEYS)[number];
export const IV_COLUMNS = ["COST", "SELLING", "ADMIN"] as const;
/** Columnas del Anexo VIII (CENCyA 28): por renglón del estado de recursos y gastos. */
export const ESFL_IV_COLUMNS = ["COST", "ORDINARY", "ADMIN", "SELLING"] as const;
export type IvColumn = (typeof IV_COLUMNS)[number] | (typeof ESFL_IV_COLUMNS)[number];
const ALL_IV_COLUMNS: readonly IvColumn[] = ["COST", "ORDINARY", "SELLING", "ADMIN"];
export const IV_COLUMN_LABEL: Record<IvColumn, string> = { COST: "Costo", SELLING: "Comercialización", ADMIN: "Administración", ORDINARY: "Gastos ordinarios" };
const IV_COLUMN_LABEL_ESFL: Record<IvColumn, string> = {
    COST: "Gastos de los bienes consumidos o vendidos y servicios prestados", ORDINARY: "Gastos ordinarios (fines generales, específicos y diversos)",
    ADMIN: "Gastos de administración", SELLING: "Otros gastos operativos",
};
export const ivColumnsFor = (nonProfit: boolean): readonly IvColumn[] => (nonProfit ? ESFL_IV_COLUMNS : IV_COLUMNS);
export const ivColumnLabel = (k: IvColumn, nonProfit: boolean) => (nonProfit ? IV_COLUMN_LABEL_ESFL : IV_COLUMN_LABEL)[k];

/** Comparativo de los anexos, ya en moneda de cierre actual. */
export interface AnnexPrior {
    /** true: ejercicio anterior en la app (trae el detalle); false: PDF (sólo totales). */
    breakdown: boolean;
    annex3?: Partial<Record<Annex3Key, Dec>>;
    annex4?: Partial<Record<ExpenseNature, Dec>>;
}

export interface AnnexInput {
    accounts: readonly AnnexAccount[];
    /** Saldos al cierre del libro ajustado (deudor positivo). */
    balances: ReadonlyMap<string, Dec>;
    fixedAssets: { status: ModuleStatus; stale: boolean; rows: { annex: "I" | "II"; category: string; figures: FaFiguresIn | null }[] };
    inventory: { status: ModuleStatus; stale: boolean; cmvAccountId: string | null; openingRestated: Dec };
    investments: { status: ModuleStatus; stale: boolean; items: InvestmentIn[]; restatedCost: ReadonlyMap<string, Dec | null> };
    statements: StatementAmounts;
    prior: AnnexPrior | null;
    /** Entidad sin fines de lucro: numeración y columnas de CENCyA 28 y Anexo IX (recursos). */
    nonProfit?: boolean;
}

export interface FaAnnexRow { category: string; figures: FaFiguresIn }
export interface FaAnnex { annex: "I" | "II"; title: string; rows: FaAnnexRow[]; total: FaFiguresIn }
export interface Annex3Row { key: Annex3Key; label: string; current: Dec; prior: Dec | null; subtotal: boolean }
export interface Annex4Row { nature: ExpenseNature; label: string; cells: Record<IvColumn, Dec>; total: Dec; prior: Dec | null }
export interface Annex9Row { accountId: string; label: string; cells: Record<ResourceType, Dec>; total: Dec }
export interface Annex6Account { accountId: string; label: string; restatedCost: Dec | null; value: Dec }
export interface AnnexIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface AnnexControl { code: string; label: string; ok: boolean; difference: Dec; detail: string }
export interface AnnexResult {
    model: "FL" | "ESFL";
    fixedAssets: FaAnnex[];
    annex3: { rows: Annex3Row[]; withInventory: boolean; priorBreakdown: boolean };
    annex4: { rows: Annex4Row[]; totals: Record<IvColumn, Dec>; total: Dec; priorTotal: Dec | null; priorBreakdown: boolean };
    annex6: { items: InvestmentIn[]; accounts: Annex6Account[]; total: Dec; priorTotal: Dec | null };
    /** Sólo entidades sin fines de lucro: recursos por cuenta y tipo; el comparativo, por tipo. */
    annex9: { rows: Annex9Row[]; totals: Record<ResourceType, Dec>; total: Dec; priorTotals: Record<ResourceType, Dec> | null; priorTotal: Dec | null } | null;
    controls: AnnexControl[];
    issues: AnnexIssue[];
    blocked: boolean;
}

const FA_KEYS = ["costStart", "additions", "disposals", "costEnd", "accumStart", "accumDisposals", "depreciation", "accumEnd", "netEnd", "netStart"] as const;
const zeroFa = (): FaFiguresIn => Object.fromEntries(FA_KEYS.map((k) => [k, ZERO])) as unknown as FaFiguresIn;
const addFa = (a: FaFiguresIn, b: FaFiguresIn): FaFiguresIn => Object.fromEntries(FA_KEYS.map((k) => [k, a[k].add(b[k])])) as unknown as FaFiguresIn;
const ANNEX3_LABEL: Record<Annex3Key, string> = {
    OPENING_STOCK: "Existencia inicial", PURCHASES: "Compras del ejercicio", CLOSING_STOCK: "Existencia final",
    CMV: "Costo de las mercaderías vendidas", SERVICES: "Costo de los servicios prestados (Anexo IV)", TOTAL: "Costo de los bienes vendidos y servicios prestados",
};
const cents = (n: number) => D("0.01").mul(n);

export function computeAnnexes(input: AnnexInput): AnnexResult {
    const issues: AnnexIssue[] = [];
    const controls: AnnexControl[] = [];
    const block = (code: string, message: string, accountId?: string) => issues.push({ level: "BLOCK", code, message, ...(accountId ? { accountId } : {}) });
    const warn = (code: string, message: string) => issues.push({ level: "WARN", code, message });
    const ctl = (code: string, label: string, a: Dec, b: Dec, tolerance: Dec = ZERO) => {
        const difference = a.sub(b);
        controls.push({ code, label, ok: difference.abs().lte(tolerance), difference, detail: `${a.toFixed(2)} vs ${b.toFixed(2)}` });
    };
    const label = (id: string) => { const a = input.accounts.find((x) => x.id === id); return a ? `${a.code} ${a.name}` : id; };
    const { esp, er } = input.statements;
    const prior = input.prior;
    const np = input.nonProfit ?? false;
    // Numeración de anexos del modelo: CENCyA 27 (I, II, III, IV) o CENCyA 28 (III, V, VII, VIII).
    const N = np ? { I: "III", II: "V", III: "VII", IV: "VIII" } : { I: "I", II: "II", III: "III", IV: "IV" };
    const zeroIv = (): Record<IvColumn, Dec> => ({ COST: ZERO, SELLING: ZERO, ADMIN: ZERO, ORDINARY: ZERO });

    // ——— Anexos I y II ———
    const fa = input.fixedAssets;
    const needsFa = !esp.FIXED_ASSETS.current.isZero() || !esp.INTANGIBLES.current.isZero() || fa.rows.length > 0;
    const fixedAssets: FaAnnex[] = [];
    if (needsFa) {
        if (fa.status !== "POSTED") block("FA_NOT_POSTED", `Registrá el asiento de amortizaciones del ejercicio (Bienes de uso e intangibles): los Anexos ${N.I} y ${N.II} salen de ese papel.`);
        else if (fa.stale) block("FA_STALE", "El papel de amortizaciones cambió desde que se registró: recalculalo y registralo de nuevo.");
        else if (fa.rows.some((r) => !r.figures)) block("FA_NOT_RESTATED", "El papel de amortizaciones no tiene las cifras reexpresadas (faltan índices FACPCE): recalculalo.");
        else {
            for (const annex of ["I", "II"] as const) {
                const rows = fa.rows.filter((r) => r.annex === annex).map((r) => ({ category: r.category, figures: r.figures! }));
                const group = annex === "I" ? esp.FIXED_ASSETS : esp.INTANGIBLES;
                if (rows.length === 0 && group.current.isZero()) continue;
                const total = rows.reduce((t, r) => addFa(t, r.figures), zeroFa());
                const no = N[annex];
                fixedAssets.push({ annex, title: annex === "I" ? `Anexo ${no} — Bienes de uso` : `Anexo ${no} — Activos intangibles`, rows, total });
                const what = annex === "I" ? "Bienes de uso" : "Activos intangibles";
                ctl("X5", `Anexo ${no}: neto al cierre = rubro ${what} del ESP`, total.netEnd, group.current);
                if (group.prior !== null) ctl("X5", `Anexo ${no}: neto anterior = rubro ${what} del ejercicio anterior`, total.netStart, group.prior, cents(rows.length + 1));
            }
        }
    }

    // ——— Anexo IV (CENCyA 28: Anexo VIII) ———
    const cmv = input.inventory.cmvAccountId;
    // En CENCyA 28 la columna es el renglón del estado de recursos y gastos (no la función del gasto).
    const fnOf = (a: AnnexAccount): IvColumn | null => np
        ? (a.erGroup === "COST" || a.erGroup === "ORDINARY" || a.erGroup === "ADMIN" || a.erGroup === "SELLING" ? a.erGroup : null)
        : (() => { const f: ExpenseFunction | null = a.expenseFunction ?? (a.erGroup === "COST" || a.erGroup === "SELLING" || a.erGroup === "ADMIN" ? a.erGroup : null); return f === "FINANCING" ? null : f; })();
    const cols = ivColumnsFor(np);
    const ivCells = new Map<ExpenseNature, Record<IvColumn, Dec>>();
    for (const a of input.accounts) {
        if (a.espGroup !== "RESULT" || a.id === cmv) continue;
        const amount = input.balances.get(a.id) ?? ZERO;
        if (amount.isZero()) continue;
        const fn = fnOf(a);
        if (!fn || !cols.includes(fn)) continue;
        if (!a.expenseNature) { block("NO_EXPENSE_NATURE", `La cuenta ${label(a.id)} tiene saldo y no tiene naturaleza del gasto (fila del Anexo ${N.IV}): completala en Plan de cuentas → atributos.`, a.id); continue; }
        const cells = ivCells.get(a.expenseNature) ?? zeroIv();
        cells[fn] = cells[fn].add(amount);
        ivCells.set(a.expenseNature, cells);
    }
    const ivRows: Annex4Row[] = [];
    const priorIv = prior?.breakdown ? prior.annex4 ?? {} : null;
    for (const nature of EXPENSE_NATURES) {
        const cells = ivCells.get(nature);
        const p = priorIv?.[nature] ?? null;
        if (!cells && !p) continue;
        const c = cells ?? zeroIv();
        ivRows.push({ nature, label: EXPENSE_NATURE_LABEL[nature], cells: c, total: sum(ALL_IV_COLUMNS.map((k) => c[k])), prior: priorIv ? p ?? ZERO : null });
    }
    const ivTotals = Object.fromEntries(ALL_IV_COLUMNS.map((k) => [k, sum(ivRows.map((r) => r.cells[k]))])) as Record<IvColumn, Dec>;
    const ivTotal = sum(ALL_IV_COLUMNS.map((k) => ivTotals[k]));
    const ivPriorTotal = priorIv ? sum(ivRows.map((r) => r.prior ?? ZERO)) : null;
    if (ivRows.length) {
        if (!np) {
            ctl("X8", "Anexo IV: comercialización = renglón del estado de resultados", ivTotals.SELLING, er.SELLING.current.neg());
            ctl("X8", "Anexo IV: administración = renglón del estado de resultados", ivTotals.ADMIN, er.ADMIN.current.neg());
        } else if (input.statements.esfl) {
            const x = input.statements.esfl;
            ctl("X8", "Anexo VIII: gastos ordinarios = renglones de gastos ordinarios del estado de recursos y gastos", ivTotals.ORDINARY, x.ordinary.current.neg());
            // Las depreciaciones de administración y de otros gastos operativos tienen su propio renglón en el estado.
            ctl("X8", "Anexo VIII: administración + otros gastos operativos = esos renglones más las depreciaciones del estado de recursos y gastos",
                ivTotals.ADMIN.add(ivTotals.SELLING), er.ADMIN.current.add(er.SELLING.current).add(x.depreciation.current).neg());
        }
        if (prior && !prior.breakdown) warn("ANNEX_IV_PRIOR", `El PDF del ejercicio anterior no trae el Anexo ${N.IV}: el comparativo del anexo queda en blanco.`);
    }

    // ——— Anexos I + II vs Anexo IV (X6) ———
    const faDepreciation = sum(fixedAssets.map((x) => x.total.depreciation));
    const ivDepreciation = ivRows.find((r) => r.nature === "DEPRECIATION")?.total ?? ZERO;
    if (fixedAssets.length || !ivDepreciation.isZero()) ctl("X6", `Amortizaciones de los Anexos ${N.I} y ${N.II} = amortizaciones del Anexo ${N.IV}`, faDepreciation, ivDepreciation);

    // ——— Anexo III ———
    const inv = input.inventory;
    const withInventory = inv.status !== "NONE" || !esp.INVENTORIES.current.isZero() || !inv.openingRestated.isZero();
    const a3: Annex3Row[] = [];
    const priorA3 = prior?.breakdown ? prior.annex3 ?? {} : null;
    const label3 = (key: Annex3Key) => (key === "SERVICES" ? `Costo de los servicios prestados (Anexo ${N.IV})` : key === "TOTAL" && np ? "Gastos por productos consumidos o vendidos o servicios prestados" : ANNEX3_LABEL[key]);
    const row3 = (key: Annex3Key, current: Dec, subtotal = false) => a3.push({ key, label: label3(key), current, prior: priorA3 ? priorA3[key] ?? ZERO : key === "TOTAL" && er.COST.prior !== null ? er.COST.prior.neg() : null, subtotal });
    let cmvAmount = ZERO;
    if (withInventory) {
        if (inv.status !== "POSTED" || !cmv) block("INVENTORY_NOT_POSTED", `Registrá el recuento de bienes de cambio del ejercicio (asiento de costo por diferencia de inventarios): el Anexo ${N.III} sale de ahí.`);
        else if (inv.stale) block("INVENTORY_STALE", "El papel de bienes de cambio cambió desde que se registró: recalculalo y registralo de nuevo.");
        cmvAmount = cmv ? input.balances.get(cmv) ?? ZERO : ZERO;
        const closingStock = esp.INVENTORIES.current;
        row3("OPENING_STOCK", inv.openingRestated);
        row3("PURCHASES", cmvAmount.add(closingStock).sub(inv.openingRestated));
        row3("CLOSING_STOCK", closingStock.neg());
        row3("CMV", cmvAmount, true);
    }
    row3("SERVICES", ivTotals.COST);
    const total3 = cmvAmount.add(ivTotals.COST);
    row3("TOTAL", total3, true);
    const erName = np ? "del estado de recursos y gastos" : "del estado de resultados";
    ctl("X7", `Total del Anexo ${N.III} = costo ${erName}`, total3, er.COST.current.neg());
    if (priorA3 && er.COST.prior !== null) ctl("X7", `Total del Anexo ${N.III} = costo ${erName} (comparativo)`, priorA3.TOTAL ?? ZERO, er.COST.prior.neg());

    // ——— Anexo VI ———
    const iv = input.investments;
    const items = iv.items;
    const needsInvt = !esp.INVESTMENTS.current.isZero() || items.length > 0;
    const byAccount = new Map<string, Dec>();
    for (const i of items) byAccount.set(i.accountId, (byAccount.get(i.accountId) ?? ZERO).add(i.value));
    const total6 = sum(items.map((i) => i.value));
    if (needsInvt) {
        if (iv.status !== "POSTED") block("INVESTMENTS_NOT_POSTED", "Registrá la valuación de inversiones del ejercicio: el Anexo VI sale de esa planilla.");
        else if (iv.stale) block("INVESTMENTS_STALE", "El papel de inversiones cambió desde que se registró: recalculalo y registralo de nuevo.");
        ctl("X12", "Anexo VI: valor contable = rubro Inversiones del ESP", total6, esp.INVESTMENTS.current);
    }
    const accounts6: Annex6Account[] = [...byAccount].map(([accountId, value]) => ({ accountId, label: label(accountId), restatedCost: iv.restatedCost.get(accountId) ?? null, value }))
        .sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true }));

    // ——— Anexo IX (CENCyA 28): recursos por cuenta y tipo ———
    let annex9: AnnexResult["annex9"] = null;
    if (np) {
        const zeroR = () => Object.fromEntries(RESOURCE_TYPES.map((t) => [t, ZERO])) as Record<ResourceType, Dec>;
        const rows9: Annex9Row[] = [];
        for (const a of [...input.accounts].sort((x, y) => x.code.localeCompare(y.code, "es", { numeric: true }))) {
            if (a.espGroup !== "RESULT" || a.erGroup !== "SALES" || !a.resourceType) continue;
            const amount = input.balances.get(a.id) ?? ZERO;
            if (amount.isZero()) continue;
            const cells = zeroR();
            cells[a.resourceType] = amount.neg();
            rows9.push({ accountId: a.id, label: a.name, cells, total: amount.neg() });
        }
        const totals = Object.fromEntries(RESOURCE_TYPES.map((t) => [t, sum(rows9.map((r) => r.cells[t]))])) as Record<ResourceType, Dec>;
        const res = input.statements.esfl?.resources;
        const priorTotals = res && RESOURCE_TYPES.every((t) => res[t].prior !== null)
            ? Object.fromEntries(RESOURCE_TYPES.map((t) => [t, res[t].prior!])) as Record<ResourceType, Dec> : null;
        annex9 = { rows: rows9, totals, total: sum(RESOURCE_TYPES.map((t) => totals[t])), priorTotals, priorTotal: priorTotals ? sum(RESOURCE_TYPES.map((t) => priorTotals[t])) : null };
        if (res) for (const t of RESOURCE_TYPES) {
            if (!totals[t].isZero() || !res[t].current.isZero()) ctl("X13", `Anexo IX: ${RESOURCE_TYPE_LABEL[t].toLowerCase()} = renglón del estado de recursos y gastos`, totals[t], res[t].current);
        }
    }

    const blocked = issues.some((i) => i.level === "BLOCK") || controls.some((c) => !c.ok);
    return {
        model: np ? "ESFL" : "FL",
        fixedAssets,
        annex3: { rows: a3, withInventory, priorBreakdown: !!priorA3 },
        annex4: { rows: ivRows, totals: ivTotals, total: ivTotal, priorTotal: ivPriorTotal, priorBreakdown: !!priorIv },
        annex6: { items, accounts: accounts6, total: total6, priorTotal: needsInvt ? esp.INVESTMENTS.prior : null },
        annex9,
        controls, issues, blocked,
    };
}

/** Totales de los anexos III y IV, para el comparativo del ejercicio siguiente (en la moneda de cierre de este ejercicio). */
export function annexTotals(r: AnnexResult): { annex3: Partial<Record<Annex3Key, Dec>>; annex4: Partial<Record<ExpenseNature, Dec>> } {
    return {
        annex3: Object.fromEntries(r.annex3.rows.map((x) => [x.key, x.current])),
        annex4: Object.fromEntries(r.annex4.rows.map((x) => [x.nature, x.total])),
    };
}

const s2 = (d: Dec | null) => (d === null ? null : d.toFixed(2));
const sfa = (f: FaFiguresIn) => Object.fromEntries(FA_KEYS.map((k) => [k, f[k].toFixed(2)])) as Record<(typeof FA_KEYS)[number], string>;
export function serializeAnnexes(r: AnnexResult) {
    const np = r.model === "ESFL";
    const IVC = ivColumnsFor(np);
    return {
        model: r.model,
        fixedAssets: r.fixedAssets.map((a) => ({ annex: a.annex, title: a.title, rows: a.rows.map((x) => ({ category: x.category, figures: sfa(x.figures) })), total: sfa(a.total) })),
        annex3: { ...r.annex3, rows: r.annex3.rows.map((x) => ({ ...x, current: x.current.toFixed(2), prior: s2(x.prior) })) },
        annex4: {
            title: np ? "Anexo VIII — Gastos ordinarios" : "Anexo IV — Gastos por naturaleza y función",
            columns: IVC.map((key) => ({ key, label: ivColumnLabel(key, np) })),
            rows: r.annex4.rows.map((x) => ({ nature: x.nature, label: x.label, cells: Object.fromEntries(IVC.map((k) => [k, x.cells[k].toFixed(2)])) as Record<IvColumn, string>, total: x.total.toFixed(2), prior: s2(x.prior) })),
            totals: Object.fromEntries(IVC.map((k) => [k, r.annex4.totals[k].toFixed(2)])) as Record<IvColumn, string>,
            total: r.annex4.total.toFixed(2), priorTotal: s2(r.annex4.priorTotal), priorBreakdown: r.annex4.priorBreakdown,
        },
        annex6: {
            items: r.annex6.items.map((i) => ({ ...i, quantity: i.quantity.toString(), unitPrice: i.unitPrice.toString(), exchangeRate: i.exchangeRate?.toString() ?? null, value: i.value.toFixed(2) })),
            accounts: r.annex6.accounts.map((a) => ({ ...a, restatedCost: s2(a.restatedCost), value: a.value.toFixed(2) })),
            total: r.annex6.total.toFixed(2), priorTotal: s2(r.annex6.priorTotal),
        },
        annex9: r.annex9 ? {
            title: "Anexo IX — Recursos",
            columns: RESOURCE_TYPES.map((key) => ({ key, label: RESOURCE_TYPE_LABEL[key] })),
            rows: r.annex9.rows.map((x) => ({ accountId: x.accountId, label: x.label, cells: Object.fromEntries(RESOURCE_TYPES.map((k) => [k, x.cells[k].toFixed(2)])) as Record<ResourceType, string>, total: x.total.toFixed(2) })),
            totals: Object.fromEntries(RESOURCE_TYPES.map((k) => [k, r.annex9!.totals[k].toFixed(2)])) as Record<ResourceType, string>,
            total: r.annex9.total.toFixed(2),
            priorTotals: r.annex9.priorTotals ? Object.fromEntries(RESOURCE_TYPES.map((k) => [k, r.annex9!.priorTotals![k].toFixed(2)])) as Record<ResourceType, string> : null,
            priorTotal: s2(r.annex9.priorTotal),
        } : null,
        controls: r.controls.map((c) => ({ ...c, difference: c.difference.toFixed(2) })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type AnnexPaper = ReturnType<typeof serializeAnnexes>;
