import "server-only";
import type { Prisma } from "@prisma/client";
import { purchaseExpense } from "../accounting/journal-books";
import { D, sum, ZERO } from "../decimal";
import { VOUCHER_TYPES } from "../arca/catalogs";
import { isModeled, voucherSign } from "../invoice-model";
import { settleSales } from "./asset-sales";
import { activityKey, summarize, type ExpenseRow, type IncomeRow } from "./summary";
import { personInflation } from "./inflation";
import { regimeNotes, settleRegime, suggestRegime } from "./regime";
import { computeTax } from "./tax";
import { settleWealth } from "./wealth";
import { carryWealth } from "./wealth-types";
import { applyShares, type PartnerShare } from "./shares";
import { EMPTY_YEAR, NONE, parseYearData, type YearData } from "./types";

type Db = Pick<Prisma.TransactionClient, "invoice" | "invoiceItem" | "invoiceVatLine" | "clientIncomeTaxYear" | "facpceIndex">;
const LETTER = new Map(VOUCHER_TYPES.map((v) => [v.code, v.letter as string]));
const z = (v: Prisma.Decimal | null | undefined) => (v ? D(v) : ZERO);

/** Lo que se repite de un año a otro: categorías, modalidad y familia. Importes y confirmaciones se cargan de nuevo. */
const fromPrior = (d: YearData): YearData => ({ ...d, regime: EMPTY_YEAR.regime, adjustments: [], sales: [], incomes: [], losses: {}, investmentLosses: {}, derivativeLosses: {}, foreignSalesLosses: {}, foreign: EMPTY_YEAR.foreign, inflation: EMPTY_YEAR.inflation, wealth: carryWealth(d.wealth), deductions: {}, credits: {}, family: d.family.map((r) => ({ ...r, months: 12 })), special: { personalWork: d.special.personalWork, newProfessional: false, contributionsPaid: false } });

/** Resumen e impuesto del año. shares: participaciones en sociedades simples, que salen de los papeles de cada sociedad. */
export async function loadIncomeTaxYear(db: Db, scope: { organizationId: string; clientId: string }, year: number, today: string, currentMonotributo = false, shares: PartnerShare[] = []) {
    const saved = await db.clientIncomeTaxYear.findMany({ where: { ...scope, year: { lte: year } }, select: { year: true, data: true, updatedAt: true }, orderBy: { year: "asc" } });
    const own = saved.find((r) => r.year === year), prior = saved.find((r) => r.year === year - 1);
    const read = (json: unknown): YearData => { const r = parseYearData(json); if (!r.ok) throw new Error("ClientIncomeTaxYear.data inválido"); return r.value; };
    const priorData = prior ? read(prior.data) : null, data = own ? read(own.data) : priorData ? fromPrior(priorData) : EMPTY_YEAR;
    const regime = settleRegime(data.regime, year, currentMonotributo), since = regime.transitionFrom ?? `${year}-01-01`;

    const where = { organizationId: scope.organizationId, period: { clientId: scope.clientId }, voucherDate: { gte: new Date(`${since}T00:00:00Z`), lt: new Date(Date.UTC(year + 1, 0, 1)) } } satisfies Prisma.InvoiceWhereInput;
    // Renglones y prorrateo aparte y no anidados: con miles de facturas, PostgreSQL rechaza la consulta anidada (stack depth).
    const [invoices, itemRows, globalRows, indexRows] = await Promise.all([db.invoice.findMany({
        where,
        select: {
            id: true, category: true, voucherDate: true, voucherCode: true, netAmount: true, vatAmount: true, totalAmount: true, activityCode: true, purchaseCreditConcept: true,
            counterpartyDocType: true, counterpartyDocNumber: true, counterpartyName: true, grossIncomeTaxBaseAmount: true,
            taxedNetAmount: true, totalVatAmount: true, directComputableVatCreditAmount: true, netWithoutVatBreakdownAmount: true, nonTaxedAmount: true, exemptAmount: true,
            nationalPerceptionAmount: true, municipalPerceptionAmount: true, internalTaxesAmount: true, otherTaxesAmount: true, voucherTotalAmount: true,
        },
    }),
    db.invoiceItem.findMany({ where: { invoice: { ...where, category: "SALES" } }, select: { invoiceId: true, activityCode: true, netAmount: true, exemptAmount: true, nonTaxedAmount: true } }),
    db.invoiceVatLine.findMany({ where: { creditAllocation: "GLOBAL_PRORATION", invoice: { ...where, category: "PURCHASES" } }, select: { invoiceId: true, vatAmount: true } }),
    // La serie de FACPCE sigue al IPC nacional desde 2017: la variación entre diciembres es la misma.
    db.facpceIndex.findMany({ where: { month: { gte: "2017-12", lte: `${year}-12` } }, select: { month: true, value: true } }),
    ]);
    const itemsOf = Map.groupBy(itemRows, (r) => r.invoiceId), globalOf = Map.groupBy(globalRows, (r) => r.invoiceId);
    const income: IncomeRow[] = [], expenses: ExpenseRow[] = [];
    const letters: { letter: string; date: string }[] = [];
    let nationalPerceptions = ZERO;
    for (const i of invoices) {
        const month = i.voucherDate!.getUTCMonth() + 1, modeled = isModeled(i) && i.voucherCode !== null;
        const sign = modeled ? voucherSign(i.voucherCode!) : 1;
        const date = i.voucherDate!.toISOString().slice(0, 10), priorYear = date < `${year}-01-01`, simplified = regime.simplified(date), letter = i.voucherCode === null ? null : LETTER.get(i.voucherCode) ?? null;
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
        const amount = modeled
            ? purchaseExpense({ taxedNet: z(i.taxedNetAmount), netWithoutVat: z(i.netWithoutVatBreakdownAmount), nonTaxed: z(i.nonTaxedAmount), exempt: z(i.exemptAmount), municipalPerception: z(i.municipalPerceptionAmount), otherTaxes: z(i.otherTaxesAmount), totalVat: z(i.totalVatAmount), directComputable: z(i.directComputableVatCreditAmount), globalVat }).plus(z(i.internalTaxesAmount)).times(sign)
            : i.totalAmount.minus(i.vatAmount);
        const doc = i.counterpartyDocType !== null && i.counterpartyDocNumber && /^\w{1,20}$/.test(i.counterpartyDocNumber) ? `${i.counterpartyDocType}|${i.counterpartyDocNumber}` : NONE;
        // La factura B no discrimina el IVA: no se sabe el neto deducible.
        const transition = !simplified || !regime.transitionFrom ? undefined : letter === "B" ? null : modeled ? amount.minus(z(i.totalVatAmount).minus(z(i.directComputableVatCreditAmount)).minus(globalVat).times(sign)) : amount;
        expenses.push({ month, simplified, priorYear, transition, supplier: doc, name: doc === NONE ? "Proveedores sin documento" : i.counterpartyName ?? "", amount, capitalGoods: i.purchaseCreditConcept === "CAPITAL_GOODS", proratedVat: globalVat.times(sign) });
    }
    const [ty, tm] = today.split("-").map(Number);
    const monthly = Object.fromEntries(indexRows.map((r) => [r.month, r.value.toString()]));
    const indexes = Object.fromEntries(indexRows.filter((r) => r.month.endsWith("-12")).map((r) => [r.month.slice(0, 4), r.value.toString()]));
    // El ajuste por inflación alcanza a la empresa unipersonal, no a la profesión (arts. 53 y 105).
    const sales = settleSales([...saved.filter((r) => r.year < year).map((r) => ({ year: r.year, sales: read(r.data).sales })), { year, sales: data.sales }].map((p) => ({ start: `${p.year}-01-01`, end: `${p.year}-12-31`, sales: p.sales })), monthly, { adjusts: (s) => s.category === 3 && !(regime.split && s.sold.startsWith(`${year}-`)), books: false });
    const inflation = personInflation(data, year, monthly, sales.startValue, regime.split);
    // Compras de bienes de uso por mes y proveedor, para proponerlas en el ajuste dinámico (art. 106 inc. d) I 5).
    const purchases = [...Map.groupBy(expenses.filter((e) => e.capitalGoods && !e.priorYear), (e) => `${year}-${String(e.month).padStart(2, "0")}|${e.supplier}`)].map(([key, rows]) => ({ month: key.slice(0, 7), note: rows[0].name.trim().slice(0, 300), amount: sum(rows.map((e) => e.amount)) })).filter((p) => p.amount.greaterThan(0)).map((p) => ({ ...p, amount: p.amount.toFixed(2) })).sort((a, b) => a.month.localeCompare(b.month));
    const calculate = (d: YearData) => { const summary = summarize(income, expenses, d, year < ty ? 12 : year > ty ? 0 : tm, regime.monotributo, sales.lines, inflation); return { summary, tax: computeTax(summary, d, year, indexes) }; };
    const { full, bankTax } = applyShares(data, shares, (d) => { const { tax } = calculate(d); return tax && D(tax.tax); });
    const result = calculate(full);
    const wealth = { ...settleWealth(full, result.summary, result.tax, year, sales.wealthGap, priorData?.wealth ?? null), carried: priorData ? carryWealth(priorData.wealth).items : [] };
    const suggested = suggestRegime(data.regime, year, regime, letters);
    return { data, monotributo: regime.monotributo, regime: { split: regime.split, transitionFrom: regime.transitionFrom, suggestion: suggested.suggestion, notes: [...(suggested.note ? [suggested.note] : []), ...regimeNotes(data, year, regime)] }, version: own?.updatedAt.toISOString() ?? null, copiedFromPrior: !own && !!prior, ...result, wealth, sales, inflation: { ...inflation, purchases }, shareBankTax: bankTax, nationalPerceptions: nationalPerceptions.toFixed(2) };
}
