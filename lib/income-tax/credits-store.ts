import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum } from "../decimal";
import { isBankTax } from "./company-types";
import type { CreditBooks } from "./withholdings";

type Db = Pick<Prisma.TransactionClient, "journalLine">;
interface Account { id: string; name: string; role: string | null; group: string | null | undefined }
const INCOME_TAX = /ganancias|iigg/i;

/** Pagos a cuenta de Ganancias registrados en el activo, por el nombre de la cuenta. advances: tramo en que se pagan los anticipos. */
export async function loadCreditBooks(db: Db, scope: { organizationId: string; clientId: string }, accounts: readonly Account[], period: { from: string; to: string }, advances: { from: string; to: string }): Promise<CreditBooks> {
    const credits = accounts.filter((a) => a.group === "TAX_CREDITS"), isBank = (a: Account) => a.role === "IDCB_COMPUTABLE" || isBankTax(a.name);
    const own = (match: RegExp) => credits.filter((a) => INCOME_TAX.test(a.name) && match.test(a.name) && !isBank(a)).map((a) => a.id);
    const advance = own(/anticipo/i), withholding = own(/retenci/i), perception = own(/percepci/i).filter((id) => !withholding.includes(id)), national = credits.filter((a) => a.role === "NATIONAL_PERCEPTIONS" && !perception.includes(a.id)).map((a) => a.id), bank = credits.filter(isBank).map((a) => a.id);
    const entry = (r: { from: string; to: string }) => ({ ...scope, ledger: "HISTORIC", kind: { notIn: ["OPENING", "AXI"] }, date: { gte: new Date(`${r.from}T00:00:00Z`), lte: new Date(`${r.to}T00:00:00Z`) } });
    // Sólo los débitos: los créditos son lo ya usado al determinar el impuesto.
    const [year, paid] = await Promise.all([
        db.journalLine.findMany({ where: { accountId: { in: [...withholding, ...perception, ...national] }, entry: entry(period) }, select: { accountId: true, debit: true } }),
        db.journalLine.findMany({ where: { accountId: { in: [...advance, ...bank] }, entry: { ...entry(advances), lines: { some: { accountId: { in: advance }, debit: { gt: 0 } } } } }, select: { accountId: true, debit: true, credit: true } }),
    ]);
    const total = (lines: { accountId: string; debit: Prisma.Decimal }[], ids: string[]) => sum(lines.filter((l) => ids.includes(l.accountId)).map((l) => l.debit)).toFixed(2);
    return { withholding: total(year, withholding), perception: total(year, perception), national: total(year, national), advance: total(paid, advance), bankTaxUsed: sum(paid.filter((l) => bank.includes(l.accountId)).map((l) => D(l.credit))).toFixed(2), ...advances };
}
