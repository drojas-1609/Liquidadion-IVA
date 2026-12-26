import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum } from "../decimal";
import type { EspGroup } from "../eecc/catalog";
import { isOwnerAccount, type InflationBooks, type OwnerMovement } from "./inflation-books";

type Db = Pick<Prisma.TransactionClient, "journalLine" | "journalEntry" | "bankMovement">;
interface Account { id: string; code: string; name: string; group: string | null | undefined }
const net = (l: { debit: Prisma.Decimal | null; credit: Prisma.Decimal | null }) => D(l.debit ?? 0).minus(l.credit ?? 0);
const day = (d: string) => new Date(`${d}T00:00:00Z`);

/** Saldos al cierre anterior y movimientos con el titular, del libro histórico, para el ajuste por inflación de una persona. */
export async function loadInflationBooks(db: Db, scope: { organizationId: string; clientId: string }, accounts: readonly Account[], year: number): Promise<InflationBooks> {
    const books = { ...scope, ledger: "HISTORIC" } satisfies Prisma.JournalEntryWhereInput, start = day(`${year}-01-01`), byId = new Map(accounts.map((a) => [a.id, a]));
    const isEquity = (a: Account) => !!a.group?.startsWith("EQ_"), owner = accounts.filter((a) => isEquity(a) || isOwnerAccount(a.name)).map((a) => a.id), result = accounts.filter((a) => a.group === "RESULT").map((a) => a.id);
    const [opening, rows] = await Promise.all([
        db.journalEntry.findFirst({ where: { ...books, kind: "OPENING", date: { lte: start } }, orderBy: { date: "desc" }, select: { id: true, date: true } }),
        db.journalLine.findMany({ where: { accountId: { in: owner }, entry: { ...books, kind: { notIn: ["OPENING", "AXI"] }, date: { gte: start, lte: day(`${year}-12-31`) } } }, select: { entryId: true, accountId: true, debit: true, credit: true, entry: { select: { date: true, description: true } } } }),
    ]);
    const entries = Map.groupBy(rows, (r) => r.entryId);
    // Un asiento entre resultados y patrimonio puede ser el cierre del ejercicio; contra la cuenta particular, no.
    const withResult = new Set((await db.journalLine.findMany({ where: { entryId: { in: [...entries.keys()] }, accountId: { in: result } }, select: { entryId: true }, distinct: ["entryId"] })).map((l) => l.entryId));
    const movements: OwnerMovement[] = [];
    for (const [entryId, lines] of entries) {
        const amount = sum(lines.map(net));
        if (amount.isZero()) continue;
        movements.push({ key: `M:${entryId}`, kind: amount.isPositive() ? "WITHDRAWAL" : "CONTRIBUTION", month: lines[0].entry.date.toISOString().slice(0, 7), amount: amount.abs().toFixed(2), note: lines[0].entry.description.slice(0, 300), review: withResult.has(entryId) && !lines.every((l) => isOwnerAccount(byId.get(l.accountId)!.name)) });
    }
    movements.sort((a, b) => a.month.localeCompare(b.month));
    if (!opening) return { closing: null, stockPending: false, pendingPrior: 0, movements };

    // Con apertura al 1/1 alcanzan sus saldos; si es anterior, se suman los movimientos hasta el cierre.
    const own = opening.date.getTime() === start.getTime(), since = { gte: opening.date, lt: start };
    const later = { ...books, kind: { not: "OPENING" }, date: since } satisfies Prisma.JournalEntryWhereInput;
    const [totals, stockMoves, stockEntries, pendingPrior] = await Promise.all([
        db.journalLine.groupBy({ by: ["accountId"], where: own ? { entryId: opening.id } : { OR: [{ entryId: opening.id }, { entry: later }] }, _sum: { debit: true, credit: true } }),
        own ? 0 : db.journalLine.count({ where: { accountId: { in: accounts.filter((a) => a.group === "INVENTORIES").map((a) => a.id) }, entry: { ...later, kind: { notIn: ["OPENING", "INVENTORY"] } } } }),
        own ? 0 : db.journalEntry.count({ where: { ...later, kind: "INVENTORY", date: { gte: day(`${year - 1}-12-01`), lt: start } } }),
        own ? 0 : db.bankMovement.count({ where: { ...scope, date: since, status: { not: "CONFIRMED" } } }),
    ]);
    return {
        closing: totals.map((t) => { const a = byId.get(t.accountId)!; return { code: a.code, name: a.name, group: (a.group ?? null) as EspGroup | null, amount: net(t._sum) }; }).sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true })),
        stockPending: stockMoves > 0 && stockEntries === 0, pendingPrior, movements,
    };
}
