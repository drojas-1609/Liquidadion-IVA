import "server-only";
import { fxDifference } from "./usd";
import { resolveCandidate } from "../account-rules-defaults";
import { D, sum } from "../decimal";
import { sheetExtension, parseBankSheet } from "./sheet";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { recordAudit } from "../auth/audit";
import { NotFoundError, ValidationError } from "../auth/errors";
import { paidTotals } from "../accounting/journal";
import { saveJournalEntry, JournalAccountError } from "../accounting/journal-service";
import { ACCOUNT_ROLE_LABEL, type AccountRole } from "../accounting/chart-models";
import { idcbComputablePercent, type MipymeCategory } from "../accounting/profile";
import { PdfLimitError, pdfRows } from "./pdf-rows";
import { parseStatement, UnknownStatementFormatError, type ParsedStatement } from "./parse";
import { counterpartAccount, matchMovement, rulePatternFrom, type MatchContext, type MovementTarget } from "./match";
import { buildStatementEntry, statementSourceKey } from "./entry";

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;
export interface BankScope { organizationId: string; clientId: string; profileId: string }

/** Tamaño máximo del PDF (los extractos de Mercado Pago de un mes rondan 0,5 MB). */
export const MAX_STATEMENT_BYTES = 4 * 1024 * 1024;
const BATCH = 500;
/** Tope de movimientos por extracto (Mercado Pago de un mes real: ~1.700). */
export const MAX_MOVEMENTS = 10_000;

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Lee y valida el PDF. Errores de formato → ValidationError (400). */
export async function readStatement(bytes: Uint8Array, opening?: string): Promise<{ sha: string; parsed: ParsedStatement }> {
    if (bytes.length === 0 || bytes.length > MAX_STATEMENT_BYTES) throw new ValidationError("El archivo debe pesar menos de 4 MB.", "file");
    if (sheetExtension(bytes)) return { sha: sha256(bytes), parsed: parseBankSheet(bytes, opening) };
    let rows;
    try {
        rows = await pdfRows(bytes);
    } catch (e) {
        if (e instanceof PdfLimitError) throw new ValidationError(e.message, "file");
        throw new ValidationError("El archivo no es un PDF legible.", "file");
    }
    try {
        return { sha: sha256(bytes), parsed: parseStatement(rows) };
    } catch (e) {
        if (e instanceof UnknownStatementFormatError) throw new ValidationError(e.message, "file");
        throw e;
    }
}

/** Huella de cada movimiento: deduplica extractos superpuestos (mensual y trimestral). */
export function fingerprints(financialAccountId: string, movs: ParsedStatement["movements"]): string[] {
    const seen = new Map<string, number>();
    return movs.map((m) => {
        const key = `${financialAccountId}|${m.date}|${m.amount.toFixed(2)}|${m.balance.toFixed(2)}|${m.reference ?? ""}`;
        const n = (seen.get(key) ?? 0) + 1;
        seen.set(key, n);
        return createHash("sha256").update(`${key}|${n}`).digest("hex");
    });
}

/** Contexto de imputación del cliente (reglas, fichas, plan, otras cuentas propias). */
export async function loadMatchContext(db: Db, scope: BankScope, financialAccountId: string): Promise<MatchContext> {
    const [client, others, rules, counterparties, accounts] = await Promise.all([
        db.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { cuit: true } }),
        db.financialAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, id: { not: financialAccountId } }, select: { accountRef: true, bankKey:true } }),
        db.movementRule.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, financialAccountId: true, direction: true, pattern: true, target: true, counterpartyId: true, accountCode: true } }),
        db.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, docNumber: true, name: true, category: true, contraAccountCode: true } }),
        db.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, imputable: true, active: true }, select: { code: true, name: true, role: true } }),
    ]);
    if (!client) throw new NotFoundError();
    return {
        financialAccountId,
        ownAccountRefs: others.flatMap(o=>o.bankKey?[o.bankKey,o.accountRef]:[o.accountRef]),
        clientCuit: client.cuit.replace(/\D/g, ""),
        rules: rules.map((r) => ({ ...r, direction: r.direction as "IN" | "OUT" | "ANY", target: r.target as MovementTarget })),
        counterparties,
        accounts,
    };
}

/** Cuenta financiera que corresponde al extracto (mismo formato y CBU/CVU/número). */
export async function findAccountFor(db: Db, scope: BankScope, parsed: Pick<ParsedStatement, "format" | "accountRef"> | { format: string; accountRef: string | null }) {
    if (!parsed.accountRef) return null;
    if(!parsed.format.startsWith("CARD_")){
        const ref=parsed.accountRef;
        const account=await db.financialAccount.findFirst({
            where:{organizationId:scope.organizationId,clientId:scope.clientId,
                OR:[{format:parsed.format,accountRef:ref},...(ref.length===22?[{bankKey:ref}]:[])]},
            select:{id:true,label:true,chartAccountCode:true,active:true,currency:true,format:true}
        });
        if(account?.currency==="USD")throw new ValidationError("Esta cuenta es en dólares. El importador de extractos en pesos no admite conversiones.");
        if(account&&account.format!==parsed.format)throw new ValidationError("Revisá la entidad asociada al CBU o CVU en Plan de cuentas.");
        if(!account)return null;
        const {id,label,chartAccountCode,active}=account;
        return {id,label,chartAccountCode,active};
    }
    return db.financialAccount.findFirst({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, format: parsed.format, accountRef: parsed.accountRef },
        select: { id: true, label: true, chartAccountCode: true, active: true },
    });
}

/** Vista previa: no escribe. */
export async function previewStatement(db: Db, scope: BankScope, bytes: Uint8Array, opening?: string) {
    const { sha, parsed } = await readStatement(bytes, opening);
    const client = await db.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { cuit: true } });
    if (!client) throw new NotFoundError();
    const account = await findAccountFor(db, scope, parsed);
    const already = await db.bankStatement.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sha256: sha }, select: { id: true } });
    let newMovements = parsed.movements.length;
    const statusCounts: Record<string, number> = { PENDING: 0, SUGGESTED: 0, CONFIRMED: 0 };
    if (account) {
        const fps = fingerprints(account.id, parsed.movements);
        const existing = new Set((await db.bankMovement.findMany({ where: { financialAccountId: account.id, fingerprint: { in: fps } }, select: { fingerprint: true } })).map((m) => m.fingerprint));
        newMovements = fps.filter((f) => !existing.has(f)).length;
        const ctx = await loadMatchContext(db, scope, account.id);
        for (const m of parsed.movements) statusCounts[matchMovement(m, ctx).status]++;
    }
    const holderMatches = parsed.holderCuit === null ? null : parsed.holderCuit === client.cuit.replace(/\D/g, "");
    return { sha, parsed, account, alreadyLoaded: already !== null, newMovements, statusCounts, holderMatches };
}

export interface ConfirmInput {
    /** Datos para crear la cuenta si es el primer extracto de esa cuenta. */
    newAccount?: { label: string; chartAccountCode: string };
}

/** Confirma el extracto: crea la cuenta si hace falta, graba los movimientos nuevos imputados. Idempotente por sha256. */
export async function confirmStatement(tx: Tx, scope: BankScope, parsedRead: { sha: string; parsed: ParsedStatement }, input: ConfirmInput) {
    const { sha, parsed } = parsedRead;
    if (parsed.errors.length > 0) throw new ValidationError(`El extracto no cierra: ${parsed.errors[0].message}`, "file");
    if (parsed.movements.length > MAX_MOVEMENTS) throw new ValidationError(`El extracto tiene más de ${MAX_MOVEMENTS} movimientos: cargalo por partes (por ejemplo, por quincena).`, "file");
    if (!parsed.accountRef) throw new ValidationError("El extracto no informa CBU, CVU ni número de cuenta.", "file");
    if (!parsed.dateFrom || !parsed.dateTo) throw new ValidationError("El extracto no tiene movimientos.", "file");

    const already = await tx.bankStatement.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, sha256: sha }, select: { id: true, financialAccountId: true, newMovementCount: true } });
    if (already) return { statementId: already.id, financialAccountId: already.financialAccountId, inserted: 0, skipped: parsed.movements.length, replayed: true };

    let account = await findAccountFor(tx, scope, parsed);
    if (!account) {
        if (!input.newAccount) throw new ValidationError("Primer extracto de esta cuenta: indicá el nombre y la cuenta del plan.", "newAccount");
        const label = input.newAccount.label.trim().slice(0, 80);
        if (label === "") throw new ValidationError("Escribí un nombre para la cuenta.", "newAccount.label");
        const chart = await tx.chartAccount.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, code: input.newAccount.chartAccountCode, imputable: true, active: true }, select: { code: true } });
        if (!chart) throw new ValidationError("La cuenta del plan no existe o no es imputable.", "newAccount.chartAccountCode");
        if(await tx.financialAccount.count({where:{organizationId:scope.organizationId,clientId:scope.clientId,chartAccountCode:chart.code,currency:"USD"}}))
            throw new ValidationError("La cuenta contable está vinculada a dólares. Elegí una cuenta en pesos.","newAccount.chartAccountCode");
        const created = await tx.financialAccount.create({
            data: { organizationId: scope.organizationId, clientId: scope.clientId, kind: parsed.kind, format: parsed.format, label, accountRef: parsed.accountRef, chartAccountCode: chart.code, createdById: scope.profileId },
            select: { id: true, label: true, chartAccountCode: true, active: true },
        });
        await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.account_save", targetType: "Client", targetId: scope.clientId, metadata: { format: parsed.format, kind: parsed.kind, chartAccountCode: chart.code, created: true } });
        account = created;
    }
    if (!account.active) throw new ValidationError("La cuenta está desactivada.", "file");

    const fps = fingerprints(account.id, parsed.movements);
    const existing = new Set((await tx.bankMovement.findMany({ where: { financialAccountId: account.id, fingerprint: { in: fps } }, select: { fingerprint: true } })).map((m) => m.fingerprint));
    const ctx = await loadMatchContext(tx, scope, account.id);
    const statement = await tx.bankStatement.create({
        data: {
            organizationId: scope.organizationId, clientId: scope.clientId, financialAccountId: account.id, format: parsed.format, sha256: sha,
            dateFrom: new Date(`${parsed.dateFrom}T00:00:00.000Z`), dateTo: new Date(`${parsed.dateTo}T00:00:00.000Z`),
            opening: parsed.opening, closing: parsed.closing, inflows: parsed.inflows, outflows: parsed.outflows,
            movementCount: parsed.movements.length, newMovementCount: fps.filter((f) => !existing.has(f)).length, createdById: scope.profileId,
        },
        select: { id: true },
    });
    const rows = parsed.movements.flatMap((m, i) => {
        if (existing.has(fps[i]) || m.amount.isZero()) return [];
        const r = matchMovement(m, ctx);
        return [{
            organizationId: scope.organizationId, clientId: scope.clientId, financialAccountId: account.id, statementId: statement.id,
            date: new Date(`${m.date}T00:00:00.000Z`), seq: m.seq, description: m.description.slice(0, 500), reference: m.reference?.slice(0, 40) ?? null,
            amount: m.amount, balance: m.balance, fingerprint: fps[i],
            status: r.status, target: r.target, counterpartyId: r.counterpartyId, accountCode: r.accountCode, matchSource: r.matchSource, ruleId: r.ruleId,
        }];
    });
    for (let i = 0; i < rows.length; i += BATCH) await tx.bankMovement.createMany({ data: rows.slice(i, i + BATCH) });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.statement_import", targetType: "Client", targetId: scope.clientId, metadata: { format: parsed.format, dateFrom: parsed.dateFrom, dateTo: parsed.dateTo, movements: parsed.movements.length, inserted: rows.length } });
    return { statementId: statement.id, financialAccountId: account.id, inserted: rows.length, skipped: parsed.movements.length - rows.length, replayed: false };
}

export interface AssignInput {
    target: MovementTarget;
    counterpartyId?: string | null;
    accountCode?: string | null;
    /** Crear una regla con el texto del movimiento y reimputar los no confirmados. */
    remember: boolean;
}

/** Imputación manual de un movimiento (y, con «Recordar», regla + reimputación). */
export async function assignMovement(tx: Tx, scope: BankScope, movementId: string, input: AssignInput) {
    const mov = await tx.bankMovement.findFirst({ where: { invoicePayment:{none:{}}, receipt:null, id: movementId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, financialAccountId: true, description: true, amount: true } });
    if (!mov) throw new NotFoundError();
    const ctx = await loadMatchContext(tx, scope, mov.financialAccountId);
    let counterpartyId: string | null = null;
    let accountCode: string | null = null;
    if (input.target === "COUNTERPARTY") {
        const cp = ctx.counterparties.find((c) => c.id === input.counterpartyId);
        if (!cp) throw new ValidationError("Elegí una ficha del cliente.", "counterpartyId");
        counterpartyId = cp.id;
        accountCode = counterpartAccount(cp, mov.amount.isPositive(), ctx.accounts);
        if (!accountCode) throw new ValidationError("La ficha no tiene cuenta contrapartida y el plan no tiene Proveedores / Deudores por ventas.", "counterpartyId");
    } else if (input.target === "ACCOUNT") {
        if (!ctx.accounts.some((a) => a.code === input.accountCode)) throw new ValidationError("Elegí una cuenta imputable y activa del plan.", "accountCode");
        accountCode = input.accountCode as string;
    }
    let ruleId: string | null = null;
    let rematched = 0;
    if (input.remember) {
        const pattern = rulePatternFrom(mov.description);
        if (pattern.length < 3) throw new ValidationError("La descripción no tiene texto suficiente para recordarla.", "remember");
        const direction = mov.amount.isPositive() ? "IN" : "OUT";
        const rule = await tx.movementRule.upsert({
            where: { clientId_direction_pattern: { clientId: scope.clientId, direction, pattern } },
            create: { organizationId: scope.organizationId, clientId: scope.clientId, direction, pattern, target: input.target, counterpartyId, accountCode: input.target === "ACCOUNT" ? accountCode : null, createdById: scope.profileId },
            update: { target: input.target, counterpartyId, accountCode: input.target === "ACCOUNT" ? accountCode : null },
            select: { id: true, organizationId: true },
        });
        if (rule.organizationId !== scope.organizationId) throw new NotFoundError();
        ruleId = rule.id;
    }
    await tx.bankMovement.update({
        where: { id: mov.id },
        data: { status: "CONFIRMED", target: input.target, counterpartyId, accountCode, matchSource: input.remember ? "RULE" : "MANUAL", ruleId, updatedById: scope.profileId },
    });
    if (input.remember) rematched = await rematch(tx, scope);
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.movement_assign", targetType: "Client", targetId: scope.clientId, metadata: { target: input.target, accountCode, remember: input.remember, rematched } });
    return { rematched };
}

/** Vuelve a imputar los movimientos NO confirmados del cliente con las reglas vigentes. */
export async function rematch(tx: Tx, scope: BankScope): Promise<number> {
    const open = await tx.bankMovement.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, status: { not: "CONFIRMED" } }, select: { id: true, financialAccountId: true, description: true, amount: true, status: true, accountCode: true, counterpartyId: true, target: true } });
    const ctxBy = new Map<string, MatchContext>();
    let changed = 0;
    for (const m of open) {
        if (!ctxBy.has(m.financialAccountId)) ctxBy.set(m.financialAccountId, await loadMatchContext(tx, scope, m.financialAccountId));
        const r = matchMovement(m, ctxBy.get(m.financialAccountId)!);
        if (r.status === m.status && r.accountCode === m.accountCode && r.counterpartyId === m.counterpartyId && r.target === m.target) continue;
        await tx.bankMovement.update({ where: { id: m.id }, data: { status: r.status, target: r.target, counterpartyId: r.counterpartyId, accountCode: r.accountCode, matchSource: r.matchSource, ruleId: r.ruleId } });
        changed++;
    }
    return changed;
}

/** Cuenta del plan para un rol nuevo (fondos en tránsito, partidas pendientes); la crea si el plan no la tiene. */
export async function ensureRoleAccount(tx: Tx, scope: BankScope, role: Extract<AccountRole, "INTERNAL_TRANSFER" | "SUSPENSE" | "CARD_INSTALLMENTS">) {
    const found = await tx.chartAccount.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, role }, select: { id: true, active: true, imputable: true } });
    if (found) {
        if (!found.active || !found.imputable) throw new ValidationError(`La cuenta para «${ACCOUNT_ROLE_LABEL[role]}» está inactiva o no es imputable.`, "role");
        return found.id;
    }
    // Cuotas a vencer de tarjetas: junto a «Tarjeta de crédito a pagar» (2.01.01.xx); las otras, en «Caja y Bancos» (1.01.xx.01).
    const card = role === "CARD_INSTALLMENTS";
    const prefix = card ? "2.01.01." : "1.01.";
    const codes = new Set((await tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, code: { startsWith: prefix } }, select: { code: true } })).map((a) => a.code));
    const at = (n: number) => (card ? `2.01.01.${String(n).padStart(2, "0")}` : `1.01.${String(n).padStart(2, "0")}.01`);
    let n = card ? 4 : role === "INTERNAL_TRANSFER" ? 7 : 8;
    while (codes.has(at(n)) && n <= 99) n++;
    const code = at(n);
    if (n > 99) throw new ValidationError(`No hay lugar en el plan de cuentas para crear «${ACCOUNT_ROLE_LABEL[role]}».`, "role");
    const created = await tx.chartAccount.create({ data: { organizationId: scope.organizationId, clientId: scope.clientId, code, name: ACCOUNT_ROLE_LABEL[role], imputable: true, role, createdById: scope.profileId }, select: { id: true } });
    return created.id;
}

/** Genera (o regenera) el asiento del mes de una cuenta financiera. */
export async function generateMonthEntry(tx: Tx, scope: BankScope, financialAccountId: string, year: number, month: number) {
    const fa = await tx.financialAccount.findFirst({ where: { id: financialAccountId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, label: true, chartAccountCode: true, currency:true } });
    if (!fa) throw new NotFoundError();
    const from = new Date(Date.UTC(year, month - 1, 1));
    const to = new Date(Date.UTC(year, month, 1));
    const movs = await tx.bankMovement.findMany({ where: { receipt:null, financialAccountId: fa.id, date: { gte: from, lt: to } }, select: { date:true, amount: true, status: true, target: true, accountCode: true, counterpartyId: true } });
    const usd=fa.currency==="USD"?await tx.bankStatement.findFirst({
        where:{organizationId:scope.organizationId,clientId:scope.clientId,financialAccountId:fa.id,dateFrom:from,format:"USD_MONTH"},
        select:{opening:true,closing:true,inflows:true,outflows:true,movementCount:true}
    }):null;
    if(fa.currency==="USD"&&(!usd||usd.movementCount!==movs.length||!sum(movs.map(m=>m.amount)).eq(usd.inflows.plus(usd.outflows))))
        throw new ValidationError("Revisá el detalle y el total del mes en dólares.");
    if (!movs.length&&!usd) throw new ValidationError("No hay movimientos sin contabilizar para ese mes.", "month");
    const payments=await tx.paymentReceipt.findMany({where:{organizationId:scope.organizationId,clientId:scope.clientId,movementId:null,
        date:{gte:from,lt:to},entry:{lines:{some:{credit:{gt:0},account:{code:fa.chartAccountCode}}}}},
        select:{date:true,entry:{select:{lines:{select:{debit:true,credit:true,account:{select:{role:true}}}}}}}});
    if(payments.some(p=>{const {total,idcb}=paidTotals(p.entry.lines);return movs.some(m=>+m.date===+p.date&&(m.amount.eq(D(total).negated())||m.amount.eq(D(idcb).minus(total))));}))
        throw new ValidationError("Hay un pago con comprobante que coincide en fecha, cuenta e importe. Vinculá el débito desde Sueldos o Libro diario antes de generar el asiento.");

    const [transitId, suspenseId] = [await ensureRoleAccount(tx, scope, "INTERNAL_TRANSFER"), await ensureRoleAccount(tx, scope, "SUSPENSE")];
    const plan = await tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, code: true, name: true, role: true, active: true, imputable: true } });
    const byCode = new Map(plan.map((a) => [a.code, a]));
    const byId = new Map(plan.map((a) => [a.id, a]));
    const bank = byCode.get(fa.chartAccountCode);
    if (!bank || !bank.active || !bank.imputable) throw new ValidationError(`La cuenta del plan ${fa.chartAccountCode} de «${fa.label}» no existe o no es imputable.`, "chartAccountCode");
    const idcbExpense = plan.find((a) => a.role === "IDCB_EXPENSE")?.id ?? null;
    const idcbComputable = plan.find((a) => a.role === "IDCB_COMPUTABLE")?.id ?? null;
    const client = await tx.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { mipymeCategory: true, mipymeManufacturing: true, mipymeValidUntil: true } });
    if (!client) throw new NotFoundError();
    const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const idcb = idcbComputablePercent({ mipymeCategory: client.mipymeCategory as MipymeCategory | null, mipymeManufacturing: client.mipymeManufacturing, mipymeValidUntil: client.mipymeValidUntil ? client.mipymeValidUntil.toISOString().slice(0, 10) : null }, lastDay);
    const names = new Map((await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, id: { in: [...new Set(movs.map((m) => m.counterpartyId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));

    const count=movs.length;
    if(usd){
        const difference=fxDifference(usd.opening,usd.closing,usd.inflows.plus(usd.outflows));
        if(!difference.isZero()){
            const name="Diferencias de cambio "+(difference.gt(0)?"positivas":"negativas");
            const account=resolveCandidate([name],plan.filter(a=>a.active&&a.imputable));
            if(!account||account.id===bank.id)throw new ValidationError("Falta la cuenta imputable de "+name+".");
            movs.push({amount:difference,date:new Date(lastDay),accountCode:account.code,status:"CONFIRMED",target:"ACCOUNT",counterpartyId:null});
        }
    }
    const draft = buildStatementEntry({
        year, month, label: fa.label, idcbPercent: idcb.percent,
        accounts: { financialAccountId: bank.id, transitAccountId: transitId, suspenseAccountId: suspenseId, idcbExpenseAccountId: idcbExpense, idcbComputableAccountId: idcbComputable },
        movements: movs.map((m) => {
            const acc = m.accountCode ? byCode.get(m.accountCode) : undefined;
            return { amount: m.amount, status: m.status as "PENDING" | "SUGGESTED" | "CONFIRMED", target: m.target as MovementTarget | null, accountId: acc && acc.active && acc.imputable ? acc.id : null, counterpartyId: m.counterpartyId };
        }),
        describe: (accountId, counterpartyId) => (counterpartyId ? `${byId.get(accountId)?.name ?? ""} · ${names.get(counterpartyId) ?? "ficha"}` : byId.get(accountId)?.name ?? ""),
    });
    if (!draft) throw new ValidationError("Los movimientos del mes no tienen importes.", "month");
    let saved;
    try {
        saved = await saveJournalEntry(tx, { organizationId: scope.organizationId, clientId: scope.clientId, profileId: scope.profileId }, draft, { periodId: null, sourceKey: statementSourceKey(fa.id, year, month) });
    } catch (e) {
        if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
        throw e;
    }
    const pending = movs.filter((m) => m.status === "PENDING").length;
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.entry_generate", targetType: "Client", targetId: scope.clientId, metadata: { year, month, number: saved.number, replaced: saved.replaced, movements: count, pending, idcbPercent: idcb.percent } });
    return { ...saved, movements: count, pending };
}
