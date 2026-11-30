import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ZERO } from "../decimal";
import { NotFoundError, ValidationError } from "../auth/errors";
import { JOURNAL_KIND_LABEL, type JournalKind } from "./journal";

type Dec = Prisma.Decimal;
type Db = Prisma.TransactionClient | PrismaClient;

/**
 * Libro diario para exportar (libros societarios; decisiones del estudio del
 * 30/11/2026): asientos del período en orden cronológico; el libro histórico y,
 * si se pide, el ajustado por inflación; en la versión RESUMIDA, las líneas por
 * ficha (Proveedores, Deudores por ventas…) se agrupan en la cuenta principal.
 */
export interface ExportLine { code: string; name: string; counterparty: string | null; debit: Dec; credit: Dec }
export interface ExportEntry { number: number; date: string; description: string; kindLabel: string; adjusted: boolean; lines: ExportLine[] }

export interface JournalExportOptions { from: string; to: string; includeAdjusted: boolean; summarized: boolean }

export async function resolveExportRange(db: Db, scope: { organizationId: string; clientId: string }, q: { fy?: string | null; desde?: string | null; hasta?: string | null }): Promise<{ from: string; to: string; label: string }> {
    if (q.fy) {
        const fy = await db.fiscalYear.findFirst({ where: { id: q.fy, organizationId: scope.organizationId, clientId: scope.clientId }, select: { name: true, startDate: true, endDate: true } });
        if (!fy) throw new NotFoundError();
        return { from: fy.startDate.toISOString().slice(0, 10), to: fy.endDate.toISOString().slice(0, 10), label: fy.name };
    }
    const ok = (v: string | null | undefined) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!ok(q.desde) || !ok(q.hasta) || (q.hasta as string) < (q.desde as string)) throw new ValidationError("Elegí un ejercicio o un rango de fechas válido.", "desde");
    const dmy = (v: string) => v.split("-").reverse().join("/");
    return { from: q.desde as string, to: q.hasta as string, label: `del ${dmy(q.desde as string)} al ${dmy(q.hasta as string)}` };
}

export async function loadJournalForExport(db: Db, scope: { organizationId: string; clientId: string }, o: JournalExportOptions): Promise<ExportEntry[]> {
    const entries = await db.journalEntry.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, date: { gte: new Date(`${o.from}T00:00:00.000Z`), lte: new Date(`${o.to}T00:00:00.000Z`) }, ...(o.includeAdjusted ? {} : { ledger: "HISTORIC" }) },
        select: { number: true, date: true, description: true, kind: true, ledger: true, lines: { select: { debit: true, credit: true, account: { select: { code: true, name: true } }, counterparty: { select: { name: true } } }, orderBy: { position: "asc" } } },
        orderBy: [{ date: "asc" }, { number: "asc" }],
        take: 20_000,
    });
    return entries.map((e) => {
        let lines: ExportLine[] = e.lines.map((l) => ({ code: l.account.code, name: l.account.name, counterparty: l.counterparty?.name ?? null, debit: l.debit, credit: l.credit }));
        if (o.summarized) {
            // Líneas por ficha de una misma cuenta → una línea por cuenta y lado (Debe / Haber).
            const out: ExportLine[] = [];
            const byKey = new Map<string, ExportLine>();
            for (const l of lines) {
                if (!l.counterparty) { out.push(l); continue; }
                const side = l.debit.isZero() ? "H" : "D";
                const key = `${l.code}|${side}`;
                const g = byKey.get(key);
                if (g) { g.debit = g.debit.plus(l.debit); g.credit = g.credit.plus(l.credit); continue; }
                const n = { ...l, counterparty: null, debit: l.debit, credit: l.credit };
                byKey.set(key, n);
                out.push(n);
            }
            lines = out;
        }
        return { number: e.number, date: e.date.toISOString().slice(0, 10), description: e.description, kindLabel: JOURNAL_KIND_LABEL[e.kind as JournalKind] ?? e.kind, adjusted: e.ledger === "ADJUSTED", lines };
    });
}

export const totalsOf = (entries: readonly ExportEntry[]) => entries.reduce((t, e) => e.lines.reduce((x, l) => ({ debit: x.debit.plus(l.debit), credit: x.credit.plus(l.credit) }), t), { debit: ZERO, credit: ZERO });
