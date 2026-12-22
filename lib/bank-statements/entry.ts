/**
 * Asiento mensual de una cuenta bancaria o billetera (función pura).
 *
 *  Debe/Haber  Cuenta del banco o billetera por el NETO del mes (entradas − salidas)
 *  Contrapartidas agrupadas por (cuenta, ficha):
 *    · cobros: Haber Deudores por ventas / contrapartida de la ficha
 *    · pagos:  Debe Proveedores / contrapartida de la ficha, gastos, impuestos
 *    · transferencias propias: Fondos en tránsito entre cuentas propias
 *      (con las dos puntas cargadas, su saldo da cero)
 *    · pendientes de imputar: Partidas pendientes de imputación (decisión del
 *      estudio, 29/11/2026); el asiento se regenera al imputarlas.
 *  El Impuesto a los débitos y créditos se separa en computable y no
 *  computable según el porcentaje del perfil contable (idcbComputablePercent).
 *
 * Las líneas llevan el ID de la cuenta del plan: el servicio resuelve códigos
 * y roles antes de llamar.
 */
import type { Prisma } from "@prisma/client";
import { D, roundMoney, sum, ZERO } from "../decimal";
import { assertBalanced, lastDayOfMonth, type DraftEntry, type DraftLine } from "../accounting/journal";

export interface EntryMovement {
    amount: Prisma.Decimal;
    status: "PENDING" | "SUGGESTED" | "CONFIRMED";
    target: "COUNTERPARTY" | "ACCOUNT" | "OWN_TRANSFER" | null;
    /** ID de la cuenta del plan ya resuelta (contrapartida o cuenta elegida). */
    accountId: string | null;
    counterpartyId: string | null;
}

export interface EntryAccounts {
    /** Cuenta del plan del banco o billetera. */
    financialAccountId: string;
    transitAccountId: string;
    suspenseAccountId: string;
    idcbExpenseAccountId: string | null;
    idcbComputableAccountId: string | null;
}

export interface EntryInput {
    year: number;
    month: number;
    label: string;
    movements: readonly EntryMovement[];
    accounts: EntryAccounts;
    /** Porcentaje computable del Impuesto a los débitos y créditos (0 a 100). */
    idcbPercent: number;
    /** Nombre para el memo de cada grupo (cuenta o ficha). */
    describe: (accountId: string, counterpartyId: string | null) => string;
}

function lineFor(accountId: string, net: Prisma.Decimal, memo: string, counterpartyId: string | null): DraftLine | null {
    const a = roundMoney(net);
    if (a.isZero()) return null;
    // net > 0: el dinero ENTRÓ al banco → la contrapartida va al Haber.
    return a.isPositive()
        ? { accountId, debit: ZERO, credit: a, memo, counterpartyId }
        : { accountId, debit: a.abs(), credit: ZERO, memo, counterpartyId };
}

/** Arma el asiento del mes. Devuelve null si no hay movimientos con importe. */
export function buildStatementEntry(input: EntryInput): DraftEntry | null {
    const { accounts } = input;
    const groups = new Map<string, { accountId: string; counterpartyId: string | null; net: Prisma.Decimal; n: number }>();
    const add = (accountId: string, counterpartyId: string | null, amount: Prisma.Decimal) => {
        const key = `${accountId}|${counterpartyId ?? ""}`;
        const g = groups.get(key) ?? { accountId, counterpartyId, net: ZERO, n: 0 };
        g.net = g.net.plus(amount);
        g.n += 1;
        groups.set(key, g);
    };
    for (const m of input.movements) {
        if (m.amount.isZero()) continue;
        if (m.status === "PENDING" || !m.target) add(accounts.suspenseAccountId, null, m.amount);
        else if (m.target === "OWN_TRANSFER") add(accounts.transitAccountId, null, m.amount);
        else if (m.accountId) add(m.accountId, m.target === "COUNTERPARTY" ? m.counterpartyId : null, m.amount);
        else add(accounts.suspenseAccountId, null, m.amount);
    }
    if (groups.size === 0) return null;

    const net = sum([...groups.values()].map((g) => g.net));
    const p = `${String(input.month).padStart(2, "0")}/${input.year}`;
    const lines: DraftLine[] = [];
    const total = roundMoney(net);
    if (!total.isZero()) {
        lines.push(total.isPositive()
            ? { accountId: accounts.financialAccountId, debit: total, credit: ZERO, memo: `${input.label} · neto ${p}` }
            : { accountId: accounts.financialAccountId, debit: ZERO, credit: total.abs(), memo: `${input.label} · neto ${p}` });
    }

    const ordered = [...groups.values()].sort((a, b) => b.net.abs().comparedTo(a.net.abs()));
    for (const g of ordered) {
        const memo = `${input.describe(g.accountId, g.counterpartyId)} (${g.n} mov.)`;
        if (g.accountId === accounts.idcbExpenseAccountId && accounts.idcbComputableAccountId && input.idcbPercent > 0) {
            // Salidas por IDCB: parte computable (porcentaje del perfil) y no computable.
            const computable = roundMoney(g.net.times(input.idcbPercent).div(100));
            const l1 = lineFor(accounts.idcbComputableAccountId, computable, `Imp. débitos y créditos computable (${input.idcbPercent} %) (${g.n} mov.)`, null);
            const l2 = lineFor(g.accountId, g.net.minus(computable), `Imp. débitos y créditos no computable (${g.n} mov.)`, null);
            if (l1) lines.push(l1);
            if (l2) lines.push(l2);
            continue;
        }
        const l = lineFor(g.accountId, g.net, memo, g.counterpartyId);
        if (l) lines.push(l);
    }
    if (lines.length === 0) return null;

    const entry: DraftEntry = { kind: "BANK_STATEMENT", date: lastDayOfMonth(input.year, input.month), description: `${input.label} · movimientos de ${p}`, lines };
    assertBalanced(entry);
    return entry;
}

export const statementSourceKey = (financialAccountId: string, year: number, month: number) => `BANK:${financialAccountId}:${year}-${String(month).padStart(2, "0")}`;

/** Suma con signo, útil para conciliar (saldo del extracto contra saldo contable). */
export const netOf = (movs: readonly { amount: Prisma.Decimal }[]) => movs.reduce((s, m) => s.plus(m.amount), D(0));
