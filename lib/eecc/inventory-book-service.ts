import "server-only";
import type { Prisma } from "@prisma/client";
import { D, ZERO } from "../decimal";
import { openingSourceKey } from "../accounting/opening";
import { itemValue } from "./inventory";
import { INVESTMENT_KIND_LABEL, investmentValue, type InvestmentKind } from "./investments";
import { closingBalances, loadPdfMeta, loadStatements } from "./statements-service";
import { buildStatementsSheets, renderStatementsPdf, fmtDate } from "./statements-pdf";
import { inventoryBookSheets, type InventoryBookInput } from "./inventory-book";

/**
 * EECC E7b: datos y PDF del libro Inventarios y Balances. Sólo lee. Con los estados
 * emitidos el libro sale sin marca de agua (los asientos del ejercicio ya están
 * bloqueados, así que las cifras son las emitidas); si no, sale como BORRADOR.
 */

type Tx = Prisma.TransactionClient;
interface Read { organizationId: string; clientId: string }

/** Rubros de créditos y deudas que se abren por contraparte. */
const BY_COUNTERPARTY = new Set(["TRADE_RECEIVABLES", "OTHER_RECEIVABLES", "ASSOC_RECEIVABLES", "TRADE_PAYABLES", "OTHER_PAYABLES", "LOANS"]);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const qty = (d: Prisma.Decimal) => d.toFixed(d.decimalPlaces() > 0 ? Math.min(d.decimalPlaces(), 4) : 0);

export async function loadInventoryBook(tx: Tx, s: Read, fiscalYearId: string): Promise<InventoryBookInput & { issued: boolean }> {
    const { fy, accounts, balances } = await closingBalances(tx, s, fiscalYearId);
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const label = (id: string) => { const a = byId.get(id); return a ? `${a.code} ${a.name}` : "cuenta borrada"; };
    const amount = new Map(balances.map((b) => [b.accountId, D(b.amount)]));
    const cpAccounts = accounts.filter((a) => a.espGroup && BY_COUNTERPARTY.has(a.espGroup) && !D(amount.get(a.id) ?? 0).isZero()).map((a) => a.id);

    const [cpLines, assets, invItems, invtItems] = await Promise.all([
        cpAccounts.length ? tx.journalLine.findMany({
            where: {
                organizationId: s.organizationId, accountId: { in: cpAccounts },
                entry: { clientId: s.clientId, OR: [
                    { sourceKey: openingSourceKey(fy.id, "HISTORIC") },
                    { ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: fy.startDate, lte: fy.endDate } },
                ] },
            },
            select: { accountId: true, debit: true, credit: true, counterparty: { select: { id: true, name: true, docNumber: true } } },
        }) : Promise.resolve([]),
        tx.fixedAsset.findMany({
            where: { organizationId: s.organizationId, clientId: s.clientId, acquisitionDate: { lte: fy.endDate }, OR: [{ disposalDate: null }, { disposalDate: { gte: fy.startDate } }] },
            select: { category: true, description: true, acquisitionDate: true, cost: true, usefulLifeYears: true, disposalDate: true },
            orderBy: [{ annex: "asc" }, { category: "asc" }, { acquisitionDate: "asc" }],
        }),
        tx.eeccInventoryItem.findMany({ where: { fiscalYearId, organizationId: s.organizationId }, select: { code: true, description: true, unit: true, quantity: true, unitCost: true }, orderBy: { position: "asc" } }),
        tx.eeccInvestmentItem.findMany({ where: { fiscalYearId, organizationId: s.organizationId }, select: { kind: true, description: true, currency: true, quantity: true, unitPrice: true, exchangeRate: true }, orderBy: { position: "asc" } }),
    ]);

    // Saldo por (cuenta, ficha); lo que no tiene ficha queda como diferencia de la cuenta.
    const cp = new Map<string, Map<string, { name: string; amount: Prisma.Decimal }>>();
    for (const l of cpLines) {
        if (!l.counterparty) continue;
        const m = cp.get(l.accountId) ?? new Map();
        const prev = m.get(l.counterparty.id);
        m.set(l.counterparty.id, { name: `${l.counterparty.name} (${l.counterparty.docNumber})`, amount: D(prev?.amount ?? 0).add(D(l.debit).sub(D(l.credit))) });
        cp.set(l.accountId, m);
    }
    const counterparties = cpAccounts.sort((a, b) => label(a).localeCompare(label(b))).flatMap((accountId) => {
        const rows = [...(cp.get(accountId)?.values() ?? [])].filter((r) => !r.amount.isZero()).sort((a, b) => a.name.localeCompare(b.name));
        const rest = D(amount.get(accountId) ?? 0).sub(rows.reduce((t, r) => t.add(r.amount), ZERO));
        return [
            ...rows.map((r) => ({ account: label(accountId), counterparty: r.name, amount: r.amount.toFixed(2) })),
            ...(rest.isZero() ? [] : [{ account: label(accountId), counterparty: "Sin ficha de contraparte", amount: rest.toFixed(2) }]),
        ];
    });

    return {
        issued: !!fy.eeccIssuedAt,
        accounts: accounts.filter((a) => !D(amount.get(a.id) ?? 0).isZero()).sort((a, b) => a.code.localeCompare(b.code)).map((a) => ({ code: a.code, name: a.name, amount: D(amount.get(a.id)!).toFixed(2) })),
        counterparties,
        fixedAssets: assets.map((f) => ({ category: f.category, description: f.description, acquisitionDate: iso(f.acquisitionDate), cost: D(f.cost).toFixed(2), usefulLifeYears: f.usefulLifeYears, disposalDate: f.disposalDate && f.disposalDate <= fy.endDate ? iso(f.disposalDate) : null })),
        inventory: invItems.map((i) => ({ code: i.code, description: i.description, unit: i.unit, quantity: qty(D(i.quantity)), unitCost: qty(D(i.unitCost)), total: itemValue({ quantity: D(i.quantity), unitCost: D(i.unitCost) }).toFixed(2) })),
        investments: invtItems.map((i) => ({
            kind: INVESTMENT_KIND_LABEL[i.kind as InvestmentKind] ?? i.kind, description: i.description, currency: i.currency,
            quantity: qty(D(i.quantity)), unitPrice: qty(D(i.unitPrice)), exchangeRate: i.exchangeRate ? qty(D(i.exchangeRate)) : null,
            total: investmentValue({ quantity: D(i.quantity), unitPrice: D(i.unitPrice), exchangeRate: i.exchangeRate ? D(i.exchangeRate) : null }).toFixed(2),
        })),
    };
}

/** Lee dentro de una transacción y dibuja fuera; folioFrom es el primer folio libre del libro rubricado. */
export async function inventoryBookPdf(db: { $transaction: <T>(fn: (tx: Tx) => Promise<T>, o: { timeout: number; maxWait: number }) => Promise<T> }, s: Read, fiscalYearId: string, folioFrom: number) {
    const { book, view, meta } = await db.$transaction(async (tx) => {
        const v = await loadStatements(tx, s, fiscalYearId);
        return { book: await loadInventoryBook(tx, s, fiscalYearId), view: v, meta: await loadPdfMeta(tx, s, v) };
    }, { timeout: 30_000, maxWait: 5_000 });
    const statements = { paper: view.paper, equity: view.equity, annexes: view.annexes, cashFlow: view.cashFlow, relatedParties: view.relatedParties, notes: view.notes, memoria: view.memoria, auditReport: view.auditReport };
    const pdf = await renderStatementsPdf(inventoryBookSheets(book, meta, buildStatementsSheets(statements, meta)), meta, {
        draft: !book.issued, folioFrom, title: `Libro Inventarios y Balances al ${fmtDate(meta.fiscalYear.endDate)} — ${meta.entity.name}`,
    });
    return { pdf, endDate: meta.fiscalYear.endDate, issued: book.issued };
}
