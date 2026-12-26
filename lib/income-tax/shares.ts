import type { Prisma } from "@prisma/client";
import { D, sum, ZERO } from "../decimal";
import type { PersonCreditKey, IncomeKind, OtherIncome, YearData } from "./types";

type Dec = Prisma.Decimal;
/** Lo que le toca a una persona por una sociedad simple. amount y foreign llevan signo; el resto son importes positivos. foreignSales: acciones y títulos del exterior, al 15 % (art. 94). */
export interface PartnerShare { note: string; amount: string; foreign: string; foreignSales: string; foreignTax: string; withholding: string; perception: string; bankTax: string; donations: string }

const income = (kind: IncomeKind, v: string, note: string): OtherIncome[] => Number(v) === 0 ? [] : [{ kind, note, amount: v.startsWith("-") ? "0.00" : v, expenses: v.startsWith("-") ? v.slice(1) : "0.00" }];

/**
 * Suma las participaciones a lo cargado por el estudio. El impuesto a los débitos de cada sociedad se computa hasta lo que
 * aumenta el impuesto de la persona por sumar esa sociedad (decreto 380/2001, anexo, art. 13). taxOf: impuesto determinado.
 */
export function applyShares(data: YearData, shares: readonly PartnerShare[], taxOf: (d: YearData) => Dec | null) {
    const merge = (list: readonly PartnerShare[], bankTax: Dec = ZERO): YearData => {
        const credits = { ...data.credits }, deductions = { ...data.deductions };
        const plus = (k: PersonCreditKey, v: Dec) => { if (!v.isZero()) credits[k] = v.plus(credits[k] ?? 0).toFixed(2); };
        plus("FOREIGN_TAX", sum(list.map((s) => s.foreignTax)));
        plus("WITHHOLDING", sum(list.map((s) => s.withholding)));
        plus("PERCEPTION", sum(list.map((s) => s.perception)));
        plus("BANK_TAX", bankTax);
        const donations = sum(list.map((s) => s.donations));
        if (!donations.isZero()) deductions.DONATIONS = donations.plus(deductions.DONATIONS ?? 0).toFixed(2);
        return { ...data, credits, deductions, incomes: [...data.incomes, ...list.flatMap((s) => [...income("COMPANY_SHARE", s.amount, s.note), ...income("FOREIGN", s.foreign, s.note), ...income("FOREIGN_SALES", s.foreignSales, s.note)])] };
    };
    const withBankTax = shares.filter((s) => Number(s.bankTax) !== 0), all = withBankTax.length > 0 ? taxOf(merge(shares)) : null;
    const bankTax = withBankTax.map((s) => {
        const without = taxOf(merge(shares.filter((x) => x !== s))), extra = all && without ? all.minus(without) : ZERO;
        const limit = extra.isNegative() ? ZERO : extra, used = limit.lessThan(s.bankTax) ? limit : D(s.bankTax);
        return { note: s.note, used: used.toFixed(2), excess: D(s.bankTax).minus(used).toFixed(2) };
    });
    return { full: merge(shares, sum(bankTax.map((b) => b.used))), bankTax };
}
