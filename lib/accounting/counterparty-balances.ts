import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ZERO } from "../decimal";

/**
 * Saldo por ficha (mayor auxiliar) de las cuentas contrapartida: Σ(Debe − Haber)
 * de las líneas del libro diario con ficha — libros de compras y ventas por
 * ficha (fase 2), pagos y cobros conciliados (fase 1) y la apertura del ejercicio (sólo el libro
 * histórico: el ajustado por inflación va aparte). Proveedores queda con
 * saldo acreedor (negativo) mientras se adeuda; Deudores, deudor (positivo).
 */
export interface CounterpartyBalance {
    counterpartyId: string;
    name: string;
    docNumber: string;
    accountCode: string;
    accountName: string;
    debit: Prisma.Decimal;
    credit: Prisma.Decimal;
    balance: Prisma.Decimal;
}

type Db = Pick<PrismaClient, "journalLine" | "clientCounterparty" | "chartAccount">;

export async function counterpartyBalances(db: Db, scope: { organizationId: string; clientId: string }, opts: { until?: Date } = {}): Promise<CounterpartyBalance[]> {
    const groups = await db.journalLine.groupBy({
        by: ["counterpartyId", "accountId"],
        where: { organizationId: scope.organizationId, counterpartyId: { not: null }, entry: { clientId: scope.clientId, organizationId: scope.organizationId, ledger: "HISTORIC", ...(opts.until ? { date: { lte: opts.until } } : {}) } },
        _sum: { debit: true, credit: true },
    });
    const cpIds = [...new Set(groups.map((g) => g.counterpartyId as string))];
    const accIds = [...new Set(groups.map((g) => g.accountId))];
    const [cps, accs] = await Promise.all([
        db.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, id: { in: cpIds } }, select: { id: true, name: true, docNumber: true } }),
        db.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, id: { in: accIds } }, select: { id: true, code: true, name: true } }),
    ]);
    const cpBy = new Map(cps.map((c) => [c.id, c]));
    const accBy = new Map(accs.map((a) => [a.id, a]));
    return groups
        .filter((g) => cpBy.has(g.counterpartyId as string) && accBy.has(g.accountId))
        .map((g) => {
            const cp = cpBy.get(g.counterpartyId as string)!;
            const acc = accBy.get(g.accountId)!;
            const debit = g._sum.debit ?? ZERO;
            const credit = g._sum.credit ?? ZERO;
            return { counterpartyId: cp.id, name: cp.name, docNumber: cp.docNumber, accountCode: acc.code, accountName: acc.name, debit, credit, balance: debit.minus(credit) };
        })
        .sort((a, b) => a.accountCode.localeCompare(b.accountCode) || b.balance.abs().comparedTo(a.balance.abs()));
}
