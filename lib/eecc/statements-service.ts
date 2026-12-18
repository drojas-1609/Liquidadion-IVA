import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D } from "../decimal";
import { openingSourceKey } from "../accounting/opening";
import type { ErGroup, EspGroup, ExpenseNature, TermClass } from "./catalog";
import { axiSourceKey, loadAxi } from "./axi-service";
import { ER_LINES, ER_LINE_LABEL, computeStatements, serializeStatements, type ComparativeFigures, type ErLine, type StmtAccount, type StmtInput, type StmtIssue, type StmtResult } from "./statements";
import { checkStoredLines, figuresFromStored, parseStoredLines, storedFromReading, type ComparativeReading, type ReadIssue, type StoredLine } from "./comparative-pdf";

/**
 * Estados básicos del ejercicio (etapa EECC E4a): situación patrimonial,
 * resultados, notas 4 y 5 y comparativo, sobre el libro ajustado.
 *
 * Libro ajustado = apertura ajustada + movimientos del libro histórico del
 * ejercicio (salvo la apertura histórica) + asiento de AXI registrado.
 *
 * Comparativo: si el ejercicio anterior está en la app (termina el día antes del
 * inicio), se calcula con el mismo motor; si no, se usan las cifras del PDF del
 * EECC presentado, leídas y confirmadas por el contador (EeccComparative). En
 * ambos casos se reexpresan con índice del cierre actual ÷ índice del cierre
 * anterior.
 */

type Tx = Prisma.TransactionClient;
export interface StmtScope { organizationId: string; clientId: string; profileId: string }
type Read = Omit<StmtScope, "profileId">;

const EDITABLE = ["OPEN", "CLOSING"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (s: string) => new Date(`${s}T00:00:00.000Z`);
const dayBefore = (d: Date) => new Date(d.getTime() - 86_400_000);
const monthOf = (isoDate: string) => isoDate.slice(0, 7);
const fmtDate = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

async function findYear(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({
        where: { id: fiscalYearId, organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, name: true, startDate: true, endDate: true, status: true, number: true },
    });
    if (!fy) throw new NotFoundError();
    return fy;
}
type Year = Awaited<ReturnType<typeof findYear>>;

async function planAccounts(tx: Tx, s: Read): Promise<StmtAccount[]> {
    const plan = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, code: true, name: true, imputable: true, eeccEspGroup: true, eeccTermClass: true, eeccErGroup: true, eeccExpenseNature: true },
    });
    return plan.map((a) => ({
        id: a.id, code: a.code, name: a.name, imputable: a.imputable,
        espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, termClass: (a.eeccTermClass as TermClass | null) ?? null,
        erGroup: (a.eeccErGroup as ErGroup | null) ?? null, expenseNature: (a.eeccExpenseNature as ExpenseNature | null) ?? null,
    }));
}

/** Saldos al cierre del libro ajustado (deudor positivo). */
async function adjustedBalances(tx: Tx, s: Read, fy: Year) {
    const keys = [openingSourceKey(fy.id, "ADJUSTED"), openingSourceKey(fy.id, "HISTORIC"), axiSourceKey(fy.id)];
    const [special, movements] = await Promise.all([
        tx.journalEntry.findMany({
            where: { organizationId: s.organizationId, clientId: s.clientId, sourceKey: { in: keys } },
            select: { sourceKey: true, lines: { select: { accountId: true, debit: true, credit: true } } },
        }),
        tx.journalEntry.findMany({
            where: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: fy.startDate, lte: fy.endDate } },
            select: { lines: { select: { accountId: true, debit: true, credit: true } } },
        }),
    ]);
    const bySource = new Map(special.map((e) => [e.sourceKey, e.lines]));
    // Sin apertura ajustada se toma la histórica: el AXI ya lo marca como bloqueo.
    const opening = bySource.get(keys[0]) ?? bySource.get(keys[1]) ?? [];
    const axi = bySource.get(keys[2]) ?? [];
    const out = new Map<string, Prisma.Decimal>();
    for (const l of [...opening, ...movements.flatMap((e) => e.lines), ...axi]) out.set(l.accountId, D(out.get(l.accountId) ?? 0).add(D(l.debit).sub(D(l.credit))));
    return [...out].map(([accountId, amount]) => ({ accountId, amount }));
}

async function indexOf(tx: Tx, month: string) {
    const r = await tx.facpceIndex.findUnique({ where: { month }, select: { value: true } });
    return r ? D(r.value) : null;
}

/** Datos del ejercicio sin el comparativo (el motor también los usa para el ejercicio anterior). */
async function baseInput(tx: Tx, s: Read, fy: Year): Promise<StmtInput> {
    const [accounts, balances, axiView, invt] = await Promise.all([
        planAccounts(tx, s),
        adjustedBalances(tx, s, fy),
        loadAxi(tx, s, fy.id),
        tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId }, select: { resultAccountId: true } }),
    ]);
    return {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts, balances,
        axi: { posted: axiView.saved?.status === "POSTED", stale: axiView.saved?.stale ?? false, recpamAccountId: axiView.recpamAccountId },
        holdingAccountIds: invt?.resultAccountId ? [invt.resultAccountId] : [],
        comparative: null,
        comparativeRequired: fy.number !== 1,
    };
}

/** Al ejercicio anterior no se le exige su propio comparativo: sólo se usan sus cifras del año. */
export const priorYearInput = (base: StmtInput): StmtInput => ({ ...base, comparativeRequired: false });

/** Las cifras cargadas del EECC anterior se usan si están confirmadas y el ejercicio no es el primero. */
export const usesStoredComparative = (record: { status: string } | null, fyNumber: number | null) =>
    record?.status === "CONFIRMED" && fyNumber !== 1;

const RECORD_SELECT = {
    source: true, sourceName: true, priorEndDate: true, status: true, lines: true, reading: true, importedAt: true, confirmedAt: true,
} as const;

/** Arma el comparativo; devuelve también lo que falta para tenerlo. */
async function comparativeFor(tx: Tx, s: Read, fy: Year) {
    const extra: StmtIssue[] = [];
    const priorEnd = dayBefore(fy.startDate);
    const [prior, record, closeIndex] = await Promise.all([
        tx.fiscalYear.findFirst({
            where: { organizationId: s.organizationId, clientId: s.clientId, endDate: priorEnd },
            select: { id: true, name: true, startDate: true, endDate: true, status: true, number: true },
        }),
        tx.eeccComparative.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId }, select: RECORD_SELECT }),
        indexOf(tx, monthOf(iso(fy.endDate))),
    ]);
    const coefficientTo = async (priorEndIso: string) => {
        const priorIndex = await indexOf(tx, monthOf(priorEndIso));
        if (!closeIndex || !priorIndex || priorIndex.isZero()) {
            extra.push({ level: "BLOCK", code: "INDEX_MISSING", message: `INFORMACIÓN FALTANTE: índice FACPCE de ${!closeIndex ? monthOf(iso(fy.endDate)) : monthOf(priorEndIso)} para reexpresar el comparativo.` });
            return null;
        }
        return closeIndex.div(priorIndex);
    };
    let figures: ComparativeFigures | null = null;
    if (prior) {
        const coefficient = await coefficientTo(iso(prior.endDate));
        const priorResult = computeStatements(priorYearInput(await baseInput(tx, s, prior)));
        if (priorResult.blocked) extra.push({ level: "BLOCK", code: "PRIOR_BLOCKED", message: `El ejercicio anterior (${prior.name}) tiene información faltante: completala para armar el comparativo.` });
        if (coefficient) figures = { ...appFigures(priorResult), source: "APP", endDate: iso(prior.endDate), coefficient };
    } else if (record && usesStoredComparative(record, fy.number)) {
        const coefficient = await coefficientTo(iso(record.priorEndDate));
        if (coefficient) figures = { ...figuresFromStored(record.lines as unknown as StoredLine[]), source: "PDF", endDate: iso(record.priorEndDate), coefficient };
    } else if (record && fy.number !== 1) {
        extra.push({ level: "BLOCK", code: "COMPARATIVE_DRAFT", message: "Las cifras del ejercicio anterior están cargadas pero sin confirmar: revisalas y confirmalas." });
    }
    return { prior, record, figures, extra };
}

function appFigures(r: StmtResult): Omit<ComparativeFigures, "source" | "endDate" | "coefficient"> {
    const rows = [...r.assets.current.rows, ...r.assets.nonCurrent.rows, ...r.liabilities.current.rows, ...r.liabilities.nonCurrent.rows];
    return {
        esp: rows.map((x) => ({ group: x.group, term: x.term, amount: x.current })),
        equity: r.equity.current,
        er: r.er.filter((x): x is typeof x & { key: ErLine } => (ER_LINES as readonly string[]).includes(x.key)).map((x) => ({ line: x.key, amount: x.current })),
        composition: r.compositionNotes.flatMap((n) => n.lines.filter((l) => l.accountId).map((l) => ({ group: n.group, term: n.term, accountId: l.accountId, label: l.label, amount: l.current }))),
        rfyt: r.rfytNote.lines.map((l) => ({ component: l.component, amount: l.current })),
    };
}

/** Vista de los estados: cálculo al día y estado del comparativo. */
export async function loadStatements(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    const input = await baseInput(tx, s, fy);
    const comp = await comparativeFor(tx, s, fy);
    const result = computeStatements({ ...input, comparative: comp.figures });
    if (comp.extra.length) {
        // El faltante de comparativo ya lo explica el aviso más preciso.
        result.issues = [...comp.extra, ...result.issues.filter((i) => i.code !== "NO_COMPARATIVE")];
        result.blocked = result.issues.some((i) => i.level === "BLOCK");
    }
    if (fy.number === null) result.issues.push({ level: "WARN", code: "NO_FY_NUMBER", message: "Falta el número de ejercicio económico (datos de la entidad): sin él se supone que no es el primero y se exige comparativo." });
    const priorEnd = iso(dayBefore(fy.startDate));
    return {
        fiscalYear: { id: fy.id, name: fy.name, number: fy.number, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status },
        editable: EDITABLE.includes(fy.status),
        comparative: {
            mode: comp.prior ? "APP" as const : fy.number === 1 ? "FIRST" as const : "PDF" as const,
            priorEndDate: priorEnd,
            priorFiscalYear: comp.prior ? { id: comp.prior.id, name: comp.prior.name } : null,
            record: comp.record ? {
                source: comp.record.source as "PDF" | "MANUAL", sourceName: comp.record.sourceName, priorEndDate: iso(comp.record.priorEndDate),
                status: comp.record.status as "DRAFT" | "CONFIRMED", lines: comp.record.lines as unknown as StoredLine[],
                reading: (comp.record.reading as unknown as { issues: ReadIssue[] } | null) ?? null,
                checks: checkStoredLines(comp.record.lines as unknown as StoredLine[]),
                importedAt: comp.record.importedAt.toISOString(), confirmedAt: comp.record.confirmedAt?.toISOString() ?? null,
            } : null,
        },
        paper: serializeStatements(result),
        erLineOptions: ER_LINES.map((key) => ({ key, label: ER_LINE_LABEL[key] })),
    };
}
export type StatementsView = Awaited<ReturnType<typeof loadStatements>>;

// ——— Comparativo desde el PDF del EECC anterior ———

async function assertComparativeEditable(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: el comparativo no se puede modificar");
    const prior = await tx.fiscalYear.findFirst({ where: { organizationId: s.organizationId, clientId: s.clientId, endDate: dayBefore(fy.startDate) }, select: { id: true } });
    if (prior) throw new ConflictError("el ejercicio anterior está en la app: el comparativo se calcula desde sus registros");
    return fy;
}

/** Guarda lo leído del PDF como borrador (reemplaza uno anterior). */
export async function importComparativePdf(tx: Tx, s: StmtScope, fiscalYearId: string, file: { name: string; sha256: string; reading: ComparativeReading }) {
    const fy = await assertComparativeEditable(tx, s, fiscalYearId);
    if (file.reading.issues.some((i) => i.level === "ERROR")) return { ok: false, issues: file.reading.issues };
    const expected = iso(dayBefore(fy.startDate));
    const issues: ReadIssue[] = [...file.reading.issues];
    if (file.reading.endDate && file.reading.endDate !== expected) {
        issues.unshift({ level: "WARN", code: "OTHER_END_DATE", message: `El PDF es al ${fmtDate(file.reading.endDate)} y el ejercicio anterior cierra el ${fmtDate(expected)}: verificá que sea el EECC correcto.` });
    }
    const lines = storedFromReading(file.reading);
    const data = {
        source: "PDF", sourceName: file.name.slice(0, 200) || "eecc.pdf", sourceSha256: file.sha256, priorEndDate: at(file.reading.endDate ?? expected),
        status: "DRAFT", lines: lines as unknown as Prisma.InputJsonValue, reading: { issues } as unknown as Prisma.InputJsonValue,
        importedAt: new Date(), importedById: s.profileId, confirmedAt: null, confirmedById: null,
    };
    await tx.eeccComparative.upsert({
        where: { fiscalYearId_organizationId: { fiscalYearId, organizationId: s.organizationId } },
        create: { ...data, organizationId: s.organizationId, clientId: s.clientId, fiscalYearId },
        update: data,
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.comparative_import", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { lines: lines.length } });
    return { ok: true, issues };
}

/** Guarda los renglones revisados (o cargados a mano); vuelve a borrador. */
export async function saveComparativeLines(tx: Tx, s: StmtScope, fiscalYearId: string, raw: unknown) {
    const fy = await assertComparativeEditable(tx, s, fiscalYearId);
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const lines = parseStoredLines(b.lines);
    if (!lines) throw new ValidationError("Renglones inválidos: cada uno necesita rótulo, importe y rubro o renglón válidos.", "lines");
    const prev = await tx.eeccComparative.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, priorEndDate: true } });
    const priorEndDate = prev?.priorEndDate ?? dayBefore(fy.startDate);
    if (prev) await tx.eeccComparative.update({ where: { id: prev.id }, data: { lines: lines as unknown as Prisma.InputJsonValue, status: "DRAFT", confirmedAt: null, confirmedById: null } });
    else await tx.eeccComparative.create({ data: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, source: "MANUAL", priorEndDate, lines: lines as unknown as Prisma.InputJsonValue, importedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.comparative_save", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { lines: lines.length } });
    return { ok: true, checks: checkStoredLines(lines) };
}

/** Confirma las cifras: sin renglones pendientes y con activo − pasivo = patrimonio neto. */
export async function confirmComparative(tx: Tx, s: StmtScope, fiscalYearId: string) {
    const fy = await assertComparativeEditable(tx, s, fiscalYearId);
    const rec = await tx.eeccComparative.findFirst({ where: { fiscalYearId, organizationId: s.organizationId }, select: { id: true, lines: true, priorEndDate: true } });
    if (!rec) throw new ConflictError("primero subí el PDF del EECC anterior o cargá sus cifras");
    const expected = iso(dayBefore(fy.startDate));
    if (iso(rec.priorEndDate) !== expected) throw new ConflictError(`las cifras son al ${fmtDate(iso(rec.priorEndDate))} y el ejercicio anterior cierra el ${fmtDate(expected)}`);
    const errors = checkStoredLines(rec.lines as unknown as StoredLine[]).filter((i) => i.level === "ERROR");
    if (errors.length) throw new ConflictError(errors.map((e) => e.message).join(" "));
    await tx.eeccComparative.update({ where: { id: rec.id }, data: { status: "CONFIRMED", confirmedAt: new Date(), confirmedById: s.profileId } });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.comparative_confirm", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}

/** Borra las cifras cargadas del ejercicio anterior. */
export async function deleteComparative(tx: Tx, s: StmtScope, fiscalYearId: string) {
    await assertComparativeEditable(tx, s, fiscalYearId);
    const { count } = await tx.eeccComparative.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId } });
    if (count === 0) throw new ConflictError("no hay cifras del ejercicio anterior cargadas");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.comparative_delete", targetType: "FiscalYear", targetId: fiscalYearId, metadata: {} });
    return { ok: true };
}
