import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { roundMoney, ZERO } from "../decimal";
import { ValidationError } from "../auth/errors";

type Dec = Prisma.Decimal;
type Db = Prisma.TransactionClient | PrismaClient;

/**
 * Reporte de conciliación (etapa 4): por cada cuenta del plan que corresponde
 * a bancos, billeteras o tarjetas, al último día del mes:
 *  · saldo según los extractos (último saldo de cada cuenta financiera) o los
 *    resúmenes (total a pagar en pesos + dólares al tipo de cambio cargado);
 *  · saldo contable (libro diario, libro histórico) de la cuenta del plan;
 *  · diferencia y sus causas probables (movimientos sin confirmar, asiento del
 *    mes sin generar, sin apertura del ejercicio).
 */
export interface ReconRow {
    chartAccountCode: string;
    chartAccountName: string;
    kind: "BANK" | "WALLET" | "CARD";
    accounts: { id: string; label: string; entryNumber: number | null; hasData: boolean }[];
    statementBalance: Dec | null;
    ledgerBalance: Dec;
    difference: Dec | null;
    pending: number;
    suggested: number;
    hints: string[];
}

export function monthEnd(ym: string): Date {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ValidationError("mes inválido", "mes");
    const [y, m] = ym.split("-").map(Number);
    return new Date(Date.UTC(y, m, 0));
}

export async function reconciliationReport(db: Db, scope: { organizationId: string; clientId: string }, ym: string): Promise<ReconRow[]> {
    const end = monthEnd(ym);
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    const fas = await db.financialAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, label: true, kind: true, currency:true, chartAccountCode: true }, orderBy: { label: "asc" } });
    if (fas.length === 0) return [];
    const codes = [...new Set(fas.map((f) => f.chartAccountCode))];
    const [plan, opening, entries, statusCounts] = await Promise.all([
        db.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, code: { in: codes } }, select: { id: true, code: true, name: true } }),
        db.journalEntry.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, kind: "OPENING", ledger: "HISTORIC", date: { lte: end } }, select: { lines: { select: { accountId: true } } } }),
        db.journalEntry.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sourceKey: { in: fas.map((f) => `${f.kind === "CARD" ? "CARD" : "BANK"}:${f.id}:${ym}`) } }, select: { sourceKey: true, number: true } }),
        db.bankMovement.groupBy({ by: ["financialAccountId", "status"], where: { organizationId: scope.organizationId, clientId: scope.clientId, date: { gte: start, lte: end }, status: { not: "CONFIRMED" } }, _count: { _all: true } }),
    ]);
    const entryBy = new Map(entries.map((e) => [e.sourceKey as string, e.number]));
    const rows: ReconRow[] = [];
    for (const code of codes.sort()) {
        const group = fas.filter((f) => f.chartAccountCode === code);
        const kind = (group.some((f) => f.kind === "CARD") ? "CARD" : group.some((f) => f.kind === "BANK") ? "BANK" : "WALLET") as ReconRow["kind"];
        const acc = plan.find((a) => a.code === code);
        let statement: Dec | null = null;
        const accounts: ReconRow["accounts"] = [];
        for (const f of group) {
            let bal: Dec | null = null;
            if(f.currency==="USD"){
                const st=await db.bankStatement.findFirst({where:{financialAccountId:f.id,format:"USD_MONTH",dateTo:end},select:{closing:true}});
                if(st)bal=st.closing;
            }else if (f.kind === "CARD") {
                const st = await db.bankStatement.findFirst({ where: { financialAccountId: f.id, dateTo: { lte: end } }, orderBy: { dateTo: "desc" }, select: { closing: true, usdClosing: true, exchangeRate: true } });
                if (st) bal = roundMoney(st.closing.plus((st.usdClosing ?? ZERO).times(st.exchangeRate ?? 0)));
            } else {
                const mv = await db.bankMovement.findFirst({ where: { financialAccountId: f.id, date: { lte: end } }, orderBy: [{ date: "desc" }, { seq: "desc" }], select: { balance: true } });
                if (mv) bal = mv.balance;
            }
            if (bal !== null) statement = (statement ?? ZERO).plus(bal);
            accounts.push({ id: f.id, label: f.label, entryNumber: entryBy.get(`${f.kind === "CARD" ? "CARD" : "BANK"}:${f.id}:${ym}`) ?? null, hasData: bal !== null });
        }
        let ledger = ZERO;
        if (acc) {
            const s = await db.journalLine.aggregate({ where: { organizationId: scope.organizationId, accountId: acc.id, entry: { clientId: scope.clientId, ledger: "HISTORIC", date: { lte: end } } }, _sum: { debit: true, credit: true } });
            const debit = s._sum.debit ?? ZERO, credit = s._sum.credit ?? ZERO;
            ledger = kind === "CARD" ? credit.minus(debit) : debit.minus(credit);
        }
        const pending = statusCounts.filter((c) => group.some((f) => f.id === c.financialAccountId) && c.status === "PENDING").reduce((n, c) => n + c._count._all, 0);
        const suggested = statusCounts.filter((c) => group.some((f) => f.id === c.financialAccountId) && c.status === "SUGGESTED").reduce((n, c) => n + c._count._all, 0);
        const difference = statement === null ? null : roundMoney(statement.minus(ledger));
        const hints: string[] = [];
        if (difference && !difference.isZero()) {
            if (accounts.some((a) => a.hasData && a.entryNumber === null)) hints.push("falta generar (o regenerar) el asiento del mes de alguna cuenta");
            if (opening.length === 0) hints.push("no hay asiento de apertura: el saldo contable no incluye el saldo inicial");
            else if (acc && !opening.some((o) => o.lines.some((l) => l.accountId === acc.id))) hints.push("la apertura del ejercicio no tiene saldo inicial para esta cuenta");
            if (kind === "CARD") hints.push("los pagos del mes en el banco cancelan resúmenes anteriores; revisá el control de pagos");
        }
        if (pending + suggested > 0) hints.push(`${pending + suggested} movimientos sin confirmar (el asiento los toma como están)`);
        if (!acc) hints.push(`la cuenta ${code} no existe en el plan`);
        rows.push({ chartAccountCode: code, chartAccountName: acc?.name ?? "(no está en el plan)", kind, accounts, statementBalance: statement, ledgerBalance: roundMoney(ledger), difference, pending, suggested, hints });
    }
    return rows;
}
