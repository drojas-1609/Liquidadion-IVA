import "server-only";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { pdfRows, PdfLimitError } from "../bank-statements/pdf-rows";
import { ensureRoleAccount, findAccountFor, loadMatchContext, MAX_MOVEMENTS, MAX_STATEMENT_BYTES, sha256, type BankScope } from "../bank-statements/service";
import { matchMovement, normalizeText, type MatchResult } from "../bank-statements/match";
import { D, ZERO } from "../decimal";
import { NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { saveJournalEntry, JournalAccountError } from "../accounting/journal-service";
import { detectCardFormat, parseCardStatement, type CardItem, type ParsedCardStatement } from "./parse";
import { buildCardEntry, cardEntrySourceKey, CardEntryError, pesosOf } from "./entry";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;
const BATCH = 1_000;
const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/**
 * Resúmenes de tarjetas de crédito (Pagos y conciliación, fase 3): lectura,
 * imputación de cada consumo con las mismas reglas que los extractos y asiento
 * mensual (compras en cuotas por el total al inicio; dólares al tipo de cambio
 * cargado al confirmar).
 */

/** Lee el PDF si es un resumen de tarjeta; si no lo es, devuelve null (lo lee el lector de extractos). */
export async function readCardStatement(bytes: Uint8Array): Promise<{ sha: string; parsed: ParsedCardStatement } | null> {
    if (bytes.length === 0 || bytes.length > MAX_STATEMENT_BYTES) throw new ValidationError("El archivo debe pesar menos de 4 MB.", "file");
    let rows;
    try {
        rows = await pdfRows(bytes);
    } catch (e) {
        if (e instanceof PdfLimitError) throw new ValidationError(e.message, "file");
        throw new ValidationError("El archivo no es un PDF legible.", "file");
    }
    if (!detectCardFormat(rows)) return null;
    return { sha: sha256(bytes), parsed: parseCardStatement(rows) };
}

/** Clave del plan de cuotas: la misma compra en resúmenes sucesivos (comprobante, fecha de origen, N y comercio). */
export function installmentKeyOf(item: Pick<CardItem, "coupon" | "date" | "installment" | "description">): string | null {
    if (!item.installment) return null;
    return `${item.coupon ?? ""}|${item.date}|${item.installment.of}|${normalizeText(item.description).slice(0, 80)}`.slice(0, 160);
}

/** Huella de cada ítem: el mismo resumen vuelto a descargar (otro archivo) no duplica. */
export function cardFingerprints(financialAccountId: string, closeDate: string, items: readonly CardItem[]): string[] {
    const seen = new Map<string, number>();
    return items.map((i) => {
        const key = `${financialAccountId}|${closeDate}|${i.date}|${i.coupon ?? ""}|${i.ars.toFixed(2)}|${i.usd.toFixed(2)}|${i.installment ? `${i.installment.n}/${i.installment.of}` : ""}|${normalizeText(i.description)}`;
        const n = (seen.get(key) ?? 0) + 1;
        seen.set(key, n);
        return createHash("sha256").update(`${key}|${n}`).digest("hex");
    });
}

/**
 * Imputación de un ítem: reglas aprendidas, CUIT, impuestos y conceptos
 * conocidos y nombre de la ficha (como en los extractos). Un consumo sin
 * coincidencia queda en Proveedores como sugerencia para revisar (decisión del
 * estudio, 29/11/2026).
 */
export function matchCardItem(item: CardItem, ctx: Awaited<ReturnType<typeof loadMatchContext>>): MatchResult {
    const amount = item.ars.isZero() ? item.usd.neg() : item.ars.neg();
    const r = matchMovement({ description: item.description, amount }, ctx);
    if (r.status !== "PENDING" || item.kind === "TAX") return r;
    const suppliers = ctx.accounts.find((a) => a.role === "SUPPLIERS")?.code;
    return suppliers ? { status: "SUGGESTED", target: "ACCOUNT", counterpartyId: null, accountCode: suppliers, matchSource: "DEFAULT", ruleId: null } : r;
}

export async function previewCardStatement(db: Db, scope: BankScope, read: { sha: string; parsed: ParsedCardStatement }) {
    const { sha, parsed } = read;
    const account = await findAccountFor(db, scope, parsed);
    const already = await db.bankStatement.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sha256: sha }, select: { id: true } });
    let newMovements = parsed.items.length;
    const statusCounts: Record<string, number> = { PENDING: 0, SUGGESTED: 0, CONFIRMED: 0 };
    if (account && parsed.closeDate) {
        const fps = cardFingerprints(account.id, parsed.closeDate, parsed.items);
        const existing = new Set((await db.bankMovement.findMany({ where: { financialAccountId: account.id, fingerprint: { in: fps } }, select: { fingerprint: true } })).map((m) => m.fingerprint));
        newMovements = fps.filter((f) => !existing.has(f)).length;
        const ctx = await loadMatchContext(db, scope, account.id);
        for (const i of parsed.items) statusCounts[matchCardItem(i, ctx).status]++;
    }
    return { sha, parsed, account, alreadyLoaded: already !== null, newMovements, statusCounts };
}

export interface CardConfirmInput {
    newAccount?: { label: string; chartAccountCode: string };
    /** Tipo de cambio para los consumos en dólares (prellenado con el del resumen). */
    exchangeRate?: string;
}

/** Confirma el resumen: crea la tarjeta si hace falta y graba los ítems nuevos imputados. Idempotente por sha256. */
export async function confirmCardStatement(tx: Tx, scope: BankScope, read: { sha: string; parsed: ParsedCardStatement }, input: CardConfirmInput) {
    const { sha, parsed } = read;
    if (parsed.errors.length > 0) throw new ValidationError(`El resumen no cierra: ${parsed.errors[0].message}`, "file");
    if (parsed.items.length > MAX_MOVEMENTS) throw new ValidationError(`El resumen tiene más de ${MAX_MOVEMENTS} movimientos.`, "file");
    if (!parsed.accountRef || !/^[0-9]{6,30}$/.test(parsed.accountRef)) throw new ValidationError("El resumen no informa el número de cuenta o de socio de la tarjeta.", "file");
    const close = parsed.closeDate as string;
    const hasUsd = parsed.items.some((i) => !i.usd.isZero());
    let rate: Prisma.Decimal | null = null;
    if (input.exchangeRate !== undefined && input.exchangeRate.trim() !== "") {
        const t = input.exchangeRate.trim().replace(/\./g, "").replace(",", ".");
        if (!/^\d{1,7}(\.\d{1,4})?$/.test(t) || D(t).lte(0)) throw new ValidationError("El tipo de cambio debe ser un número mayor que cero (hasta 4 decimales).", "exchangeRate");
        rate = D(t);
    } else if (hasUsd) {
        rate = parsed.exchangeRate;
    }
    if (hasUsd && !rate) throw new ValidationError("El resumen tiene consumos en dólares: indicá el tipo de cambio.", "exchangeRate");

    const already = await tx.bankStatement.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sha256: sha }, select: { id: true, financialAccountId: true } });
    if (already) return { statementId: already.id, financialAccountId: already.financialAccountId, inserted: 0, skipped: parsed.items.length, replayed: true };

    let account = await findAccountFor(tx, scope, parsed);
    if (!account) {
        if (!input.newAccount) throw new ValidationError("Primer resumen de esta tarjeta: indicá el nombre y la cuenta del plan.", "newAccount");
        const label = input.newAccount.label.trim().slice(0, 80);
        if (label === "") throw new ValidationError("Escribí un nombre para la tarjeta.", "newAccount.label");
        const chart = await tx.chartAccount.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, code: input.newAccount.chartAccountCode, imputable: true, active: true }, select: { code: true } });
        if (!chart) throw new ValidationError("La cuenta del plan no existe o no es imputable.", "newAccount.chartAccountCode");
        account = await tx.financialAccount.create({
            data: { organizationId: scope.organizationId, clientId: scope.clientId, kind: "CARD", format: parsed.format, label, accountRef: parsed.accountRef, chartAccountCode: chart.code, createdById: scope.profileId },
            select: { id: true, label: true, chartAccountCode: true, active: true },
        });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.account_save", targetType: "Client", targetId: scope.clientId, metadata: { format: parsed.format, kind: "CARD", chartAccountCode: chart.code, created: true } });
    }
    if (!account.active) throw new ValidationError("La tarjeta está desactivada.", "file");

    const fps = cardFingerprints(account.id, close, parsed.items);
    const existing = new Set((await tx.bankMovement.findMany({ where: { financialAccountId: account.id, fingerprint: { in: fps } }, select: { fingerprint: true } })).map((m) => m.fingerprint));
    const ctx = await loadMatchContext(tx, scope, account.id);
    const itemsArs = parsed.items.reduce((s, i) => s.plus(i.ars), ZERO);
    const statement = await tx.bankStatement.create({
        data: {
            organizationId: scope.organizationId, clientId: scope.clientId, financialAccountId: account.id, format: parsed.format, sha256: sha,
            dateFrom: at(close), dateTo: at(close), dueDate: parsed.dueDate ? at(parsed.dueDate) : null,
            opening: parsed.previous.ars, closing: parsed.total.ars, inflows: parsed.payments.ars.abs(), outflows: itemsArs,
            usdOpening: parsed.previous.usd, usdClosing: parsed.total.usd, exchangeRate: rate,
            movementCount: parsed.items.length, newMovementCount: fps.filter((f) => !existing.has(f)).length, createdById: scope.profileId,
        },
        select: { id: true },
    });
    let running = parsed.previous.ars.plus(parsed.payments.ars);
    const rows = parsed.items.flatMap((item, i) => {
        running = running.plus(item.ars);
        if (existing.has(fps[i]) || (item.ars.isZero() && item.usd.isZero())) return [];
        const r = matchCardItem(item, ctx);
        return [{
            organizationId: scope.organizationId, clientId: scope.clientId, financialAccountId: account.id, statementId: statement.id,
            date: at(close), originDate: at(item.date), seq: item.seq, description: item.description.slice(0, 500), reference: item.coupon?.slice(0, 40) ?? null,
            // Como en los extractos: una salida (consumo) es negativa.
            amount: item.ars.neg(), usdAmount: item.usd.isZero() ? null : item.usd.neg(), balance: running.neg(), fingerprint: fps[i],
            itemKind: item.kind, installmentNo: item.installment?.n ?? null, installmentOf: item.installment?.of ?? null, installmentKey: installmentKeyOf(item),
            status: r.status, target: r.target, counterpartyId: r.counterpartyId, accountCode: r.accountCode, matchSource: r.matchSource, ruleId: r.ruleId,
        }];
    });
    for (let i = 0; i < rows.length; i += BATCH) await tx.bankMovement.createMany({ data: rows.slice(i, i + BATCH) });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.statement_import", targetType: "Client", targetId: scope.clientId, metadata: { format: parsed.format, dateFrom: close, dateTo: close, movements: parsed.items.length, inserted: rows.length } });
    return { statementId: statement.id, financialAccountId: account.id, inserted: rows.length, skipped: parsed.items.length - rows.length, replayed: false };
}

/**
 * Asiento del mes de una tarjeta (resúmenes con cierre en ese mes). Para cada
 * cuota decide si es la primera aparición cargada de su plan y, en la última,
 * la diferencia de redondeo contra lo reconocido al inicio.
 */
export async function generateCardMonthEntry(tx: Tx, scope: BankScope, financialAccountId: string, year: number, month: number) {
    const fa = await tx.financialAccount.findFirst({ where: { id: financialAccountId, organizationId: scope.organizationId, clientId: scope.clientId, kind: "CARD" }, select: { id: true, label: true, chartAccountCode: true } });
    if (!fa) throw new NotFoundError();
    const from = new Date(Date.UTC(year, month - 1, 1));
    const to = new Date(Date.UTC(year, month, 1));
    const select = { id: true, date: true, amount: true, usdAmount: true, status: true, target: true, accountCode: true, counterpartyId: true, itemKind: true, installmentNo: true, installmentOf: true, installmentKey: true, statement: { select: { exchangeRate: true } } } as const;
    const movs = await tx.bankMovement.findMany({ where: { financialAccountId: fa.id, date: { gte: from, lt: to } }, select });
    if (movs.length === 0) throw new ValidationError("No hay resúmenes cargados con cierre en ese mes.", "month");

    // Todas las cuotas cargadas de los planes del mes (de cualquier resumen) para ubicar la primera y la última.
    const keys = [...new Set(movs.map((m) => m.installmentKey).filter((k): k is string => !!k))];
    const planRows = keys.length > 0 ? await tx.bankMovement.findMany({ where: { financialAccountId: fa.id, installmentKey: { in: keys } }, select }) : [];
    const plans = new Map<string, typeof planRows>();
    for (const p of planRows) plans.set(p.installmentKey!, [...(plans.get(p.installmentKey!) ?? []), p]);

    const [installmentsId, suspenseId] = [await ensureRoleAccount(tx, scope, "CARD_INSTALLMENTS"), await ensureRoleAccount(tx, scope, "SUSPENSE")];
    const plan = await tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, code: true, name: true, active: true, imputable: true } });
    const byCode = new Map(plan.map((a) => [a.code, a]));
    const byId = new Map(plan.map((a) => [a.id, a]));
    const card = byCode.get(fa.chartAccountCode);
    if (!card || !card.active || !card.imputable) throw new ValidationError(`La cuenta del plan ${fa.chartAccountCode} de «${fa.label}» no existe o no es imputable.`, "chartAccountCode");
    const names = new Map((await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, id: { in: [...new Set(movs.map((m) => m.counterpartyId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));

    const toEntry = (m: (typeof movs)[number]) => ({ ars: m.amount.neg(), usd: m.usdAmount ? m.usdAmount.neg() : ZERO, exchangeRate: m.statement.exchangeRate });
    let draft;
    try {
        draft = buildCardEntry({
            year, month, label: fa.label,
            accounts: { card: card.id, installments: installmentsId, suspense: suspenseId },
            movements: movs.map((m) => {
                const acc = m.accountCode ? byCode.get(m.accountCode) : undefined;
                const imputation = m.status !== "PENDING" && m.target !== "OWN_TRANSFER" && acc && acc.active && acc.imputable ? { accountId: acc.id, counterpartyId: m.counterpartyId } : null;
                const installment = m.installmentNo && m.installmentOf ? { n: m.installmentNo, of: m.installmentOf } : null;
                let planInfo: { first: boolean; residual: Prisma.Decimal | null } | undefined;
                if (installment && m.installmentKey) {
                    const all = (plans.get(m.installmentKey) ?? []).sort((a, b) => (a.installmentNo ?? 0) - (b.installmentNo ?? 0));
                    const firstRow = all[0];
                    const first = firstRow?.id === m.id;
                    let residual: Prisma.Decimal | null = null;
                    if (installment.n === installment.of && firstRow) {
                        // Reconocido al inicio: (N − k₀ + 1) × cuota k₀; cobrado: suma de las cuotas cargadas.
                        const recognized = pesosOf(toEntry(firstRow)).times(installment.of - (firstRow.installmentNo ?? 1) + 1);
                        const charged = all.reduce((s, r) => s.plus(pesosOf(toEntry(r))), ZERO);
                        const complete = all.length === installment.of - (firstRow.installmentNo ?? 1) + 1;
                        residual = complete ? recognized.minus(charged) : null;
                    }
                    planInfo = { first, residual };
                }
                return { ...toEntry(m), kind: (m.itemKind ?? "PURCHASE") as CardItem["kind"], installment, plan: planInfo, imputation };
            }),
            describe: (accountId, counterpartyId) => (counterpartyId ? `${byId.get(accountId)?.name ?? ""} · ${names.get(counterpartyId) ?? "ficha"}` : byId.get(accountId)?.name ?? ""),
        });
    } catch (e) {
        if (e instanceof CardEntryError) throw new ValidationError(e.message, "exchangeRate");
        throw e;
    }
    if (!draft) throw new ValidationError("Los movimientos del mes no tienen importes.", "month");
    let saved;
    try {
        saved = await saveJournalEntry(tx, { organizationId: scope.organizationId, clientId: scope.clientId, profileId: scope.profileId }, draft, { periodId: null, sourceKey: cardEntrySourceKey(fa.id, year, month) });
    } catch (e) {
        if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
        throw e;
    }
    const pending = movs.filter((m) => m.status === "PENDING").length;
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.entry_generate", targetType: "Client", targetId: scope.clientId, metadata: { year, month, number: saved.number, replaced: saved.replaced, movements: movs.length, pending, idcbPercent: 0 } });
    return { ...saved, movements: movs.length, pending };
}
