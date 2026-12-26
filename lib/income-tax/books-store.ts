import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import { chapterOf, natureFromName, suggestAttributes } from "../eecc/attributes";
import type { SoldAsset } from "./asset-sales-auto";
import type { BooksInput } from "./books";
import { isBankTax } from "./company-types";
import { loadCreditBooks } from "./credits-store";
import type { InflationBooks } from "./inflation-books";
import { loadInflationBooks } from "./inflation-store";

type Db = Pick<Prisma.TransactionClient, "chartAccount" | "journalLine" | "journalEntry" | "fixedAsset" | "bankMovement" | "payrollF931">;
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Ya están en las facturas, los calcula la app o no son del año. */
const OUTSIDE = ["PURCHASES_BOOK", "SALES_BOOK", "CASH_INVOICE", "OPENING", "AXI", "DEPRECIATION", "INVENTORY", "INVESTMENT"];

/** Lo que hay en la contabilidad y en los bienes de uso para la declaración de una persona. from y to: el tramo en el régimen general. salesMonths: meses con ventas, para avisar si falta Ingresos Brutos. */
export async function loadBooks(db: Db, scope: { organizationId: string; clientId: string }, year: number, { from, to, salesMonths }: { from: string; to: string; salesMonths: readonly number[] }): Promise<Omit<BooksInput, "capitalGoods" | "nationalPerceptions"> & { inflation: InflationBooks; sold: SoldAsset[] }> {
    const range = { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) }, books = { ...scope, ledger: "HISTORIC", date: range } satisfies Prisma.JournalEntryWhereInput;
    const plan = await db.chartAccount.findMany({ where: scope, select: { id: true, code: true, name: true, role: true, imputable: true, eeccEspGroup: true, eeccErGroup: true, eeccExpenseNature: true } });
    const names = new Map(plan.map((a) => [a.code, a.name]));
    // Plan sin atributos de EECC: se deducen del nombre y del rubro, como propone el editor del plan.
    const accountsById = new Map(plan.map((a) => { const s = a.eeccEspGroup ? null : suggestAttributes(a, names); return [a.id, { ...a, group: a.eeccEspGroup ?? s?.espGroup, er: a.eeccErGroup ?? s?.erGroup, nature: a.eeccExpenseNature ?? s?.expenseNature ?? natureFromName(a.name) }] as const; }));
    // El asiento manual que cierra las cuentas de resultados contra el patrimonio las dejaría en cero.
    const retained = [...accountsById.values()].filter((a) => a.group === "EQ_RETAINED").map((a) => a.id);
    const [totals, assets, pendingMovements, payroll, stock, iibb, credits, inflation] = await Promise.all([
        db.journalLine.groupBy({ by: ["accountId"], where: { entry: { ...books, kind: { notIn: OUTSIDE }, lines: { none: { accountId: { in: retained } } } } }, _sum: { debit: true, credit: true } }),
        db.fixedAsset.findMany({ where: { ...scope, acquisitionDate: { lte: new Date(`${year}-12-31T00:00:00Z`) } }, select: { id: true, description: true, category: true, acquisitionDate: true, disposalDate: true, cost: true, usefulLifeYears: true, annex: true, carCap: true, disposalPrice: true, invoices: { select: { kind: true, amount: true, invoice: { select: { voucherDate: true } } } } }, orderBy: { acquisitionDate: "asc" } }),
        db.bankMovement.count({ where: { ...scope, date: range, status: { not: "CONFIRMED" } } }),
        db.payrollF931.count({ where: { ...scope, period: { year } } }),
        db.journalEntry.count({ where: { ...books, kind: "INVENTORY" } }),
        db.journalEntry.findMany({ where: { ...books, kind: "IIBB_POSITION" }, select: { date: true } }),
        // Los cinco anticipos vencen en agosto, octubre, diciembre, febrero y abril (RG 5211, art. 4 inc. b): hasta julio, los pagos atrasados.
        loadCreditBooks(db, scope, [...accountsById.values()], { from, to }, { from: `${year}-08-01`, to: `${year + 1}-07-31` }),
        loadInflationBooks(db, scope, [...accountsById.values()], year),
    ]);
    const accounts: BooksInput["accounts"][number][] = [];
    let bankTax = ZERO, social = ZERO;
    for (const t of totals) {
        const a = accountsById.get(t.accountId)!, balance = D(t._sum.debit ?? 0).minus(t._sum.credit ?? 0);
        // Del activo, sólo los débitos: los créditos son lo ya usado.
        if (a.group === "TAX_CREDITS" && (a.role === "IDCB_COMPUTABLE" || isBankTax(a.name))) bankTax = bankTax.plus(t._sum.debit ?? 0);
        if (a.group !== "RESULT") continue;
        if (a.nature === "SOCIAL_CHARGES") social = social.plus(balance);
        accounts.push({ id: a.id, code: a.code, name: a.name, income: chapterOf(names.get(a.code.split(".")[0]) ?? "", a.code) === "INCOME", nature: a.nature, incomeTax: a.er === "INCOME_TAX", balance });
    }
    accounts.sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true }));
    const done = new Set(iibb.map((e) => e.date.getUTCMonth() + 1));
    return {
        accounts, bankTax, credits, inflation, employees: payroll > 0 || social.greaterThan(0), pendingMovements, stock: stock > 0,
        assets: assets.map((a) => ({ id: a.id, name: a.description, category: a.category, acquired: iso(a.acquisitionDate), disposed: a.disposalDate && iso(a.disposalDate), cost: D(a.cost), years: a.usefulLifeYears, linked: sum(a.invoices.filter((i) => i.kind === "PURCHASE").map((i) => i.amount)), carCap: a.carCap })),
        sold: assets.filter((a) => a.annex === "I" && a.disposalDate && a.disposalDate >= range.gte && a.disposalDate <= range.lte).map((a) => {
            const invoices = a.invoices.filter((i) => i.kind === "SALE"), own = invoices.filter((i) => i.invoice.voucherDate?.getUTCFullYear() === year);
            return { id: a.id, name: a.description, rubro: a.category, acquired: iso(a.acquisitionDate), cost: D(a.cost).toFixed(2), years: a.usefulLifeYears, sold: iso(a.disposalDate!), price: a.disposalPrice?.toFixed(2) ?? null, invoiced: sum(own.map((i) => i.amount)).toFixed(2), otherYear: own.length < invoices.length };
        }),
        monthsWithoutIibb: salesMonths.filter((m) => !done.has(m)),
    };
}
