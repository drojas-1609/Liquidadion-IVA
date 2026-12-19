/**
 * Anexo V — Partes relacionadas (etapa EECC E4c). Lógica pura, sin base de datos.
 *
 * Fuente (especificación v1.2 del estudio, 8.6 y control X11):
 *  · Por persona (nombre y apellido, CUIT): saldos al cierre (créditos y deudas)
 *    actual y anterior, y transacciones del ejercicio (préstamos otorgados y
 *    recibidos, cobros, pagos, aportes).
 *  · Entran las cuentas marcadas como parte relacionada en créditos, deudas y
 *    préstamos. Cada una tiene que estar vinculada a la ficha de un socio: sin
 *    vínculo no se puede saber a quién corresponde y bloquea (no inventar).
 *  · Transacciones en moneda de cierre: cada movimiento por el índice FACPCE de su
 *    mes. El saldo anterior es la apertura ajustada reexpresada al cierre.
 *  · X11: saldos del anexo = saldos de las cuentas con parte relacionada;
 *    transacciones del anexo = movimientos del ejercicio de esas cuentas.
 *  · Los préstamos cargados en la ficha del socio se cruzan con el libro: un
 *    préstamo del ejercicio sin un movimiento del mismo día e importe en una
 *    cuenta del socio se avisa.
 */
import type { Prisma } from "@prisma/client";
import { roundMoney, sum, ZERO } from "../decimal";
import { ANNEX_V_GROUPS, ESP_GROUP_LABEL, type EspGroup } from "./catalog";

type Dec = Prisma.Decimal;

const RECEIVABLE_GROUPS: readonly EspGroup[] = ["TRADE_RECEIVABLES", "OTHER_RECEIVABLES"];

export const RP_TX_KINDS = ["GRANTED", "COLLECTED", "RECEIVED", "REPAID", "CONTRIBUTION"] as const;
export type RpTxKind = (typeof RP_TX_KINDS)[number];
export const RP_TX_LABEL: Record<RpTxKind, string> = {
    GRANTED: "Préstamos otorgados y otros créditos",
    COLLECTED: "Cobros",
    RECEIVED: "Préstamos recibidos y otras deudas",
    REPAID: "Pagos y devoluciones",
    CONTRIBUTION: "Aportes irrevocables integrados",
};

export interface RpAccount { id: string; code: string; name: string; espGroup: EspGroup | null; relatedParty: boolean; partnerId: string | null }
export interface RpPartner { id: string; fullName: string; cuit: string; relatedParty: boolean }
export interface RpEntry { id: string; number: number; date: string; description: string; lines: { accountId: string; amount: Dec }[] }
export interface RpLoan { partnerId: string; date: string; amount: Dec; direction: "RECEIVED" | "GRANTED" }
export interface RpContribution { partnerId: string; date: string; amount: Dec }

export interface RpInput {
    fiscalYear: { startDate: string; endDate: string };
    accounts: RpAccount[];
    partners: RpPartner[];
    /** Saldos al cierre del libro ajustado (deudor positivo). */
    closing: ReadonlyMap<string, Dec>;
    /** Apertura ajustada (deudor positivo), en moneda del cierre anterior. */
    opening: ReadonlyMap<string, Dec>;
    /** Índice del cierre actual ÷ índice del cierre anterior; null en el primer ejercicio o sin índices. */
    priorCoefficient: Dec | null;
    /** true si el ejercicio tiene comparativo (no es el primero). */
    hasPrior: boolean;
    indices: ReadonlyMap<string, Dec>;
    entries: RpEntry[];
    loans: RpLoan[];
    contributions: RpContribution[];
}

export type RpSide = "RECEIVABLE" | "PAYABLE";
export interface RpAccountRow { accountId: string; code: string; name: string; groupLabel: string; side: RpSide; current: Dec; prior: Dec | null }
export interface RpPerson {
    partnerId: string; fullName: string; cuit: string;
    accounts: RpAccountRow[];
    transactions: { kind: RpTxKind; label: string; amount: Dec }[];
    receivables: Dec; payables: Dec; priorReceivables: Dec | null; priorPayables: Dec | null;
}
export interface RpIssue { level: "BLOCK" | "WARN"; code: string; message: string; accountId?: string }
export interface RpControl { code: string; label: string; ok: boolean; difference: Dec; detail: string }
export interface RpResult {
    persons: RpPerson[];
    totals: { receivables: Dec; payables: Dec; priorReceivables: Dec | null; priorPayables: Dec | null };
    controls: RpControl[];
    issues: RpIssue[];
    blocked: boolean;
}

const monthOf = (isoDate: string) => isoDate.slice(0, 7);
const fmtDate = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const sideOf = (g: EspGroup): RpSide => (RECEIVABLE_GROUPS.includes(g) ? "RECEIVABLE" : "PAYABLE");
/** Importe expuesto: créditos con saldo deudor positivo, deudas con saldo acreedor positivo. */
const shown = (side: RpSide, balance: Dec) => (side === "RECEIVABLE" ? balance : balance.neg());

export function computeRelatedParties(input: RpInput): RpResult {
    const issues: RpIssue[] = [];
    const partners = new Map(input.partners.map((p) => [p.id, p]));
    const inAnnex = input.accounts.filter((a) => a.relatedParty && a.espGroup && ANNEX_V_GROUPS.includes(a.espGroup));
    const ids = new Set(inAnnex.map((a) => a.id));
    const closeIndex = input.indices.get(monthOf(input.fiscalYear.endDate)) ?? null;
    const coef = (m: string): Dec | null => {
        const i = input.indices.get(m);
        return closeIndex && closeIndex.isPositive() && i && i.isPositive() ? closeIndex.div(i) : null;
    };
    const missingIndex = new Set<string>();
    const withPrior = input.hasPrior && input.priorCoefficient !== null;

    // Movimientos del ejercicio por cuenta (nominal y reexpresado).
    const moves = new Map<string, { date: string; amount: Dec; restated: Dec }[]>();
    for (const e of input.entries) {
        if (e.date < input.fiscalYear.startDate || e.date > input.fiscalYear.endDate) continue;
        for (const l of e.lines) {
            if (!ids.has(l.accountId) || l.amount.isZero()) continue;
            const c = coef(monthOf(e.date));
            if (!c) missingIndex.add(monthOf(e.date));
            const list = moves.get(l.accountId) ?? [];
            list.push({ date: e.date, amount: l.amount, restated: c ? l.amount.mul(c) : l.amount });
            moves.set(l.accountId, list);
        }
    }

    const persons = new Map<string, RpPerson>();
    const personOf = (p: RpPartner) => {
        let r = persons.get(p.id);
        if (!r) {
            r = { partnerId: p.id, fullName: p.fullName, cuit: p.cuit, accounts: [], transactions: [], receivables: ZERO, payables: ZERO, priorReceivables: withPrior ? ZERO : null, priorPayables: withPrior ? ZERO : null };
            persons.set(p.id, r);
        }
        return r;
    };
    const tx = new Map<string, Map<RpTxKind, Dec>>();
    const addTx = (partnerId: string, kind: RpTxKind, v: Dec) => {
        const m = tx.get(partnerId) ?? new Map<RpTxKind, Dec>();
        m.set(kind, (m.get(kind) ?? ZERO).add(v));
        tx.set(partnerId, m);
    };

    let annexNet = ZERO;
    let annexMoves = ZERO;
    for (const a of inAnnex) {
        const balance = roundMoney(input.closing.get(a.id) ?? ZERO);
        const openingNominal = input.opening.get(a.id) ?? ZERO;
        const accountMoves = moves.get(a.id) ?? [];
        if (balance.isZero() && openingNominal.isZero() && !accountMoves.length) continue;
        const partner = a.partnerId ? partners.get(a.partnerId) : undefined;
        if (!partner) {
            issues.push({ level: "BLOCK", code: "RP_UNLINKED", accountId: a.id, message: `INFORMACIÓN FALTANTE: la cuenta ${a.code} ${a.name} es de parte relacionada pero no está vinculada a un socio. Vinculala en el plan de cuentas.` });
            continue;
        }
        if (!partner.relatedParty) issues.push({ level: "WARN", code: "RP_PARTNER_NOT_RELATED", accountId: a.id, message: `La cuenta ${a.code} ${a.name} está vinculada a ${partner.fullName}, que en su ficha no figura como parte relacionada.` });
        const side = sideOf(a.espGroup!);
        const prior = withPrior ? roundMoney(openingNominal.mul(input.priorCoefficient!)) : null;
        const p = personOf(partner);
        p.accounts.push({ accountId: a.id, code: a.code, name: a.name, groupLabel: ESP_GROUP_LABEL[a.espGroup!], side, current: shown(side, balance), prior: prior === null ? null : shown(side, prior) });
        if (side === "RECEIVABLE") {
            p.receivables = p.receivables.add(balance);
            if (prior !== null) p.priorReceivables = p.priorReceivables!.add(prior);
        } else {
            p.payables = p.payables.add(balance.neg());
            if (prior !== null) p.priorPayables = p.priorPayables!.add(prior.neg());
        }
        annexNet = annexNet.add(balance);
        for (const m of accountMoves) {
            annexMoves = annexMoves.add(m.restated);
            if (side === "RECEIVABLE") addTx(partner.id, m.amount.isPositive() ? "GRANTED" : "COLLECTED", m.restated.abs());
            else addTx(partner.id, m.amount.isNegative() ? "RECEIVED" : "REPAID", m.restated.abs());
        }
    }

    // Aportes irrevocables del ejercicio (de la ficha del socio).
    for (const c of input.contributions) {
        if (c.date < input.fiscalYear.startDate || c.date > input.fiscalYear.endDate) continue;
        const partner = partners.get(c.partnerId);
        if (!partner) continue;
        const k = coef(monthOf(c.date));
        if (!k) missingIndex.add(monthOf(c.date));
        personOf(partner);
        addTx(partner.id, "CONTRIBUTION", k ? c.amount.mul(k) : c.amount);
    }

    // Cruce con los préstamos cargados en la ficha del socio.
    for (const loan of input.loans) {
        if (loan.date < input.fiscalYear.startDate || loan.date > input.fiscalYear.endDate) continue;
        const partner = partners.get(loan.partnerId);
        const accounts = inAnnex.filter((a) => a.partnerId === loan.partnerId).map((a) => a.id);
        const expected = loan.direction === "RECEIVED" ? loan.amount.neg() : loan.amount;
        const booked = accounts.some((id) => (moves.get(id) ?? []).some((m) => m.date === loan.date && m.amount.eq(expected)));
        if (!booked) {
            issues.push({ level: "WARN", code: "RP_LOAN_NOT_BOOKED", message: `El préstamo ${loan.direction === "RECEIVED" ? "recibido de" : "otorgado a"} ${partner?.fullName ?? "un socio"} del ${fmtDate(loan.date)} por $ ${loan.amount.toFixed(2)} no tiene un movimiento del mismo día e importe en una cuenta vinculada a ese socio.` });
        }
    }

    if (missingIndex.size) issues.push({ level: "BLOCK", code: "INDEX_MISSING", message: `INFORMACIÓN FALTANTE: índices FACPCE de ${[...missingIndex].sort().join(", ")} para reexpresar las transacciones con partes relacionadas.` });
    if (input.hasPrior && input.priorCoefficient === null && inAnnex.some((a) => !(input.opening.get(a.id) ?? ZERO).isZero())) {
        issues.push({ level: "BLOCK", code: "RP_NO_PRIOR_COEF", message: "INFORMACIÓN FALTANTE: índices FACPCE para reexpresar los saldos anteriores del Anexo V." });
    }

    // Transacciones redondeadas, en el orden del catálogo.
    for (const [partnerId, m] of tx) {
        const p = persons.get(partnerId)!;
        p.transactions = RP_TX_KINDS.filter((k) => m.has(k)).map((k) => ({ kind: k, label: RP_TX_LABEL[k], amount: roundMoney(m.get(k)!) }));
    }
    const list = [...persons.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, "es"));

    // X11: el anexo cubre todos los saldos y movimientos de las cuentas con parte relacionada.
    const ledgerNet = sum(inAnnex.map((a) => roundMoney(input.closing.get(a.id) ?? ZERO)));
    const ledgerMoves = sum(inAnnex.flatMap((a) => (moves.get(a.id) ?? []).map((m) => m.restated)));
    const ctl = (label: string, a: Dec, b: Dec): RpControl => {
        const difference = roundMoney(a.sub(b));
        return { code: "X11", label, ok: difference.isZero(), difference, detail: `${roundMoney(a).toFixed(2)} vs ${roundMoney(b).toFixed(2)}` };
    };
    const controls: RpControl[] = [
        ctl("Anexo V: saldos al cierre = saldos de las cuentas con parte relacionada", annexNet, ledgerNet),
        ctl("Anexo V: transacciones = movimientos del ejercicio de esas cuentas", annexMoves, ledgerMoves),
    ];

    const tot = (f: (p: RpPerson) => Dec | null) => (withPrior ? sum(list.map((p) => f(p) ?? ZERO)) : null);
    return {
        persons: list,
        totals: {
            receivables: sum(list.map((p) => p.receivables)), payables: sum(list.map((p) => p.payables)),
            priorReceivables: tot((p) => p.priorReceivables), priorPayables: tot((p) => p.priorPayables),
        },
        controls,
        issues,
        blocked: issues.some((i) => i.level === "BLOCK") || controls.some((c) => !c.ok),
    };
}

const s2 = (d: Dec | null) => (d === null ? null : d.toFixed(2));
export function serializeRelatedParties(r: RpResult) {
    return {
        persons: r.persons.map((p) => ({
            ...p,
            accounts: p.accounts.map((a) => ({ ...a, current: a.current.toFixed(2), prior: s2(a.prior) })),
            transactions: p.transactions.map((t) => ({ ...t, amount: t.amount.toFixed(2) })),
            receivables: p.receivables.toFixed(2), payables: p.payables.toFixed(2), priorReceivables: s2(p.priorReceivables), priorPayables: s2(p.priorPayables),
        })),
        totals: { receivables: r.totals.receivables.toFixed(2), payables: r.totals.payables.toFixed(2), priorReceivables: s2(r.totals.priorReceivables), priorPayables: s2(r.totals.priorPayables) },
        controls: r.controls.map((c) => ({ ...c, difference: c.difference.toFixed(2) })),
        issues: r.issues,
        blocked: r.blocked,
    };
}
export type RelatedPartiesPaper = ReturnType<typeof serializeRelatedParties>;
