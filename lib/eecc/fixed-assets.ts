/**
 * Bienes de uso (Anexo I) y activos intangibles (Anexo II) — etapa EECC E3a.
 * Lógica pura: amortizaciones del ejercicio, cuadro de los anexos (histórico y
 * en moneda de cierre), asiento propuesto y control contra el mayor.
 *
 * Criterios (decisión del estudio, 12/12/2026; especificación EECC v1.2 §4 y §8.6):
 *  · Amortización lineal: costo ÷ vida útil en años, sin valor residual.
 *  · Año completo en el ejercicio de alta y nada en el de baja.
 *  · Vida útil 0: el bien no se amortiza (terrenos).
 *  · Los ejercicios se cuentan de 12 meses con el mismo día de inicio que el
 *    ejercicio que se calcula (un primer ejercicio irregular cuenta como uno).
 *  · Moneda de cierre (RT 54 ¶181 y ¶191 a): cada bien se reexpresa desde el mes
 *    de alta con el índice FACPCE; la amortización acumulada sigue al costo.
 *
 * Convención de importes: Decimal, redondeo al centavo por bien (los totales se suman).
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import type { EspGroup, ExpenseNature } from "./catalog";
import type { YearMonth } from "./facpce-index";

type Dec = Prisma.Decimal;

export const FA_ANNEXES = ["I", "II"] as const;
export type FaAnnex = (typeof FA_ANNEXES)[number];
export const FA_ANNEX_LABEL: Record<FaAnnex, string> = { I: "Anexo I — Bienes de uso", II: "Anexo II — Activos intangibles" };

export interface FaAsset {
    id: string;
    annex: FaAnnex;
    category: string;
    description: string;
    acquisitionDate: string;
    cost: Dec;
    usefulLifeYears: number;
    assetAccountId: string;
    accumulatedAccountId: string | null;
    expenseAccountId: string | null;
    disposalDate: string | null;
    disposalAccountId: string | null;
}
export interface FaAccount { id: string; code: string; name: string; imputable: boolean; espGroup: EspGroup | null; expenseNature: ExpenseNature | null }
export interface FaInput {
    fiscalYear: { startDate: string; endDate: string };
    assets: readonly FaAsset[];
    accounts: readonly FaAccount[];
    indices: ReadonlyMap<YearMonth, Dec>;
    /** Saldos del libro histórico al cierre, sin el asiento de amortizaciones de este ejercicio (Debe − Haber). */
    ledgerBalances: ReadonlyMap<string, Dec>;
}

/** Columnas del anexo (spec 8.6): origen al inicio, altas, bajas, al cierre; amortizaciones acumuladas al inicio, bajas, del ejercicio, al cierre; neto. */
export interface FaFigures {
    costStart: Dec; additions: Dec; disposals: Dec; costEnd: Dec;
    accumStart: Dec; accumDisposals: Dec; depreciation: Dec; accumEnd: Dec;
    netEnd: Dec; netStart: Dec;
}
export interface FaDetail {
    assetId: string; annex: FaAnnex; category: string; description: string; acquisitionDate: string; usefulLifeYears: number;
    /** Ejercicios transcurridos antes de este desde el de alta (0 = alta del ejercicio). */
    yearsBefore: number;
    status: "ACTIVE" | "ADDED" | "DISPOSED" | "ADDED_DISPOSED";
    coefficient: Dec | null;
    historic: FaFigures;
    restated: FaFigures | null;
}
export interface FaRow { annex: FaAnnex; category: string; historic: FaFigures; restated: FaFigures | null }
export interface FaIssue { level: "BLOCK" | "WARN"; code: string; message: string; assetId?: string; accountId?: string }
export interface FaEntryLine { accountId: string; debit: Dec; credit: Dec; memo: string }
/** Partida del asiento con su mes de origen: el AXI reexpresa el asiento por estas partidas (RT 54 ¶191 a). */
export interface FaOriginLine { accountId: string; amount: Dec; originMonth: YearMonth }
export interface FaLedgerCheck { accountId: string; kind: "COST" | "ACCUMULATED"; expected: Dec; ledger: Dec; difference: Dec }
export interface FaResult {
    closeMonth: YearMonth;
    details: FaDetail[];
    rows: FaRow[];
    totals: Record<FaAnnex, { historic: FaFigures; restated: FaFigures | null }>;
    entryLines: FaEntryLine[];
    originLines: FaOriginLine[];
    ledger: FaLedgerCheck[];
    issues: FaIssue[];
    blocked: boolean;
}

const monthOf = (date: string): YearMonth => date.slice(0, 7);
const mmdd = (date: string) => date.slice(5);

/** Ejercicios de 12 meses entre el que contiene `date` y el que empieza en `fyStart` (0 si es el mismo). */
export function fiscalYearsBetween(date: string, fyStart: string): number {
    const startYear = Number(fyStart.slice(0, 4));
    const y = Number(date.slice(0, 4));
    const fyOfDate = mmdd(date) >= mmdd(fyStart) ? y : y - 1;
    return startYear - fyOfDate;
}

/** Amortización acumulada al cabo de `years` ejercicios (año completo de alta). */
export function accumulatedAfter(cost: Dec, life: number, years: number): Dec {
    if (life <= 0 || years <= 0) return ZERO;
    if (years >= life) return cost;
    return roundMoney(cost.mul(years).div(life));
}

const zeroFigures = (): FaFigures => ({ costStart: ZERO, additions: ZERO, disposals: ZERO, costEnd: ZERO, accumStart: ZERO, accumDisposals: ZERO, depreciation: ZERO, accumEnd: ZERO, netEnd: ZERO, netStart: ZERO });
function addFigures(a: FaFigures, b: FaFigures): FaFigures {
    const out = zeroFigures();
    for (const k of Object.keys(out) as (keyof FaFigures)[]) out[k] = a[k].add(b[k]);
    return out;
}

function figures(cost: Dec, life: number, n: number, existsAtStart: boolean, disposed: boolean): FaFigures {
    const accumStart = existsAtStart ? accumulatedAfter(cost, life, n) : ZERO;
    const depreciation = disposed ? ZERO : accumulatedAfter(cost, life, n + 1).sub(accumulatedAfter(cost, life, n));
    const costStart = existsAtStart ? cost : ZERO;
    const additions = existsAtStart ? ZERO : cost;
    const disposals = disposed ? cost : ZERO;
    const accumDisposals = disposed ? accumStart : ZERO;
    const costEnd = costStart.add(additions).sub(disposals);
    const accumEnd = accumStart.sub(accumDisposals).add(depreciation);
    return { costStart, additions, disposals, costEnd, accumStart, accumDisposals, depreciation, accumEnd, netEnd: costEnd.sub(accumEnd), netStart: costStart.sub(accumStart) };
}

export function computeFixedAssets(input: FaInput): FaResult {
    const issues: FaIssue[] = [];
    const block = (code: string, message: string, extra: { assetId?: string; accountId?: string } = {}) => { issues.push({ level: "BLOCK", code, message, ...extra }); };
    const warn = (code: string, message: string, extra: { assetId?: string; accountId?: string } = {}) => { issues.push({ level: "WARN", code, message, ...extra }); };
    const { startDate, endDate } = input.fiscalYear;
    const closeMonth = monthOf(endDate);
    const byId = new Map(input.accounts.map((a) => [a.id, a]));
    const label = (id: string) => { const a = byId.get(id); return a ? `${a.code} ${a.name}` : id; };
    const closeIndex = input.indices.get(closeMonth) ?? null;
    const missingIdx = new Set<YearMonth>();
    if (!closeIndex || !closeIndex.gt(0)) missingIdx.add(closeMonth);

    const details: FaDetail[] = [];
    const lines = new Map<string, Dec>(); // cuenta|leyenda → importe (positivo Debe, negativo Haber)
    const origin = new Map<string, Dec>(); // cuenta|mes de origen → importe
    const post = (accountId: string, amount: Dec, memo: string, month: YearMonth) => {
        if (amount.isZero()) return;
        const k = `${accountId}|${memo}`;
        lines.set(k, (lines.get(k) ?? ZERO).add(amount));
        const o = `${accountId}|${month}`;
        origin.set(o, (origin.get(o) ?? ZERO).add(amount));
    };
    const used = new Map<string, "COST" | "ACCUMULATED">();

    const checkAccount = (asset: FaAsset, id: string | null, what: string, expect: (a: FaAccount) => string | null) => {
        if (!id) return;
        const a = byId.get(id);
        if (!a) return block("ACCOUNT_UNKNOWN", `${asset.description}: la cuenta de ${what} no está en el plan del cliente.`, { assetId: asset.id });
        if (!a.imputable) return block("ACCOUNT_NOT_IMPUTABLE", `${asset.description}: la cuenta de ${what} (${label(id)}) no es imputable.`, { assetId: asset.id, accountId: id });
        const msg = expect(a);
        if (msg) warn("ACCOUNT_ATTRIBUTES", `${asset.description}: ${msg}`, { assetId: asset.id, accountId: id });
    };

    const assets = [...input.assets].sort((x, y) => x.acquisitionDate.localeCompare(y.acquisitionDate) || x.description.localeCompare(y.description, "es"));
    const assetById = new Map(assets.map((a) => [a.id, a]));
    for (const asset of assets) {
        if (asset.acquisitionDate > endDate) continue; // alta posterior al cierre
        if (asset.disposalDate && asset.disposalDate < startDate) continue; // dado de baja antes del ejercicio
        const existsAtStart = asset.acquisitionDate < startDate;
        const disposed = !!asset.disposalDate && asset.disposalDate <= endDate;
        const n = existsAtStart ? fiscalYearsBetween(asset.acquisitionDate, startDate) : 0;
        const life = asset.usefulLifeYears;
        const historic = figures(asset.cost, life, n, existsAtStart, disposed);

        const group: EspGroup = asset.annex === "I" ? "FIXED_ASSETS" : "INTANGIBLES";
        const groupLabel = asset.annex === "I" ? "Bienes de uso" : "Activos intangibles";
        checkAccount(asset, asset.assetAccountId, "origen", (a) => (a.espGroup === group ? null : `la cuenta de origen ${label(a.id)} no tiene el rubro «${groupLabel}» en sus atributos de EECC.`));
        checkAccount(asset, asset.accumulatedAccountId, "amortización acumulada", (a) => (a.espGroup === group ? null : `la cuenta de amortización acumulada ${label(a.id)} tiene que tener el rubro «${groupLabel}» (regulariza el activo).`));
        checkAccount(asset, asset.expenseAccountId, "amortización del ejercicio", (a) => (a.espGroup === "RESULT" && a.expenseNature === "DEPRECIATION" ? null : `la cuenta ${label(a.id)} tendría que ser de resultado con naturaleza «Amortizaciones» (Anexo IV).`));
        checkAccount(asset, asset.disposalAccountId, "resultado de la baja", (a) => (a.espGroup === "RESULT" ? null : `la cuenta ${label(a.id)} tendría que ser de resultado.`));
        if (life > 0 && (!asset.accumulatedAccountId || !asset.expenseAccountId)) block("ACCOUNTS_MISSING", `${asset.description}: faltan las cuentas de amortización.`, { assetId: asset.id });
        used.set(asset.assetAccountId, "COST");
        if (asset.accumulatedAccountId) used.set(asset.accumulatedAccountId, "ACCUMULATED");

        const om = monthOf(asset.acquisitionDate);
        const idx = input.indices.get(om);
        let coefficient: Dec | null = null;
        if (!idx || !idx.gt(0)) missingIdx.add(om);
        else if (closeIndex && closeIndex.gt(0)) coefficient = closeIndex.div(idx);
        const restated = coefficient ? figures(roundMoney(asset.cost.mul(coefficient)), life, n, existsAtStart, disposed) : null;

        // Asiento del ejercicio (libro histórico, al cierre).
        if (!historic.depreciation.isZero() && asset.expenseAccountId && asset.accumulatedAccountId) {
            post(asset.expenseAccountId, historic.depreciation, "Amortización del ejercicio", om);
            post(asset.accumulatedAccountId, historic.depreciation.neg(), "Amortización del ejercicio", om);
        }
        if (disposed) {
            if (!asset.disposalAccountId) {
                warn("DISPOSAL_NOT_POSTED", `${asset.description}: la baja del ${asset.disposalDate} no tiene cuenta de resultado; el asiento no la registra (verificá que esté contabilizada).`, { assetId: asset.id });
            } else if (!asset.accumulatedAccountId && !historic.accumStart.isZero()) {
                block("ACCOUNTS_MISSING", `${asset.description}: falta la cuenta de amortización acumulada para la baja.`, { assetId: asset.id });
            } else {
                post(asset.assetAccountId, asset.cost.neg(), "Baja de bienes", om);
                if (asset.accumulatedAccountId) post(asset.accumulatedAccountId, historic.accumStart, "Baja de bienes", om);
                post(asset.disposalAccountId, asset.cost.sub(historic.accumStart), "Baja de bienes", om);
            }
        }

        const status: FaDetail["status"] = existsAtStart ? (disposed ? "DISPOSED" : "ACTIVE") : disposed ? "ADDED_DISPOSED" : "ADDED";
        details.push({ assetId: asset.id, annex: asset.annex, category: asset.category.trim(), description: asset.description, acquisitionDate: asset.acquisitionDate, usefulLifeYears: life, yearsBefore: n, status, coefficient, historic, restated });
    }
    if (missingIdx.size) warn("INDEX_MISSING", `Faltan índices FACPCE de ${[...missingIdx].sort().join(", ")}: los anexos en moneda de cierre quedan incompletos.`);

    // Renglones por anexo y rubro.
    const rowMap = new Map<string, FaRow>();
    for (const d of details) {
        const k = `${d.annex}|${d.category.toLocaleLowerCase("es")}`;
        const r: FaRow = rowMap.get(k) ?? { annex: d.annex, category: d.category, historic: zeroFigures(), restated: zeroFigures() };
        r.historic = addFigures(r.historic, d.historic);
        r.restated = r.restated && d.restated ? addFigures(r.restated, d.restated) : null;
        rowMap.set(k, r);
    }
    const rows = [...rowMap.values()].sort((a, b) => a.annex.localeCompare(b.annex) || a.category.localeCompare(b.category, "es"));
    const totals = Object.fromEntries(FA_ANNEXES.map((x) => {
        const rs = rows.filter((r) => r.annex === x);
        return [x, {
            historic: rs.reduce((acc, r) => addFigures(acc, r.historic), zeroFigures()),
            restated: rs.every((r) => r.restated) ? rs.reduce((acc, r) => addFigures(acc, r.restated as FaFigures), zeroFigures()) : null,
        }];
    })) as FaResult["totals"];

    // Asiento: Debe primero, por código de cuenta.
    const codeOf = (id: string) => byId.get(id)?.code ?? "";
    const byCode = (a: string, b: string) => codeOf(a).localeCompare(codeOf(b), "es", { numeric: true });
    const entryLines: FaEntryLine[] = [...lines.entries()]
        .filter(([, v]) => !v.isZero())
        .map(([k, v]) => { const [accountId, memo] = k.split("|"); return { accountId, debit: v.isPositive() ? v : ZERO, credit: v.isNegative() ? v.abs() : ZERO, memo }; })
        .sort((a, b) => Number(b.debit.gt(0)) - Number(a.debit.gt(0)) || byCode(a.accountId, b.accountId) || a.memo.localeCompare(b.memo, "es"));
    const originLines: FaOriginLine[] = [...origin.entries()]
        .filter(([, v]) => !v.isZero())
        .map(([k, v]) => { const [accountId, originMonth] = k.split("|"); return { accountId, amount: v, originMonth }; })
        .sort((a, b) => byCode(a.accountId, b.accountId) || a.originMonth.localeCompare(b.originMonth));

    // Control cruzado: saldo del mayor (con el asiento propuesto) contra el anexo, por cuenta.
    const effect = new Map<string, Dec>();
    for (const l of entryLines) effect.set(l.accountId, (effect.get(l.accountId) ?? ZERO).add(l.debit).sub(l.credit));
    const ledger: FaLedgerCheck[] = [];
    for (const [accountId, kind] of [...used.entries()].sort(([a], [b]) => byCode(a, b))) {
        const ds = details.filter((d) => {
            const a = assetById.get(d.assetId);
            return !!a && (kind === "COST" ? a.assetAccountId === accountId : a.accumulatedAccountId === accountId);
        });
        const expected = kind === "COST" ? sum(ds.map((d) => d.historic.costEnd)) : sum(ds.map((d) => d.historic.accumEnd)).neg();
        const ledgerBal = (input.ledgerBalances.get(accountId) ?? ZERO).add(effect.get(accountId) ?? ZERO);
        const difference = ledgerBal.sub(expected);
        ledger.push({ accountId, kind, expected, ledger: ledgerBal, difference });
        if (!difference.isZero()) warn("LEDGER_DIFFERENCE", `${label(accountId)}: el mayor al cierre (con este asiento) da ${ledgerBal.toFixed(2)} y el anexo ${expected.toFixed(2)} (diferencia ${difference.toFixed(2)}).`, { accountId });
    }

    return { closeMonth, details, rows, totals, entryLines, originLines, ledger, issues, blocked: issues.some((i) => i.level === "BLOCK") };
}

// ── Serialización (papel guardado) y huella ───────────────────────────────────

const s2 = (x: Dec) => x.toFixed(2);
type FiguresText = Record<keyof FaFigures, string>;
const sf = (f: FaFigures) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, s2(v)])) as FiguresText;
export function serializeFixedAssets(r: FaResult) {
    return {
        closeMonth: r.closeMonth,
        details: r.details.map((d) => ({ ...d, coefficient: d.coefficient ? d.coefficient.toDecimalPlaces(6).toFixed(6) : null, historic: sf(d.historic), restated: d.restated ? sf(d.restated) : null })),
        rows: r.rows.map((x) => ({ annex: x.annex, category: x.category, historic: sf(x.historic), restated: x.restated ? sf(x.restated) : null })),
        totals: Object.fromEntries(Object.entries(r.totals).map(([k, v]) => [k, { historic: sf(v.historic), restated: v.restated ? sf(v.restated) : null }])) as Record<FaAnnex, { historic: FiguresText; restated: FiguresText | null }>,
        entryLines: r.entryLines.map((l) => ({ accountId: l.accountId, debit: s2(l.debit), credit: s2(l.credit), memo: l.memo })),
        originLines: r.originLines.map((l) => ({ accountId: l.accountId, amount: s2(l.amount), originMonth: l.originMonth })),
        ledger: r.ledger.map((l) => ({ accountId: l.accountId, kind: l.kind, expected: s2(l.expected), ledger: s2(l.ledger), difference: s2(l.difference) })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type FaPaper = ReturnType<typeof serializeFixedAssets>;

/** Texto canónico de los datos y del resultado (la huella detecta cambios desde el cálculo guardado). */
export function fixedAssetsCanonical(input: FaInput, r: FaResult): string {
    return JSON.stringify({
        fy: input.fiscalYear,
        assets: [...input.assets].sort((a, b) => a.id.localeCompare(b.id)).map((a) => [a.id, a.annex, a.category, a.description, a.acquisitionDate, s2(a.cost), a.usefulLifeYears, a.assetAccountId, a.accumulatedAccountId, a.expenseAccountId, a.disposalDate, a.disposalAccountId]),
        entry: r.entryLines.map((l) => [l.accountId, s2(l.debit), s2(l.credit), l.memo]),
        origin: r.originLines.map((l) => [l.accountId, s2(l.amount), l.originMonth]),
        coef: r.details.map((d) => [d.assetId, d.coefficient ? d.coefficient.toDecimalPlaces(10).toString() : null]),
        ledger: r.ledger.map((l) => [l.accountId, s2(l.ledger)]),
        issues: r.issues.map((i) => [i.level, i.code, i.assetId ?? "", i.accountId ?? ""]),
    });
}

// ── Validación de la ficha del bien ───────────────────────────────────────────

export interface FaAssetFields {
    annex: FaAnnex; category: string; description: string; acquisitionDate: string; cost: Dec; usefulLifeYears: number;
    assetAccountId: string; accumulatedAccountId: string | null; expenseAccountId: string | null;
    disposalDate: string | null; disposalAccountId: string | null;
    /** Precio de venta sin IVA. null: no se vendió o falta. */
    disposalPrice: Dec | null;
    carCap: boolean | null;
    invoices: FaInvoiceLink[];
}
export const FA_INVOICE_KINDS = ["PURCHASE", "SALE"] as const;
export type FaInvoiceKind = (typeof FA_INVOICE_KINDS)[number];
/** Parte de una factura que corresponde al bien. PURCHASE incluye los gastos de la compra: flete, patentamiento, instalación. */
export interface FaInvoiceLink { invoiceId: string; kind: FaInvoiceKind; amount: Dec }
const AMOUNT = /^\d{1,13}(\.\d{1,2})?$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const validDate = (v: string) => DATE.test(v) && new Date(`${v}T00:00:00.000Z`).toISOString().slice(0, 10) === v;
const idOf = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 40 ? v : null);
const optionalId = (v: unknown) => (v == null || v === "" ? null : idOf(v));

/** Valida los datos de un bien; devuelve los campos normalizados o el primer error (campo y mensaje). */
export function parseAssetFields(raw: unknown): { ok: true; value: FaAssetFields } | { ok: false; field: string; message: string } {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const fail = (field: string, message: string) => ({ ok: false as const, field, message });
    if (b.annex !== "I" && b.annex !== "II") return fail("annex", "Elegí el anexo (bienes de uso o intangibles).");
    const category = typeof b.category === "string" ? b.category.trim() : "";
    if (!category || category.length > 80) return fail("category", "Escribí el rubro (hasta 80 caracteres).");
    const description = typeof b.description === "string" ? b.description.trim() : "";
    if (!description || description.length > 200) return fail("description", "Escribí la descripción (hasta 200 caracteres).");
    const acquisitionDate = typeof b.acquisitionDate === "string" ? b.acquisitionDate : "";
    if (!validDate(acquisitionDate)) return fail("acquisitionDate", "Fecha de alta inválida.");
    const costText = typeof b.cost === "number" ? String(b.cost) : typeof b.cost === "string" ? b.cost.trim() : "";
    if (!AMOUNT.test(costText) || D(costText).lte(0)) return fail("cost", "Escribí el costo de origen (mayor que cero, hasta dos decimales).");
    const life = typeof b.usefulLifeYears === "number" ? b.usefulLifeYears : typeof b.usefulLifeYears === "string" && /^\d{1,3}$/.test(b.usefulLifeYears) ? Number(b.usefulLifeYears) : NaN;
    if (!Number.isInteger(life) || life < 0 || life > 100) return fail("usefulLifeYears", "Vida útil en años: entre 0 (no se amortiza) y 100.");
    const assetAccountId = idOf(b.assetAccountId);
    if (!assetAccountId) return fail("assetAccountId", "Elegí la cuenta de origen.");
    const accumulatedAccountId = optionalId(b.accumulatedAccountId);
    const expenseAccountId = optionalId(b.expenseAccountId);
    if (life > 0 && !accumulatedAccountId) return fail("accumulatedAccountId", "Elegí la cuenta de amortización acumulada.");
    if (life > 0 && !expenseAccountId) return fail("expenseAccountId", "Elegí la cuenta de amortización del ejercicio.");
    let disposalDate: string | null = null;
    if (b.disposalDate != null && b.disposalDate !== "") {
        if (typeof b.disposalDate !== "string" || !validDate(b.disposalDate)) return fail("disposalDate", "Fecha de baja inválida.");
        disposalDate = b.disposalDate;
    }
    if (disposalDate && disposalDate < acquisitionDate) return fail("disposalDate", "La baja no puede ser anterior al alta.");
    const priceText = typeof b.disposalPrice === "string" ? b.disposalPrice.trim() : "";
    if (priceText && !disposalDate) return fail("disposalDate", "Para cargar el precio de venta, escribí la fecha de baja.");
    if (priceText && !AMOUNT.test(priceText)) return fail("disposalPrice", "Revisá el precio de venta.");
    if (b.carCap != null && typeof b.carCap !== "boolean") return fail("carCap", "Indicá si el auto lleva tope.");
    const raws = b.invoices ?? [], invoices: FaInvoiceLink[] = [];
    if (!Array.isArray(raws) || raws.length > 50) return fail("invoices", "Revisá las facturas asociadas.");
    for (const r of raws as Record<string, unknown>[]) {
        const invoiceId = idOf(r?.invoiceId), kind = FA_INVOICE_KINDS.find((k) => k === r?.kind);
        if (!invoiceId || !kind || invoices.some((x) => x.invoiceId === invoiceId && x.kind === kind)) return fail("invoices", "Revisá las facturas asociadas.");
        if (typeof r.amount !== "string" || !AMOUNT.test(r.amount) || D(r.amount).lte(0)) return fail("invoices", "Cada factura asociada lleva un importe mayor que cero.");
        invoices.push({ invoiceId, kind, amount: D(r.amount) });
    }
    const linked = (kind: FaInvoiceKind) => sum(invoices.filter((x) => x.kind === kind).map((x) => x.amount));
    if (linked("PURCHASE").gt(costText)) return fail("cost", "El costo no puede ser menor que la suma de sus facturas de compra.");
    if (linked("SALE").gt(priceText || 0)) return fail("disposalPrice", "El precio de venta no puede ser menor que la suma de sus facturas de venta.");
    return {
        ok: true,
        value: {
            annex: b.annex, category, description, acquisitionDate, cost: D(costText), usefulLifeYears: life,
            assetAccountId, accumulatedAccountId, expenseAccountId,
            disposalDate, disposalAccountId: disposalDate ? optionalId(b.disposalAccountId) : null,
            disposalPrice: priceText ? D(priceText) : null, carCap: b.carCap ?? null, invoices,
        },
    };
}
