import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { roundMoney, ZERO } from "../decimal";
import { NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { resolveCandidate } from "../account-rules-defaults";
import { saveJournalEntry, JournalAccountError } from "../accounting/journal-service";
import type { DraftEntry } from "../accounting/journal";

type Dec = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Control del pago de cada resumen de tarjeta (etapa 4): busca en los
 * extractos bancarios los pagos CONFIRMADOS imputados a la cuenta de la tarjeta entre el
 * cierre y 10 días después del vencimiento y los compara con el total a pagar.
 * Si el resumen tenía dólares y se pagaron en pesos, calcula la diferencia de
 * cambio contra el tipo de cambio cargado al confirmar el resumen.
 */
export interface PaymentCandidate { id: string; date: string; amount: Dec; label: string }
export interface StatementForPayment { id: string; closeDate: string; dueDate: string | null; totalArs: Dec; totalUsd: Dec; rate: Dec | null }
export type PaymentStatus =
    | { kind: "NOTHING_DUE" }
    | { kind: "NONE"; expected: Dec }
    | { kind: "PAID"; payments: PaymentCandidate[]; paid: Dec; expected: Dec; fxDiff: Dec; impliedRate: Dec | null }
    | { kind: "DIFFERENT"; payments: PaymentCandidate[]; paid: Dec; expected: Dec };

const window = (s: StatementForPayment) => {
    const from = Date.parse(s.closeDate);
    const due = s.dueDate ? Date.parse(s.dueDate) : from + 20 * DAY;
    return { from, to: due + 10 * DAY };
};

/** Pago de un resumen entre los candidatos libres (los ya usados por otro resumen no cuentan). */
export function matchPayment(s: StatementForPayment, candidates: readonly PaymentCandidate[]): PaymentStatus {
    const usd = s.totalUsd.isPositive() ? s.totalUsd : ZERO;
    const ars = s.totalArs.isPositive() ? s.totalArs : ZERO;
    if (ars.isZero() && usd.isZero()) return { kind: "NOTHING_DUE" };
    const booked = roundMoney(ars.plus(usd.times(s.rate ?? 0)));
    const { from, to } = window(s);
    const inWindow = candidates.filter((c) => { const t = Date.parse(c.date); return t >= from && t <= to; });
    const paid = (ps: PaymentCandidate[], expected = booked): PaymentStatus => {
        const total = ps.reduce((x, p) => x.plus(p.amount), ZERO);
        if (usd.isZero()) return total.equals(ars) ? { kind: "PAID", payments: ps, paid: total, expected: ars, fxDiff: ZERO, impliedRate: null } : { kind: "DIFFERENT", payments: ps, paid: total, expected: ars };
        const implied = total.minus(ars).div(usd);
        return { kind: "PAID", payments: ps, paid: total, expected, fxDiff: roundMoney(total.minus(booked)), impliedRate: implied.toDecimalPlaces(4) };
    };
    // 1. Un pago exacto (pesos; o pesos + dólares al TC del resumen).
    const exact = inWindow.find((c) => c.amount.equals(usd.isZero() ? ars : booked));
    if (exact) return paid([exact]);
    if (!usd.isZero()) {
        const plausible = (amount: Dec) => {
            if (amount.lte(ars)) return false;
            const r = amount.minus(ars).div(usd);
            return s.rate ? r.gte(s.rate.times("0.7")) && r.lte(s.rate.times("1.5")) : r.gte(100) && r.lte(100_000);
        };
        // 2. Dos pagos: los pesos exactos y los dólares pasados a pesos.
        const arsPay = inWindow.find((c) => c.amount.equals(ars));
        if (arsPay) {
            const usdPay = inWindow.filter((c) => c.id !== arsPay.id && plausible(c.amount.plus(ars)));
            if (usdPay.length === 1) return paid([arsPay, usdPay[0]]);
        }
        // 3. Un pago por pesos + dólares a otro tipo de cambio.
        const single = inWindow.filter((c) => plausible(c.amount));
        if (single.length === 1) return paid(single);
    }
    if (inWindow.length === 0) return { kind: "NONE", expected: usd.isZero() ? ars : booked };
    return { kind: "DIFFERENT", payments: inWindow, paid: inWindow.reduce((x, p) => x.plus(p.amount), ZERO), expected: usd.isZero() ? ars : booked };
}

/** Estado de pago de los resúmenes de tarjeta del cliente (los últimos 12 meses), por tarjeta. */
export async function cardPaymentControl(db: Db, scope: { organizationId: string; clientId: string }) {
    const since = new Date(Date.now() - 400 * DAY);
    const cards = await db.financialAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, kind: "CARD" }, select: { id: true, chartAccountCode: true } });
    if (cards.length === 0) return new Map<string, { statement: StatementForPayment; status: PaymentStatus; fxEntry: number | null; shared: boolean }[]>();
    const statements = await db.bankStatement.findMany({
        where: { financialAccountId: { in: cards.map((c) => c.id) }, dateTo: { gte: since } },
        select: { id: true, financialAccountId: true, dateTo: true, dueDate: true, closing: true, usdClosing: true, exchangeRate: true },
        orderBy: { dateTo: "asc" },
    });
    const codes = [...new Set(cards.map((c) => c.chartAccountCode))];
    const pays = await db.bankMovement.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, financialAccount: { kind: { in: ["BANK", "WALLET"] } }, accountCode: { in: codes }, status: "CONFIRMED", amount: { lt: 0 }, date: { gte: since } },
        select: { id: true, date: true, amount: true, accountCode: true, financialAccount: { select: { label: true } } },
        orderBy: { date: "asc" },
    });
    const fx = await db.journalEntry.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sourceKey: { in: statements.map((s) => `CARDFX:${s.id}`) } }, select: { sourceKey: true, number: true } });
    const fxBy = new Map(fx.map((e) => [e.sourceKey as string, e.number]));
    const used = new Set<string>();
    const out = new Map<string, { statement: StatementForPayment; status: PaymentStatus; fxEntry: number | null; shared: boolean }[]>();
    // Varias tarjetas con la misma cuenta del plan: el movimiento del banco no dice de qué tarjeta es el pago.
    const sharedCode = (code: string) => cards.filter((c) => c.chartAccountCode === code).length > 1;
    for (const st of statements) {
        const card = cards.find((c) => c.id === st.financialAccountId)!;
        const s: StatementForPayment = { id: st.id, closeDate: iso(st.dateTo), dueDate: st.dueDate ? iso(st.dueDate) : null, totalArs: st.closing, totalUsd: st.usdClosing ?? ZERO, rate: st.exchangeRate };
        const free = pays.filter((p) => !used.has(p.id) && p.accountCode === card.chartAccountCode).map((p) => ({ id: p.id, date: iso(p.date), amount: p.amount.abs(), label: p.financialAccount.label }));
        const status = matchPayment(s, free);
        if (status.kind === "PAID") status.payments.forEach((p) => used.add(p.id));
        out.set(card.id, [...(out.get(card.id) ?? []), { statement: s, status, fxEntry: fxBy.get(`CARDFX:${st.id}`) ?? null, shared: sharedCode(card.chartAccountCode) }]);
    }
    return out;
}

/** Registra (o regenera) la diferencia de cambio del pago de un resumen con dólares. */
export async function recordCardFx(tx: Tx, scope: { organizationId: string; clientId: string; profileId: string }, statementId: string) {
    const st = await tx.bankStatement.findFirst({ where: { id: statementId, organizationId: scope.organizationId, clientId: scope.clientId, financialAccount: { kind: "CARD" } }, select: { id: true, financialAccountId: true, financialAccount: { select: { label: true, chartAccountCode: true } } } });
    if (!st) throw new NotFoundError();
    const control = (await cardPaymentControl(tx, scope)).get(st.financialAccountId) ?? [];
    const row = control.find((r) => r.statement.id === statementId);
    if (!row || row.status.kind !== "PAID" || row.status.fxDiff.isZero() || row.statement.totalUsd.lte(0)) throw new ValidationError("Ese resumen no tiene un pago en pesos de sus dólares con diferencia de cambio.", "statementId");
    const plan = await tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, imputable: true, active: true }, select: { id: true, code: true, name: true } });
    const card = plan.find((a) => a.code === st.financialAccount.chartAccountCode);
    const loss = resolveCandidate(["Diferencias de cambio negativas", "Diferencias de cambio"], plan);
    const gain = resolveCandidate(["Diferencias de cambio positivas", "Diferencias de cambio"], plan);
    if (!card || !loss || !gain) throw new ValidationError("El plan de cuentas no tiene la cuenta de la tarjeta o las de diferencias de cambio.", "statementId");
    const diff = row.status.fxDiff;
    const date = row.status.payments.map((p) => p.date).sort().at(-1)!;
    const lines = diff.isPositive()
        ? [{ accountId: loss.id, debit: diff, credit: ZERO, memo: "Diferencia de cambio del pago de la tarjeta" }, { accountId: card.id, debit: ZERO, credit: diff, memo: st.financialAccount.label }]
        : [{ accountId: card.id, debit: diff.abs(), credit: ZERO, memo: st.financialAccount.label }, { accountId: gain.id, debit: ZERO, credit: diff.abs(), memo: "Diferencia de cambio del pago de la tarjeta" }];
    const draft: DraftEntry = { kind: "CARD_STATEMENT", date, description: `Diferencia de cambio · ${st.financialAccount.label} · resumen ${row.statement.closeDate.split("-").reverse().join("/")} (TC pago ${row.status.impliedRate?.toFixed(2) ?? "—"})`.slice(0, 200), lines };
    let saved;
    try {
        saved = await saveJournalEntry(tx, scope, draft, { periodId: null, sourceKey: `CARDFX:${statementId}` });
    } catch (e) {
        if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
        throw e;
    }
    const [y, m] = date.split("-").map(Number);
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.entry_generate", targetType: "Client", targetId: scope.clientId, metadata: { year: y, month: m, number: saved.number, replaced: saved.replaced, movements: row.status.payments.length, pending: 0, idcbPercent: 0 } });
    return { ...saved, diff: diff.toFixed(2) };
}

