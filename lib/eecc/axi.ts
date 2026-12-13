/**
 * Ajuste por inflación de los estados contables (AXI) — método integral.
 * Lógica pura: arma el papel de trabajo y el asiento propuesto a partir de los
 * saldos del libro ajustado, los movimientos del ejercicio y el índice FACPCE.
 *
 * Fuente: RT 54 (texto ordenado), sección «Expresión de los estados contables
 * en moneda homogénea en un contexto de inflación», párrafos 176 a 198:
 *  · ¶179: índice de precios FACPCE.
 *  · ¶180 b) i): las partidas se agrupan por MES de origen (la agrupación por
 *    períodos más largos del ¶180 b) ii) es excepcional y no se usa).
 *  · ¶181: coeficiente = índice del cierre ÷ índice del mes de origen.
 *  · ¶183: el índice del último mes del período representa el del cierre.
 *  · ¶187: las partidas ya expresadas en moneda de cierre (efectivo, créditos y
 *    deudas en moneda, valores corrientes al cierre) no se modifican: son las
 *    cuentas con el atributo «monetaria» = sí (etapa E1).
 *  · ¶188 y ¶190: el resto (y el patrimonio neto) se reexpresa desde su fecha de
 *    origen; los saldos iniciales, con el coeficiente de la fecha del saldo
 *    inicial (el cierre del ejercicio anterior).
 *  · ¶191 a): los resultados, por el mes de origen de cada transacción.
 *  · ¶191 b): aumentos de capital y aportes irrevocables, desde la fecha de la
 *    suscripción o del aporte (la fecha del asiento; control X16).
 *  · ¶193: las variaciones patrimoniales cualitativas (asientos sólo entre
 *    cuentas del patrimonio neto: constitución de reservas, capitalización de
 *    resultados) con el coeficiente del cierre del ejercicio anterior.
 *  · ¶187 (valores corrientes al cierre): los bienes de cambio valuados con el
 *    recuento al costo de la última compra (etapa E3b) no se reexpresan; la
 *    diferencia de reexpresión de la cuenta se traslada al costo (CMV), que así
 *    queda en moneda de cierre: existencia inicial y compras reexpresadas menos
 *    la existencia final (`currentValueAccounts`): el saldo ajustado de la cuenta
 *    queda en el saldo histórico al cierre, que es el valor del recuento.
 *  · ¶185 h): el resultado por exposición al cambio en el poder adquisitivo de
 *    la moneda (RECPAM) surge por diferencia.
 * Especificación EECC v1.2, sección 7: capital y aportes irrevocables quedan en
 * su valor nominal y la diferencia va a «Ajuste de capital» y «Ajuste de aportes
 * irrevocables»; el RECPAM calculado por partidas monetarias tiene que coincidir
 * con el residual dentro de la tolerancia del ejercicio (si no, se alerta).
 *
 * Convención de importes: saldo deudor positivo (Debe − Haber).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { ASSET_GROUPS, LIABILITY_GROUPS, isEquityGroup, type ErGroup, type EspGroup, type ExpenseNature } from "./catalog";
import type { YearMonth } from "./facpce-index";

type Dec = Prisma.Decimal;

export interface AxiAccount {
    id: string;
    code: string;
    name: string;
    imputable: boolean;
    espGroup: EspGroup | null;
    monetary: boolean | null;
    erGroup: ErGroup | null;
    expenseNature: ExpenseNature | null;
}

/**
 * Línea de un asiento del libro histórico del ejercicio (sin la apertura).
 * `originMonth`: mes de origen distinto del de la fecha (amortizaciones y bajas
 * por el alta de cada bien, etapa E3a; RT 54 ¶191 a).
 */
export interface AxiLine { entryId: string; date: string; accountId: string; amount: Dec; originMonth?: YearMonth }

export interface AxiInput {
    fiscalYear: { startDate: string; endDate: string };
    accounts: readonly AxiAccount[];
    /** Apertura del libro ajustado (moneda del cierre anterior). */
    adjustedOpening: readonly { accountId: string; amount: Dec }[];
    /** Apertura del libro histórico (control de las partidas monetarias). */
    historicOpening: readonly { accountId: string; amount: Dec }[];
    /** PRESENT: hay apertura ajustada · NONE: el ejercicio no tiene apertura (constitución) · MISSING: hay apertura histórica y falta la ajustada. */
    openingStatus: "PRESENT" | "NONE" | "MISSING";
    lines: readonly AxiLine[];
    indices: ReadonlyMap<YearMonth, Dec>;
    recpamAccountId: string | null;
    tolerance: Dec;
    /**
     * Cuentas medidas a un valor corriente del cierre por un asiento registrado
     * (inventario, E3b; inversiones, E3c): su saldo no se reexpresa y la diferencia
     * va a la contrapartida (el costo o el resultado por tenencia). Sin `kind`, inventario.
     */
    currentValueAccounts?: readonly { accountId: string; counterpartAccountId: string; kind?: "INVENTORY" | "INVESTMENT" }[];
}

export type AxiTreatment = "MONETARY" | "RESTATED" | "CURRENT_VALUE";
export interface AxiMonth { month: YearMonth; nominal: Dec; coefficient: Dec; restated: Dec; qualitative: boolean }
export interface AxiRow {
    accountId: string; code: string; name: string; espGroup: EspGroup | null; treatment: AxiTreatment;
    opening: Dec; openingCoefficient: Dec | null; openingRestated: Dec;
    months: AxiMonth[];
    /** Saldo del libro ajustado antes del asiento de AXI (apertura ajustada + movimientos del ejercicio). */
    nominal: Dec;
    /** Saldo en moneda de cierre (redondeado al centavo). Para las monetarias, igual al nominal. */
    restated: Dec;
    adjustment: Dec;
    /** Cuenta donde se registra el ajuste (capital → ajuste de capital; aportes → ajuste de aportes). */
    adjustmentAccountId: string;
}
export interface AxiIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface AxiEntryLine { accountId: string; debit: Dec; credit: Dec; memo: string }
export interface AxiResult {
    openingMonth: YearMonth; closeMonth: YearMonth;
    openingIndex: Dec | null; closeIndex: Dec | null;
    /** Coeficiente del saldo inicial (índice de cierre ÷ índice del cierre anterior) y variación del ejercicio en %. */
    annualCoefficient: Dec | null; inflationPct: Dec | null;
    coefficients: { month: YearMonth; index: Dec; coefficient: Dec }[];
    rows: AxiRow[];
    entryLines: AxiEntryLine[];
    recpam: { accountId: string | null; residual: Dec; byMonetaryItems: Dec; difference: Dec; tolerance: Dec; withinTolerance: boolean };
    issues: AxiIssue[];
    blocked: boolean;
}

const monthOf = (date: string): YearMonth => date.slice(0, 7);
function previousDay(date: string): string {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
}
const isAssetOrLiability = (g: EspGroup) => ASSET_GROUPS.includes(g) || LIABILITY_GROUPS.includes(g);
const label = (a: AxiAccount) => `${a.code} ${a.name}`;

/** Cuenta única del plan con ese rubro (destino del ajuste de capital o de aportes). */
function single(accounts: readonly AxiAccount[], g: EspGroup): AxiAccount | null | "MANY" {
    const xs = accounts.filter((a) => a.imputable && a.espGroup === g);
    return xs.length === 0 ? null : xs.length === 1 ? xs[0] : "MANY";
}

export function computeAxi(input: AxiInput): AxiResult {
    const issues: AxiIssue[] = [];
    const block = (code: string, message: string, accountId?: string) => issues.push({ level: "BLOCK", code, message, ...(accountId ? { accountId } : {}) });
    const warn = (code: string, message: string, accountId?: string) => issues.push({ level: "WARN", code, message, ...(accountId ? { accountId } : {}) });
    const { startDate, endDate } = input.fiscalYear;
    const openingMonth = monthOf(previousDay(startDate));
    const closeMonth = monthOf(endDate);
    const byId = new Map(input.accounts.map((a) => [a.id, a]));

    if (input.openingStatus === "MISSING") block("OPENING_MISSING", "Falta la apertura del libro ajustado del ejercicio: cargala (o copiala del histórico si es el primer ejercicio ajustado) en Ejercicios contables.");

    // Saldos iniciales del libro ajustado y movimientos del ejercicio, por cuenta y mes de origen.
    const opening = new Map<string, Dec>();
    for (const o of input.adjustedOpening) opening.set(o.accountId, (opening.get(o.accountId) ?? ZERO).add(o.amount));
    const historicOpening = new Map<string, Dec>();
    for (const o of input.historicOpening) historicOpening.set(o.accountId, (historicOpening.get(o.accountId) ?? ZERO).add(o.amount));

    // ¶193: un asiento que sólo mueve cuentas del patrimonio neto es una variación cualitativa.
    const entryAccounts = new Map<string, string[]>();
    for (const l of input.lines) entryAccounts.set(l.entryId, [...(entryAccounts.get(l.entryId) ?? []), l.accountId]);
    const qualitative = new Set<string>();
    let capitalization = false;
    for (const [entryId, ids] of entryAccounts) {
        const groups = ids.map((id) => byId.get(id)?.espGroup ?? null);
        if (groups.every((g) => g !== null && isEquityGroup(g))) {
            qualitative.add(entryId);
            if (groups.some((g) => g === "EQ_CAPITAL" || g === "EQ_CONTRIBUTIONS")) capitalization = true;
        }
    }
    if (capitalization) warn("CAPITALIZATION", "Hay asientos entre el capital o los aportes y otras cuentas del patrimonio neto: se reexpresaron desde el cierre anterior (RT 54 ¶193). Si capitalizan aportes irrevocables integrados en este ejercicio, corresponde la fecha del aporte (¶191 b): revisalo.");
    type Bucket = { nominal: Dec; qualitative: boolean };
    const byImputation = new Set<string>(); // cuentas con movimientos reexpresados por el mes del asiento
    const movements = new Map<string, Map<string, Bucket>>(); // cuenta → (mes|Q) → importe
    for (const l of input.lines) {
        if (l.date < startDate || l.date > endDate) continue;
        const q = qualitative.has(l.entryId);
        const month = q ? openingMonth : l.originMonth ?? monthOf(l.date);
        if (!l.originMonth) byImputation.add(l.accountId);
        const key = `${month}|${q ? "Q" : ""}`;
        const m = movements.get(l.accountId) ?? new Map<string, Bucket>();
        const b = m.get(key) ?? { nominal: ZERO, qualitative: q };
        b.nominal = b.nominal.add(l.amount);
        m.set(key, b);
        movements.set(l.accountId, m);
    }

    // Índices necesarios: el cierre, el cierre anterior (si hay saldos iniciales) y cada mes con movimientos.
    const closeIndex = input.indices.get(closeMonth) ?? null;
    const openingIndex = input.indices.get(openingMonth) ?? null;
    const needed = new Set<YearMonth>([closeMonth]);
    if ([...opening.values()].some((v) => !v.isZero())) needed.add(openingMonth);
    for (const m of movements.values()) for (const k of m.keys()) needed.add(k.split("|")[0]);
    const missing = [...needed].filter((m) => { const v = input.indices.get(m); return !v || !v.isPositive(); }).sort();
    if (missing.length) block("INDEX_MISSING", `Faltan índices FACPCE de ${missing.join(", ")} (control C12: índices cargados hasta el mes de cierre).`);
    const coef = (m: YearMonth): Dec | null => {
        const i = input.indices.get(m);
        return closeIndex && i && i.isPositive() && closeIndex.isPositive() ? closeIndex.div(i) : null;
    };

    // Destinos del ajuste de capital y de aportes irrevocables (especificación 7.5).
    const capitalAdj = single(input.accounts, "EQ_CAPITAL_ADJ");
    const contribAdj = single(input.accounts, "EQ_CONTRIBUTIONS_ADJ");
    const recpam = input.recpamAccountId ? byId.get(input.recpamAccountId) ?? null : null;
    if (!input.recpamAccountId) block("RECPAM_ACCOUNT", "Elegí la cuenta de resultado donde se registra el RECPAM.");
    else if (!recpam || !recpam.imputable || recpam.espGroup !== "RESULT") block("RECPAM_ACCOUNT", "La cuenta del RECPAM tiene que ser una cuenta imputable de resultado del plan del cliente.");

    // Costo por diferencia de inventarios (E3b): las compras se reexpresan por su mes y la existencia final queda a valor corriente.
    const currentValue = new Map((input.currentValueAccounts ?? []).map((c) => [c.accountId, c.counterpartAccountId]));
    // El costo por diferencia de inventarios sólo existe con el recuento de bienes de cambio (no con inversiones).
    const inventoryMethod = (input.currentValueAccounts ?? []).some((c) => c.kind !== "INVESTMENT");
    const rows: AxiRow[] = [];
    let monetaryRestated = ZERO, monetaryNominal = ZERO;
    const ids = new Set<string>([...opening.keys(), ...movements.keys()]);
    const accounts = [...ids].map((id) => byId.get(id)).filter((a): a is AxiAccount => !!a).sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true }));
    if (accounts.length < ids.size) block("ACCOUNT_UNKNOWN", "Hay saldos en cuentas que no están en el plan del cliente.");
    for (const a of accounts) {
        const open = opening.get(a.id) ?? ZERO;
        const buckets = [...(movements.get(a.id) ?? new Map<string, Bucket>()).entries()].sort(([x], [y]) => x.localeCompare(y));
        const total = buckets.reduce((s, [, b]) => s.add(b.nominal), open);
        if (open.isZero() && buckets.every(([, b]) => b.nominal.isZero())) continue;
        let treatment: AxiTreatment = "RESTATED";
        const g = a.espGroup;
        if (g === null) { block("ATTRIBUTES", `La cuenta ${label(a)} tiene saldo y no tiene rubro de EECC: completalo en Plan de cuentas → atributos.`, a.id); continue; }
        if (isAssetOrLiability(g)) {
            if (a.monetary === null) { block("MONETARY", `Indicá si la cuenta ${label(a)} es monetaria (no se reexpresa) o no.`, a.id); continue; }
            if (a.monetary) treatment = "MONETARY";
        }
        let target = a.id;
        if (g === "EQ_CAPITAL" || g === "EQ_CONTRIBUTIONS") {
            const t = g === "EQ_CAPITAL" ? capitalAdj : contribAdj;
            const what = g === "EQ_CAPITAL" ? "«PN — Ajuste de capital»" : "«PN — Ajuste de aportes irrevocables»";
            if (t === null) block("ADJ_ACCOUNT", `Falta en el plan una cuenta imputable con el rubro ${what} (el capital y los aportes quedan en su valor nominal).`, a.id);
            else if (t === "MANY") block("ADJ_ACCOUNT", `Hay más de una cuenta con el rubro ${what}: dejá una sola.`, a.id);
            else target = t.id;
        }
        if (treatment === "RESTATED" && byImputation.has(a.id) && (a.expenseNature === "DEPRECIATION" || (a.erGroup === "COST" && !inventoryMethod))) {
            warn("CONSUMPTION", `${label(a)}: costo o amortización reexpresados por mes de imputación. La RT 54 ¶191 a) usa la fecha de los bienes consumidos (inventario y bienes de uso, etapa E3): revisalo.`, a.id);
        }
        const oc = coef(openingMonth);
        const openingRestated = open.isZero() || !oc ? ZERO : open.mul(oc);
        const months: AxiMonth[] = buckets.map(([k, b]) => {
            const month = k.split("|")[0];
            const c = coef(month) ?? ZERO;
            return { month, nominal: b.nominal, coefficient: c, restated: b.nominal.mul(c), qualitative: b.qualitative };
        });
        const movementsRestated = months.reduce((s, m) => s.add(m.restated), ZERO);
        if (treatment === "MONETARY") {
            // Control del RECPAM por partidas monetarias, con la apertura histórica (tiene que coincidir con la ajustada).
            const hOpen = historicOpening.get(a.id) ?? ZERO;
            if (input.openingStatus === "PRESENT" && !hOpen.equals(open)) warn("MONETARY_OPENING", `${label(a)} es monetaria y su saldo inicial difiere entre el libro histórico (${hOpen.toFixed(2)}) y el ajustado (${open.toFixed(2)}).`, a.id);
            monetaryNominal = monetaryNominal.add(months.reduce((s, m) => s.add(m.nominal), hOpen));
            monetaryRestated = monetaryRestated.add(movementsRestated).add(hOpen.isZero() || !oc ? ZERO : hOpen.mul(oc));
            rows.push({ accountId: a.id, code: a.code, name: a.name, espGroup: g, treatment, opening: open, openingCoefficient: oc, openingRestated, months, nominal: total, restated: total, adjustment: ZERO, adjustmentAccountId: a.id });
            continue;
        }
        const restated = roundMoney(openingRestated.add(movementsRestated));
        rows.push({ accountId: a.id, code: a.code, name: a.name, espGroup: g, treatment, opening: open, openingCoefficient: oc, openingRestated, months, nominal: total, restated, adjustment: restated.sub(total), adjustmentAccountId: target });
    }

    // Valores corrientes al cierre: el saldo ajustado queda en el saldo histórico al cierre (el valor del
    // recuento o de la cotización, que ya está en moneda de cierre) y la diferencia de reexpresión pasa a
    // la contrapartida. Las cuentas monetarias no entran (ya no se reexpresan).
    for (const [accountId, counterpartId] of currentValue) {
        const r = rows.find((x) => x.accountId === accountId);
        if (!r || r.treatment !== "RESTATED") continue;
        const value = r.months.reduce((s, m) => s.add(m.nominal), historicOpening.get(accountId) ?? ZERO);
        const diff = r.restated.sub(value);
        r.treatment = "CURRENT_VALUE";
        r.restated = value;
        r.adjustment = value.sub(r.nominal);
        if (diff.isZero()) continue;
        let c = rows.find((x) => x.accountId === counterpartId);
        if (!c) {
            const a = byId.get(counterpartId);
            if (!a) continue;
            c = { accountId: a.id, code: a.code, name: a.name, espGroup: a.espGroup, treatment: "RESTATED", opening: ZERO, openingCoefficient: null, openingRestated: ZERO, months: [], nominal: ZERO, restated: ZERO, adjustment: ZERO, adjustmentAccountId: a.id };
            rows.push(c);
            rows.sort((x, y) => x.code.localeCompare(y.code, "es", { numeric: true }));
        }
        c.restated = c.restated.add(diff);
        c.adjustment = c.restated.sub(c.nominal);
    }

    // Asiento propuesto: ajuste de cada partida no monetaria (agrupado por cuenta de destino) contra el RECPAM.
    const byTarget = new Map<string, Dec>();
    for (const r of rows) if (!r.adjustment.isZero()) byTarget.set(r.adjustmentAccountId, (byTarget.get(r.adjustmentAccountId) ?? ZERO).add(r.adjustment));
    const residual = sum([...byTarget.values()]).neg(); // positivo (deudor) = pérdida por exposición
    const entryLines: AxiEntryLine[] = [];
    const push = (accountId: string, amount: Dec, memo: string) => {
        if (amount.isZero()) return;
        entryLines.push({ accountId, debit: amount.isPositive() ? amount : ZERO, credit: amount.isNegative() ? amount.abs() : ZERO, memo });
    };
    const codeOf = (id: string) => byId.get(id)?.code ?? "";
    for (const [accountId, amount] of [...byTarget.entries()].sort(([x], [y]) => codeOf(x).localeCompare(codeOf(y), "es", { numeric: true }))) push(accountId, amount, "Reexpresión en moneda de cierre (RT 54)");
    if (recpam && input.recpamAccountId) push(input.recpamAccountId, residual, "RECPAM (resultado por exposición al cambio en el poder adquisitivo de la moneda)");

    const byMonetaryItems = roundMoney(monetaryRestated.sub(monetaryNominal));
    const difference = residual.sub(byMonetaryItems).abs();
    const withinTolerance = difference.lte(input.tolerance);
    if (!withinTolerance) warn("RECPAM_DIFFERENCE", `El RECPAM residual (${residual.toFixed(2)}) difiere del calculado por partidas monetarias (${byMonetaryItems.toFixed(2)}) en ${difference.toFixed(2)}, más que la tolerancia del ejercicio (${input.tolerance.toFixed(2)}): justificalo antes de emitir.`);

    const coefficients: AxiResult["coefficients"] = [];
    for (const [month, index] of [...input.indices.entries()].sort(([x], [y]) => x.localeCompare(y))) {
        if (month < openingMonth || month > closeMonth || !closeIndex || !index.isPositive()) continue;
        coefficients.push({ month, index, coefficient: closeIndex.div(index) });
    }
    const annualCoefficient = coef(openingMonth);
    return {
        openingMonth, closeMonth, openingIndex, closeIndex, annualCoefficient,
        inflationPct: annualCoefficient ? annualCoefficient.sub(1).mul(100) : null,
        coefficients, rows, entryLines,
        recpam: { accountId: input.recpamAccountId, residual, byMonetaryItems, difference, tolerance: input.tolerance, withinTolerance },
        issues, blocked: issues.some((i) => i.level === "BLOCK"),
    };
}

/** Cuenta del RECPAM sugerida: la única cuenta imputable de resultado que lo nombra. */
export function suggestRecpamAccount(accounts: readonly AxiAccount[]): string | null {
    const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const xs = accounts.filter((a) => a.imputable && a.espGroup === "RESULT" && /recpam|exposicion al cambio|poder adquisitivo/.test(norm(a.name)));
    return xs.length === 1 ? xs[0].id : null;
}

/** Texto estable de los datos que determinan el resultado (para la huella: si cambia, el cálculo quedó viejo). */
export function axiCanonical(input: AxiInput, result: AxiResult): string {
    const d = (x: Dec) => x.toFixed(2);
    return JSON.stringify({
        fy: input.fiscalYear, recpam: input.recpamAccountId, open: input.openingStatus,
        cv: (input.currentValueAccounts ?? []).map((c) => (c.kind === "INVESTMENT" ? [c.accountId, c.counterpartAccountId, "I"] : [c.accountId, c.counterpartAccountId])),
        idx: result.coefficients.map((c) => [c.month, c.index.toString()]),
        rows: result.rows.map((r) => [r.accountId, r.treatment, r.adjustmentAccountId, d(r.opening), r.months.map((m) => [m.month, m.qualitative ? 1 : 0, d(m.nominal)])]),
        issues: result.issues.map((i) => [i.level, i.code, i.accountId ?? ""]),
    });
}

/** Papel de trabajo serializable (importes y coeficientes como texto) para guardarlo y mostrarlo. */
export function serializeAxi(r: AxiResult) {
    const s = (x: Dec) => x.toFixed(2);
    const c = (x: Dec | null) => (x === null ? null : x.toDecimalPlaces(6).toFixed(6));
    return {
        openingMonth: r.openingMonth, closeMonth: r.closeMonth,
        openingIndex: r.openingIndex?.toString() ?? null, closeIndex: r.closeIndex?.toString() ?? null,
        annualCoefficient: c(r.annualCoefficient), inflationPct: r.inflationPct ? r.inflationPct.toFixed(2) : null,
        coefficients: r.coefficients.map((x) => ({ month: x.month, index: x.index.toString(), coefficient: c(x.coefficient) })),
        rows: r.rows.map((x) => ({
            accountId: x.accountId, code: x.code, name: x.name, espGroup: x.espGroup, treatment: x.treatment,
            opening: s(x.opening), openingCoefficient: c(x.openingCoefficient), openingRestated: s(roundMoney(x.openingRestated)),
            months: x.months.map((m) => ({ month: m.month, nominal: s(m.nominal), coefficient: c(m.coefficient), restated: s(roundMoney(m.restated)), qualitative: m.qualitative })),
            nominal: s(x.nominal), restated: s(x.restated), adjustment: s(x.adjustment), adjustmentAccountId: x.adjustmentAccountId,
        })),
        entryLines: r.entryLines.map((l) => ({ accountId: l.accountId, debit: s(l.debit), credit: s(l.credit), memo: l.memo })),
        recpam: { accountId: r.recpam.accountId, residual: s(r.recpam.residual), byMonetaryItems: s(r.recpam.byMonetaryItems), difference: s(r.recpam.difference), tolerance: s(r.recpam.tolerance), withinTolerance: r.recpam.withinTolerance },
        issues: r.issues, blocked: r.blocked,
    };
}
export type AxiPaper = ReturnType<typeof serializeAxi>;

/** Tolerancia del RECPAM: importe ≥ 0 con hasta 2 decimales (coma o punto). */
export function parseTolerance(raw: unknown): Dec | null {
    const t = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim().replace(",", ".") : "";
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(t)) return null;
    return D(t);
}
