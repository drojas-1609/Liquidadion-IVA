import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { isModeled, voucherSign } from "../invoice-model";
import { applyBooks } from "./books";
import { loadBooks } from "./books-store";
import { settleSales } from "./asset-sales";
import { autoSales, disposedAsset } from "./asset-sales-auto";
import { loadConditions, PURCHASE_SELECT, purchaseRow, VOUCHER, z } from "./purchases";
import { activityKey, summarize, type ExpenseRow, type IncomeRow } from "./summary";
import { applyTreaties } from "./treaties";
import { hasBusiness, personInflation } from "./inflation";
import { applyInflationBooks } from "./inflation-books";
import { regimeNotes, settleRegime, suggestRegime } from "./regime";
import { computeTax } from "./tax";
import { settleWealth } from "./wealth";
import { carryWealth } from "./wealth-types";
import { applyShares, type PartnerShare } from "./shares";
import { EMPTY_YEAR, parseYearData, type YearData } from "./types";

type Db = Pick<Prisma.TransactionClient, "invoice" | "invoiceItem" | "fixedAssetInvoice" | "invoiceVatLine" | "clientIncomeTaxYear" | "facpceIndex" | "clientCounterparty"> & Parameters<typeof loadBooks>[0];

/** Los importes corregidos son de un año; la categoría y el tope del auto siguen. */
const keepChoices = (books: YearData["books"]) => Object.fromEntries(Object.entries(books).flatMap(([k, { category, car }]) => (category === undefined && !car ? [] : [[k, { ...(category !== undefined && { category }), ...(car && { car }) }]])));

/** Lo que se repite de un año a otro: categorías, modalidad y familia. Importes y confirmaciones se cargan de nuevo. */
const fromPrior = (d: YearData): YearData => ({ ...d, books: keepChoices(d.books), withholdings: [], regime: EMPTY_YEAR.regime, adjustments: [], sales: [], incomes: [], losses: {}, investmentLosses: {}, derivativeLosses: {}, foreignSalesLosses: {}, foreignPropertyLosses: {}, foreign: EMPTY_YEAR.foreign, foreignDeductions: {}, inflation: EMPTY_YEAR.inflation, wealth: carryWealth(d.wealth), deductions: {}, credits: {}, family: d.family.map((r) => ({ ...r, months: 12 })), special: { personalWork: d.special.personalWork, newProfessional: false, contributionsPaid: false } });

/** Resumen e impuesto del año. shares: participaciones en sociedades simples, que salen de los papeles de cada sociedad. */
export async function loadIncomeTaxYear(db: Db, scope: { organizationId: string; clientId: string }, year: number, today: string, currentMonotributo = false, shares: PartnerShare[] = []) {
    const saved = await db.clientIncomeTaxYear.findMany({ where: { ...scope, year: { lte: year } }, select: { year: true, data: true, updatedAt: true }, orderBy: { year: "asc" } });
    const row = saved.find((r) => r.year === year), prior = saved.find((r) => r.year === year - 1);
    const read = (json: unknown): YearData => { const r = parseYearData(json); if (!r.ok) throw new Error("ClientIncomeTaxYear.data inválido"); return r.value; };
    const priorData = prior ? read(prior.data) : null, own = row ? read(row.data) : priorData ? fromPrior(priorData) : EMPTY_YEAR;
    const regime = settleRegime(own.regime, year, currentMonotributo), since = regime.transitionFrom ?? `${year}-01-01`;

    const where = { organizationId: scope.organizationId, period: { clientId: scope.clientId }, voucherDate: { gte: new Date(`${since}T00:00:00Z`), lt: new Date(Date.UTC(year + 1, 0, 1)) } } satisfies Prisma.InvoiceWhereInput;
    // Renglones y prorrateo aparte y no anidados: con miles de facturas, PostgreSQL rechaza la consulta anidada (stack depth).
    const [invoices, itemRows, globalRows, indexRows, conditions, linkRows] = await Promise.all([db.invoice.findMany({
        where,
        select: {
            ...PURCHASE_SELECT, voucherDate: true, activityCode: true, grossIncomeTaxBaseAmount: true, nationalPerceptionAmount: true,
        },
    }),
    db.invoiceItem.findMany({ where: { invoice: { ...where, category: "SALES" } }, select: { invoiceId: true, activityCode: true, netAmount: true, exemptAmount: true, nonTaxedAmount: true } }),
    db.invoiceVatLine.findMany({ where: { creditAllocation: "GLOBAL_PRORATION", invoice: { ...where, category: "PURCHASES" } }, select: { invoiceId: true, vatAmount: true } }),
    // La serie de FACPCE sigue al IPC nacional desde 2017: la variación entre diciembres es la misma.
    db.facpceIndex.findMany({ where: { month: { gte: "2017-12", lte: `${year}-12` } }, select: { month: true, value: true } }),
    loadConditions(db, scope),
    db.fixedAssetInvoice.findMany({ where: { kind: "PURCHASE", invoice: { ...where, category: "PURCHASES" } }, select: { invoiceId: true, amount: true } }),
    ]);
    const itemsOf = Map.groupBy(itemRows, (r) => r.invoiceId), globalOf = Map.groupBy(globalRows, (r) => r.invoiceId), linkedOf = Map.groupBy(linkRows, (r) => r.invoiceId);
    const income: IncomeRow[] = [], expenses: ExpenseRow[] = [];
    const letters: { letter: string; date: string }[] = [];
    let nationalPerceptions = ZERO;
    const personal: { month: string; note: string; amount: Prisma.Decimal }[] = [];
    for (const i of invoices) {
        const month = i.voucherDate!.getUTCMonth() + 1, modeled = isModeled(i) && i.voucherCode !== null;
        const sign = modeled ? voucherSign(i.voucherCode!) : 1;
        const date = i.voucherDate!.toISOString().slice(0, 10), priorYear = date < `${year}-01-01`, simplified = regime.simplified(date), letter = i.voucherCode === null ? null : VOUCHER.get(i.voucherCode)?.letter ?? null;
        if (i.category === "SALES") {
            if (priorYear) continue;
            if (letter) letters.push({ letter, date });
            const items = itemsOf.get(i.id);
            if (items) for (const it of items) income.push({ month, simplified, activity: activityKey(it.activityCode ?? i.activityCode), amount: sum([it.netAmount, it.exemptAmount, it.nonTaxedAmount]).times(sign) });
            else income.push({ month, simplified, activity: activityKey(i.activityCode), amount: modeled ? sum([i.taxedNetAmount, i.netWithoutVatBreakdownAmount, i.nonTaxedAmount, i.exemptAmount].map(z)).times(sign) : i.netAmount });
            continue;
        }
        if (!priorYear) nationalPerceptions = nationalPerceptions.plus(z(i.nationalPerceptionAmount).times(sign));
        const globalVat = sum((globalOf.get(i.id) ?? []).map((l) => l.vatAmount));
        const whole = purchaseRow(i, globalVat, conditions), linked = sum((linkedOf.get(i.id) ?? []).map((l) => l.amount));
        // Flete, patentamiento o instalación sumados al costo de un bien: se amortizan con él y no son gasto del año.
        if (!priorYear && !simplified && !linked.isZero()) expenses.push({ ...whole, amount: linked, capitalGoods: true, registered: true, month, simplified, priorYear, proratedVat: ZERO });
        const row = priorYear || simplified ? whole : { ...whole, amount: whole.amount.minus(linked) }, { amount } = row;
        if (amount.isZero() && !linked.isZero()) continue;
        // La factura B no discrimina el IVA: no se sabe el neto deducible.
        const transition = !simplified || !regime.transitionFrom ? undefined : letter === "B" ? null : modeled ? amount.minus(z(i.totalVatAmount).minus(z(i.directComputableVatCreditAmount)).minus(globalVat).times(sign)) : amount;
        // Una compra personal pagada por la empresa es un retiro, por lo que se pagó y no por el neto (art. 106 inc. d) I 1).
        if (!priorYear && !simplified && own.suppliers[row.supplier] === 0) personal.push({ month: `${year}-${String(month).padStart(2, "0")}`, note: row.name, amount: i.totalAmount.times(sign) });
        expenses.push({ ...row, month, simplified, priorYear, transition, proratedVat: globalVat.times(sign) });
    }
    const [ty, tm] = today.split("-").map(Number);
    const monthly = Object.fromEntries(indexRows.map((r) => [r.month, r.value.toString()]));
    const indexes = Object.fromEntries(indexRows.filter((r) => r.month.endsWith("-12")).map((r) => [r.month.slice(0, 4), r.value.toString()]));
    // Compras de bienes de uso por mes y proveedor, para proponerlas en el ajuste dinámico (art. 106 inc. d) I 5).
    const byMonth = (rows: { month: string; note: string; amount: Prisma.Decimal }[]) => [...Map.groupBy(rows, (r) => `${r.month}|${r.note}`).values()].map((g) => ({ month: g[0].month, note: g[0].note.trim().slice(0, 300), amount: sum(g.map((r) => r.amount)) })).filter((p) => p.amount.greaterThan(0)).map((p) => ({ ...p, amount: p.amount.toFixed(2) })).sort((a, b) => a.month.localeCompare(b.month));
    const purchases = byMonth(expenses.filter((e) => e.capitalGoods && !e.registered && !e.priorYear).map((e) => ({ month: `${year}-${String(e.month).padStart(2, "0")}`, note: e.name, amount: e.amount })));
    const elapsed = year < ty ? 12 : year > ty ? 0 : tm;
    const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const defaultExpense = summarize(income, expenses, own, elapsed, regime.monotributo).defaultExpense;
    const input = await loadBooks(db, scope, year, { from: regime.split && own.regime.kind === "TO_GENERAL" ? own.regime.from : `${year}-01-01`, to: regime.split && own.regime.kind === "TO_MONOTRIBUTO" ? dayBefore(own.regime.from) : `${year}-12-31`, salesMonths: [...new Set(income.filter((r) => !r.simplified && (year < ty || r.month < tm)).map((r) => r.month))].sort((a, b) => a - b) });
    // En monotributo la venta no va por el régimen general, y con cambio de régimen la fecha decide: las carga el estudio.
    const auto = regime.monotributo ? { sales: [], missing: [] } : regime.split ? { sales: [], missing: input.sold.some((a) => !own.sales.some((s) => s.id === a.id)) ? ["Hay bienes de uso dados de baja en un año con cambio de régimen: si se vendieron, cargalos en «Venta de bienes de uso»."] : [] }
        : autoSales(input.sold, own.sales, { categoryOf: (id) => own.books[`F:${id}`]?.category ?? defaultExpense, person: true, replaced: saved.some((r) => r.year < year && read(r.data).sales.some((s) => s.replace)) });
    const data = { ...own, sales: [...own.sales, ...auto.sales] };
    // El ajuste por inflación alcanza a la empresa unipersonal, no a la profesión (arts. 53 y 105).
    const sales = settleSales([...saved.filter((r) => r.year < year).map((r) => ({ year: r.year, sales: read(r.data).sales })), { year, sales: data.sales }].map((p) => ({ start: `${p.year}-01-01`, end: `${p.year}-12-31`, sales: p.sales })), monthly, { adjusts: (s) => s.category === 3 && !(regime.split && s.sold.startsWith(`${year}-`)), books: false });
    // Sin empresa propia, en monotributo o con cambio de régimen no hay ajuste: no se completa solo.
    const automatic = regime.monotributo || regime.split || !hasBusiness(data) ? null : applyInflationBooks(data, input.inflation, input.assets, year, defaultExpense);
    const inflation = personInflation(automatic ? { ...data, inflation: automatic.inflation } : data, year, monthly, sales.startValue, regime.split);
    const calculate = (d: YearData) => { const summary = summarize(income, expenses, d, elapsed, regime.monotributo, sales.lines, inflation); return { summary, tax: computeTax(summary, d, year, indexes) }; };
    const books = applyBooks(data, {
        ...input,
        capitalGoods: sum(expenses.filter((e) => e.capitalGoods && !e.registered && !e.priorYear && !e.simplified).map((e) => e.amount)),
        nationalPerceptions,
    }, { year, indexes: monthly, defaultExpense, monotributo: regime.monotributo, generalMonths: regime.split ? regime.generalMonths : 12 });
    const { full, bankTax } = applyShares(applyTreaties(books.full), shares, (d) => { const { tax } = calculate(d); return tax && D(tax.tax); });
    const result = calculate(full);
    const wealth = { ...settleWealth(full, result.summary, result.tax, year, sales.wealthGap, priorData?.wealth ?? null), carried: priorData ? carryWealth(priorData.wealth).items : [] };
    const suggested = suggestRegime(data.regime, year, regime, letters);
    if (automatic && inflation.applies) books.view.missing.push(...automatic.view.missing);
    books.view.missing.push(...auto.missing);
    return { data: own, disposed: input.sold.map((a) => disposedAsset(a, `${year}-01-01`, auto.sales.some((s) => s.id === a.id))), books: books.view, monotributo: regime.monotributo, regime: { split: regime.split, transitionFrom: regime.transitionFrom, suggestion: suggested.suggestion, notes: [...(suggested.note ? [suggested.note] : []), ...regimeNotes(data, year, regime)] }, version: row?.updatedAt.toISOString() ?? null, copiedFromPrior: !row && !!prior, ...result, wealth, sales, inflation: { ...inflation, purchases: purchases.filter((p) => !input.assets.some((a) => a.acquired.startsWith(p.month) && a.cost.equals(p.amount))), personal: byMonth(personal), opening: automatic?.view.opening ?? {}, items: automatic?.view.items ?? [] }, shareBankTax: bankTax };
}
