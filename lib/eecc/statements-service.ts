import type { EntityReading } from "./entity-pdf";
import "server-only";
import type { Prisma } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { D, roundMoney, ZERO } from "../decimal";
import { openingSourceKey } from "../accounting/opening";
import type { CashFlowClass, ErGroup, EspGroup, ExpenseDestination, ExpenseFunction, ExpenseNature, ResourceType, TermClass } from "./catalog";
import { axiSourceKey, loadAxi, type AxiView } from "./axi-service";
import { loadDepreciation } from "./fixed-assets-service";
import { loadInventory } from "./inventory-service";
import { loadInvestments } from "./investments-service";
import { computeEquityStatement, eepnTotals, isEepnChoice, serializeEquityStatement, type EepnChoice, type EepnPrior, type EepnResult } from "./equity-statement";
import { cashFlowTotals, computeCashFlow, isEfeChoice, serializeCashFlow, type EfeChoice, type EfePrior, type EfeResult } from "./cash-flow";
import { computeRelatedParties, serializeRelatedParties, type RpResult } from "./related-parties";
import { NOTES_MODEL, computeNotes, isNoteKey, noteBodyInput, serializeNotes, TABLE_NOTES, type NotesResult } from "./notes";
import { ENTITY_SIZES, ENTITY_SIZE_LABEL, LEGAL_FORMS, LEGAL_FORM_LABEL, type EntitySize, type LegalForm } from "./entity";
import { JURISDICTIONS, JURISDICTION_NORMS_V1, type Jurisdiction } from "./jurisdictions-v1";
import type { StatementsPdfMeta } from "./statements-pdf";
import { loadMemoria } from "./memoria-service";
import { loadAuditReport } from "./audit-report-service";
import { loadIssuance } from "./issuance-service";
import { loadEeccData, readinessFor } from "./service";
import { annexTotals, computeAnnexes, serializeAnnexes, type AnnexPrior, type AnnexResult, type FaFiguresIn, type ModuleStatus, type StatementAmounts } from "./annexes";
import { ALL_ER_LINES, computeStatements, erLineLabel, erLinesFor, serializeStatements, type ComparativeFigures, type ErLine, type StmtAccount, type StmtInput, type StmtIssue, type StmtResult } from "./statements";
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
        select: { id: true, name: true, startDate: true, endDate: true, status: true, number: true, entitySize: true, eeccIssuedAt: true },
    });
    if (!fy) throw new NotFoundError();
    return fy;
}
type Year = Awaited<ReturnType<typeof findYear>>;

type PlanAccount = StmtAccount & { expenseFunction: ExpenseFunction | null; cashFlow: CashFlowClass | null; relatedParty: boolean; partnerId: string | null };
async function planAccounts(tx: Tx, s: Read): Promise<PlanAccount[]> {
    const plan = await tx.chartAccount.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId },
        select: { id: true, code: true, name: true, imputable: true, eeccEspGroup: true, eeccTermClass: true, eeccErGroup: true, eeccExpenseNature: true, eeccExpenseFunction: true, eeccCashFlow: true, eeccRelatedParty: true, eeccPartnerId: true, eeccResourceType: true, eeccExpenseDestination: true },
    });
    return plan.map((a) => ({
        id: a.id, code: a.code, name: a.name, imputable: a.imputable,
        espGroup: (a.eeccEspGroup as EspGroup | null) ?? null, termClass: (a.eeccTermClass as TermClass | null) ?? null,
        erGroup: (a.eeccErGroup as ErGroup | null) ?? null, expenseNature: (a.eeccExpenseNature as ExpenseNature | null) ?? null,
        expenseFunction: (a.eeccExpenseFunction as ExpenseFunction | null) ?? null,
        cashFlow: (a.eeccCashFlow as CashFlowClass | null) ?? null, relatedParty: a.eeccRelatedParty, partnerId: a.eeccPartnerId,
        resourceType: (a.eeccResourceType as ResourceType | null) ?? null, expenseDestination: (a.eeccExpenseDestination as ExpenseDestination | null) ?? null,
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
    const openingMap = new Map<string, Prisma.Decimal>();
    for (const l of opening) openingMap.set(l.accountId, D(openingMap.get(l.accountId) ?? 0).add(D(l.debit).sub(D(l.credit))));
    return { balances: [...out].map(([accountId, amount]) => ({ accountId, amount })), opening: openingMap };
}

/** Saldos al cierre del libro ajustado por cuenta del plan (libro Inventarios y Balances, E7b). */
export async function closingBalances(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    const [accounts, ledger] = await Promise.all([planAccounts(tx, s), adjustedBalances(tx, s, fy)]);
    return { fy, accounts, balances: ledger.balances };
}

async function indexOf(tx: Tx, month: string) {
    const r = await tx.facpceIndex.findUnique({ where: { month }, select: { value: true } });
    return r ? D(r.value) : null;
}

interface YearData {
    fy: Year; input: StmtInput; accounts: PlanAccount[]; opening: Map<string, Prisma.Decimal>; axi: AxiView;
    /** CENCyA 28: estado combinado o separado elegido en los datos de la entidad (null: lo decide la app). */
    esflMode: "COMBINED" | "SEPARATE" | null;
    incomeTaxExempt: boolean;
}
/** Datos del ejercicio sin el comparativo (el motor también los usa para el ejercicio anterior). */
async function yearData(tx: Tx, s: Read, fy: Year): Promise<YearData> {
    const [accounts, ledger, axiView, invt, corporate] = await Promise.all([
        planAccounts(tx, s),
        adjustedBalances(tx, s, fy),
        loadAxi(tx, s, fy.id),
        tx.eeccInvestmentRun.findFirst({ where: { fiscalYearId: fy.id, organizationId: s.organizationId }, select: { resultAccountId: true } }),
        tx.clientCorporate.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId }, select: { nonProfit: true, esflEepnMode: true, incomeTaxExempt: true } }),
    ]);
    const input: StmtInput = {
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts, balances: ledger.balances,
        axi: { posted: axiView.saved?.status === "POSTED", stale: axiView.saved?.stale ?? false, recpamAccountId: axiView.recpamAccountId },
        holdingAccountIds: invt?.resultAccountId ? [invt.resultAccountId] : [],
        comparative: null,
        comparativeRequired: fy.number !== 1,
        nonProfit: corporate?.nonProfit ?? false,
    };
    const esflMode = corporate?.esflEepnMode === "COMBINED" || corporate?.esflEepnMode === "SEPARATE" ? corporate.esflEepnMode : null;
    return { fy, input, accounts, opening: ledger.opening, axi: axiView, esflMode, incomeTaxExempt: corporate?.incomeTaxExempt ?? false };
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
            select: { id: true, name: true, startDate: true, endDate: true, status: true, number: true, entitySize: true, eeccIssuedAt: true },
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
    let priorYear: { data: YearData; result: StmtResult } | null = null;
    if (prior) {
        const coefficient = await coefficientTo(iso(prior.endDate));
        const data = await yearData(tx, s, prior);
        const priorResult = computeStatements(priorYearInput(data.input));
        priorYear = { data, result: priorResult };
        if (priorResult.blocked) extra.push({ level: "BLOCK", code: "PRIOR_BLOCKED", message: `El ejercicio anterior (${prior.name}) tiene información faltante: completala para armar el comparativo.` });
        if (coefficient) figures = { ...appFigures(priorResult), source: "APP", endDate: iso(prior.endDate), coefficient };
    } else if (record && usesStoredComparative(record, fy.number)) {
        const coefficient = await coefficientTo(iso(record.priorEndDate));
        if (coefficient) figures = { ...figuresFromStored(record.lines as unknown as StoredLine[]), source: "PDF", endDate: iso(record.priorEndDate), coefficient };
    } else if (record && fy.number !== 1) {
        extra.push({ level: "BLOCK", code: "COMPARATIVE_DRAFT", message: "Las cifras del ejercicio anterior están cargadas pero sin confirmar: revisalas y confirmalas." });
    }
    return { prior, record, figures, extra, priorYear };
}

function appFigures(r: StmtResult): Omit<ComparativeFigures, "source" | "endDate" | "coefficient"> {
    const rows = [...r.assets.current.rows, ...r.assets.nonCurrent.rows, ...r.liabilities.current.rows, ...r.liabilities.nonCurrent.rows];
    return {
        esp: rows.map((x) => ({ group: x.group, term: x.term, amount: x.current })),
        equity: r.equity.current,
        er: r.er.filter((x): x is typeof x & { key: ErLine } => (ALL_ER_LINES as readonly string[]).includes(x.key)).map((x) => ({ line: x.key, amount: x.current })),
        composition: r.compositionNotes.flatMap((n) => n.lines.filter((l) => l.accountId).map((l) => ({ group: n.group, term: n.term, accountId: l.accountId, label: l.label, amount: l.current }))),
        rfyt: r.rfytNote.lines.map((l) => ({ component: l.component, amount: l.current })),
    };
}

// ——— Evolución del patrimonio neto y anexos (E4b) ———

const statusOf = (saved: { status: string } | null | undefined): ModuleStatus => (saved ? (saved.status === "POSTED" ? "POSTED" : "PROPOSED") : "NONE");
const faFig = (f: Record<string, string>): FaFiguresIn => ({
    costStart: D(f.costStart), additions: D(f.additions), disposals: D(f.disposals), costEnd: D(f.costEnd),
    accumStart: D(f.accumStart), accumDisposals: D(f.accumDisposals), depreciation: D(f.depreciation), accumEnd: D(f.accumEnd),
    netEnd: D(f.netEnd), netStart: D(f.netStart),
});

/** Movimientos del libro histórico del ejercicio (sin la apertura), con fecha y líneas. */
async function historicEntries(tx: Tx, s: Read, fy: Year) {
    const entries = await tx.journalEntry.findMany({
        where: { organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: fy.startDate, lte: fy.endDate } },
        select: { id: true, number: true, date: true, description: true, lines: { select: { accountId: true, debit: true, credit: true } } },
        orderBy: [{ date: "asc" }, { number: "asc" }],
    });
    return entries.map((e) => ({ id: e.id, number: e.number, date: iso(e.date), description: e.description ?? "", lines: e.lines.map((l) => ({ accountId: l.accountId, amount: D(l.debit).sub(D(l.credit)) })) }));
}

async function indicesFor(tx: Tx, fy: Year) {
    const from = new Date(Date.UTC(fy.startDate.getUTCFullYear(), fy.startDate.getUTCMonth() - 1, 1));
    const rows = await tx.facpceIndex.findMany({ where: { month: { gte: iso(from).slice(0, 7), lte: monthOf(iso(fy.endDate)) } }, select: { month: true, value: true } });
    return new Map(rows.map((r) => [r.month, D(r.value)]));
}

const espAmount = (r: StmtResult, group: string) => {
    const rows = [...r.assets.current.rows, ...r.assets.nonCurrent.rows].filter((x) => x.group === group);
    return { current: rows.reduce((t, x) => t.add(x.current), ZERO), prior: rows.some((x) => x.prior !== null) ? rows.reduce((t, x) => t.add(x.prior ?? ZERO), ZERO) : null };
};
const erAmount = (r: StmtResult, key: string) => {
    const row = r.er.find((x) => x.key === key);
    // Un renglón que no se expone (sin importe) vale cero; con comparativo, también en el anterior.
    return { current: row?.current ?? ZERO, prior: row?.prior ?? (r.comparative ? ZERO : null) };
};
const erSum = (r: StmtResult, keys: string[]) => {
    const xs = keys.map((k) => erAmount(r, k));
    return { current: xs.reduce((t, x) => t.add(x.current), ZERO), prior: xs.some((x) => x.prior === null) ? null : xs.reduce((t, x) => t.add(x.prior!), ZERO) };
};

interface Extras { eepn: EepnResult; annexes: AnnexResult; cashFlow: EfeResult; relatedParties: RpResult; notes: NotesResult }
/** Reexpresión del comparativo (índice del cierre actual ÷ del anterior); null sin comparativo. */
interface PriorScale { hasPrior: boolean; coefficient: Prisma.Decimal | null }
interface PriorExtras {
    eepn: EepnPrior | null; annexes: AnnexPrior | null; cashFlow: EfePrior | null;
    /** Ejercicio anterior en la app con su EEPN, sus anexos o su EFE bloqueados: el comparativo no es confiable. */
    blocked?: { name: string; eepn: boolean; annexes: boolean; cashFlow: boolean };
}

/**
 * Control X4. Para el comparativo se admite el redondeo de la reexpresión que
 * el ESP ya imputó al patrimonio neto anterior (equity.priorRounding) más un centavo.
 */
export function x4Control(label: string, a: Prisma.Decimal, b: Prisma.Decimal, tolerance: Prisma.Decimal = ZERO) {
    const difference = a.sub(b);
    return { code: "X4", label, ok: difference.abs().lte(tolerance), difference, detail: `${a.toFixed(2)} vs ${b.toFixed(2)}` };
}

/** Marca el EEPN o los anexos como bloqueados cuando los del ejercicio anterior lo están. */
export function markPriorBlocked(target: { issues: { level: "BLOCK" | "WARN"; code: string; message: string }[]; blocked: boolean }, name: string, what: string) {
    target.issues.push({ level: "BLOCK", code: "PRIOR_BLOCKED", message: `${what} del ejercicio anterior (${name}) tiene información faltante: completala para armar el comparativo.` });
    target.blocked = true;
}

/** EEPN y anexos de un ejercicio, dado el comparativo (ya reexpresado). */
async function extrasFor(tx: Tx, s: Read, data: YearData, result: StmtResult, prior: PriorExtras, scale: PriorScale): Promise<Extras> {
    const { fy, accounts } = data;
    const [entries, indices, choices, fa, inv, invt, partners, loans, contributions, capitalEvents, noteTexts] = await Promise.all([
        historicEntries(tx, s, fy),
        indicesFor(tx, fy),
        tx.eeccEntryClass.findMany({ where: { fiscalYearId: fy.id, organizationId: s.organizationId, purpose: { in: ["EEPN", "EFE"] } }, select: { journalEntryId: true, purpose: true, category: true } }),
        loadDepreciation(tx, s, fy.id),
        loadInventory(tx, s, fy.id),
        loadInvestments(tx, s, fy.id),
        tx.clientPartner.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, fullName: true, cuit: true, relatedParty: true } }),
        tx.clientPartnerLoan.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId, date: { gte: fy.startDate, lte: fy.endDate } }, select: { partnerId: true, date: true, amount: true, direction: true } }),
        tx.clientContribution.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId, integratedOn: { gte: fy.startDate, lte: fy.endDate } }, select: { partnerId: true, integratedOn: true, amount: true, agreementOn: true, conversionTerms: true }, orderBy: { integratedOn: "asc" } }),
        tx.clientCapitalEvent.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId, date: { lte: fy.endDate } }, select: { kind: true, date: true, shareClass: true, quantity: true, nominalValue: true, subscribedAmount: true, paidInAmount: true }, orderBy: { date: "asc" } }),
        tx.eeccNoteText.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId: fy.id }, select: { noteKey: true, templateVersion: true, body: true } }),
    ]);
    const choiceMap = new Map<string, EepnChoice>();
    const efeChoices = new Map<string, EfeChoice>();
    for (const c of choices) {
        if (c.purpose === "EEPN" && isEepnChoice(c.category)) choiceMap.set(c.journalEntryId, c.category);
        if (c.purpose === "EFE" && isEfeChoice(c.category)) efeChoices.set(c.journalEntryId, c.category);
    }

    const eepn = computeEquityStatement({
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts,
        openingAdjusted: data.opening,
        closing: new Map(data.input.balances.map((b) => [b.accountId, b.amount])),
        result: result.result.current,
        indices,
        entries,
        choices: choiceMap,
        axiPosted: data.input.axi.posted && !data.input.axi.stale,
        prior: prior.eepn,
        esfl: data.input.nonProfit ? { mode: data.esflMode } : null,
    });
    // X4: patrimonio neto al cierre del EEPN = patrimonio neto del ESP (y lo mismo para el comparativo).
    const closingRow = eepn.rows[eepn.rows.length - 1];
    eepn.controls.unshift(x4Control("Patrimonio neto al cierre del EEPN = patrimonio neto del estado de situación patrimonial", closingRow.total, result.equity.current));
    if (closingRow.prior !== null && result.equity.prior !== null) {
        eepn.controls.splice(1, 0, x4Control("Patrimonio neto al cierre anterior del EEPN = patrimonio neto comparativo del ESP", closingRow.prior, result.equity.prior,
            result.equity.priorRounding.abs().add(D("0.01"))));
    }
    if (prior.blocked?.eepn) markPriorBlocked(eepn, prior.blocked.name, "El estado de evolución del patrimonio neto");
    eepn.blocked = eepn.blocked || eepn.controls.some((c) => !c.ok);

    // Anexo VI: costo reexpresado de cada cuenta de inversiones (antes de la valuación al cierre, que se registra al cierre con coeficiente 1).
    const valuation = invt.saved?.status === "POSTED"
        ? await tx.journalEntry.findFirst({ where: { organizationId: s.organizationId, investmentRun: { fiscalYearId: fy.id } }, select: { lines: { select: { accountId: true, debit: true, credit: true } } } })
        : null;
    const restatedCost = new Map<string, Prisma.Decimal | null>();
    for (const r of data.axi.current.rows) {
        if (r.espGroup !== "INVESTMENTS") continue;
        if (r.treatment === "MONETARY") { restatedCost.set(r.accountId, D(r.restated)); continue; }
        const full = r.months.reduce((t, m) => t.add(D(m.restated)), D(r.openingRestated));
        const val = (valuation?.lines ?? []).filter((l) => l.accountId === r.accountId).reduce((t, l) => t.add(D(l.debit).sub(D(l.credit))), ZERO);
        restatedCost.set(r.accountId, data.input.axi.posted ? roundMoney(full.sub(val)) : null);
    }
    const openingStock = data.axi.current.rows.filter((r) => r.espGroup === "INVENTORIES").reduce((t, r) => t.add(D(r.openingRestated)), ZERO);
    const statements: StatementAmounts = {
        esp: { FIXED_ASSETS: espAmount(result, "FIXED_ASSETS"), INTANGIBLES: espAmount(result, "INTANGIBLES"), INVENTORIES: espAmount(result, "INVENTORIES"), INVESTMENTS: espAmount(result, "INVESTMENTS") },
        er: { COST: erAmount(result, "COST"), SELLING: erAmount(result, "SELLING"), ADMIN: erAmount(result, "ADMIN") },
        ...(result.model === "ESFL" ? {
            esfl: {
                ordinary: erSum(result, ["ORD_GENERAL", "ORD_SPECIFIC", "ORD_SUNDRY"]), depreciation: erAmount(result, "DEPRECIATION"),
                resources: { GENERAL: erAmount(result, "RES_GENERAL"), SPECIFIC: erAmount(result, "RES_SPECIFIC"), SUNDRY: erAmount(result, "RES_SUNDRY"), SUBSIDY: erAmount(result, "RES_SUBSIDY") },
            },
        } : {}),
    };
    const annexes = computeAnnexes({
        accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, espGroup: a.espGroup, erGroup: a.erGroup, expenseFunction: a.expenseFunction, expenseNature: a.expenseNature, resourceType: a.resourceType })),
        balances: new Map(data.input.balances.map((b) => [b.accountId, b.amount])),
        nonProfit: result.model === "ESFL",
        fixedAssets: {
            status: statusOf(fa.saved), stale: fa.saved?.stale ?? false,
            rows: (fa.saved?.paper.rows ?? []).map((r) => ({ annex: r.annex as "I" | "II", category: r.category, figures: r.restated ? faFig(r.restated) : null })),
        },
        inventory: { status: statusOf(inv.saved), stale: inv.saved?.stale ?? false, cmvAccountId: inv.cmvAccountId, openingRestated: roundMoney(openingStock) },
        investments: {
            status: statusOf(invt.saved), stale: invt.saved?.stale ?? false, restatedCost,
            items: invt.items.map((i) => ({
                accountId: i.accountId, description: i.description, kindLabel: i.kindLabel, currency: i.currency,
                quantity: D(i.quantity), unitPrice: D(i.unitPrice), exchangeRate: i.exchangeRate ? D(i.exchangeRate) : null,
                maturityDate: i.maturityDate ? String(i.maturityDate).slice(0, 10) : null, value: D(i.value),
            })),
        },
        statements,
        prior: prior.annexes,
    });
    if (prior.blocked?.annexes) markPriorBlocked(annexes, prior.blocked.name, "Los anexos");

    // Estado de flujo de efectivo (método directo; sintético para entes pequeños).
    const cashIds = new Set(accounts.filter((a) => a.cashFlow === "CASH" || a.cashFlow === "CASH_EQUIVALENT").map((a) => a.id));
    const pick = (m: Iterable<readonly [string, Prisma.Decimal]>) => new Map([...m].filter(([id]) => cashIds.has(id)));
    const cashFlow = computeCashFlow({
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, espGroup: a.espGroup, erGroup: a.erGroup, expenseNature: a.expenseNature, cashFlow: a.cashFlow, relatedParty: a.relatedParty })),
        openingCash: pick(data.opening),
        closingCash: pick(data.input.balances.map((b) => [b.accountId, b.amount] as const)),
        indices, entries, choices: efeChoices,
        synthetic: fy.entitySize === "SMALL",
        // Caja y bancos del ESP más los equivalentes de efectivo clasificados en otro rubro.
        espCash: espAmount(result, "CASH_BANKS").current.add(data.input.balances
            .filter((x) => accounts.find((a) => a.id === x.accountId && a.cashFlow === "CASH_EQUIVALENT" && a.espGroup !== "CASH_BANKS"))
            .reduce((t, x) => t.add(x.amount), ZERO)),
        prior: prior.cashFlow,
    });
    if (!cashIds.size && !espAmount(result, "CASH_BANKS").current.isZero()) {
        cashFlow.issues.push({ level: "BLOCK", code: "EFE_NO_CASH", message: "Ninguna cuenta está clasificada como efectivo: completá la clasificación del flujo de efectivo de las cuentas de caja y bancos en el plan." });
    }
    if (prior.blocked?.cashFlow) markPriorBlocked(cashFlow, prior.blocked.name, "El estado de flujo de efectivo");
    cashFlow.blocked = cashFlow.blocked || cashFlow.issues.some((i) => i.level === "BLOCK");

    // Anexo V: partes relacionadas por persona (control X11).
    const relatedParties = computeRelatedParties({
        fiscalYear: { startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, espGroup: a.espGroup, relatedParty: a.relatedParty, partnerId: a.partnerId })),
        partners,
        closing: new Map(data.input.balances.map((b) => [b.accountId, b.amount])),
        opening: data.opening,
        priorCoefficient: scale.coefficient,
        hasPrior: scale.hasPrior,
        indices, entries,
        loans: loans.map((l) => ({ partnerId: l.partnerId, date: iso(l.date), amount: D(l.amount), direction: l.direction === "GRANTED" ? "GRANTED" as const : "RECEIVED" as const })),
        contributions: contributions.map((c) => ({ partnerId: c.partnerId, date: iso(c.integratedOn), amount: D(c.amount) })),
    });
    // Notas (modelo MOD-B-01 con las cifras del ejercicio y los textos ajustados).
    const eepnClose = eepn.rows[eepn.rows.length - 1];
    const rowTotal = (key: string, col?: keyof typeof eepnClose.cells) => {
        const r = eepn.rows.find((x) => x.key === key);
        return r ? (col ? r.cells[col] : r.total) : ZERO;
    };
    const partnerName = new Map(partners.map((p) => [p.id, p.fullName]));
    const notes = computeNotes({
        fiscalYear: { number: fy.number, startDate: iso(fy.startDate), endDate: iso(fy.endDate), entitySize: (ENTITY_SIZES as readonly string[]).includes(fy.entitySize ?? "") ? fy.entitySize as EntitySize : null },
        indices,
        groups: new Set([...result.assets.current.rows, ...result.assets.nonCurrent.rows, ...result.liabilities.current.rows, ...result.liabilities.nonCurrent.rows].filter((r) => !r.current.isZero()).map((r) => r.group)),
        totals: { currentAssets: result.assets.current.total, currentLiabilities: result.liabilities.current.total, equity: result.equity.current, result: result.result.current },
        comparativeCoefficient: scale.coefficient,
        efeSynthetic: cashFlow.synthetic,
        equityClosing: { capital: eepnClose.cells.CAPITAL, contributions: eepnClose.cells.CONTRIBUTIONS.add(eepnClose.cells.CONTRIBUTIONS_ADJ), retained: eepnClose.cells.RETAINED },
        equityMoves: { legalReserve: rowTotal("LEGAL_RESERVE", "LEGAL_RESERVE"), openingModified: rowTotal("AREA") },
        relatedParties: relatedParties.persons.map((p) => ({ fullName: p.fullName, cuit: p.cuit, receivables: p.receivables, payables: p.payables })),
        contributions: contributions.map((c) => ({ partner: partnerName.get(c.partnerId) ?? "un socio", integratedOn: iso(c.integratedOn), amount: D(c.amount), agreementOn: c.agreementOn ? iso(c.agreementOn) : null, conversionTerms: c.conversionTerms })),
        capitalEvents: capitalEvents.map((e) => ({ kind: e.kind, date: iso(e.date), shareClass: e.shareClass, quantity: D(e.quantity), nominalValue: D(e.nominalValue), subscribedAmount: D(e.subscribedAmount), paidInAmount: D(e.paidInAmount) })),
        texts: noteTexts,
        esfl: data.input.nonProfit ? { incomeTaxExempt: data.incomeTaxExempt } : null,
    });
    return { eepn, annexes, cashFlow, relatedParties, notes };
}

/** Comparativo del EEPN y de los anexos: del ejercicio anterior en la app, o sólo los totales del PDF. */
async function priorExtras(tx: Tx, s: Read, comp: Awaited<ReturnType<typeof comparativeFor>>, result: StmtResult): Promise<PriorExtras> {
    const coefficient = comp.figures?.coefficient ?? null;
    if (!coefficient) return { eepn: null, annexes: null, cashFlow: null };
    if (comp.priorYear) {
        const p = await extrasFor(tx, s, comp.priorYear.data, comp.priorYear.result, { eepn: null, annexes: null, cashFlow: null }, { hasPrior: false, coefficient: null });
        const k = (d: Prisma.Decimal) => roundMoney(d.mul(coefficient));
        const rows = Object.fromEntries(Object.entries(eepnTotals(p.eepn)).map(([key, v]) => [key, k(v as Prisma.Decimal)]));
        const t = annexTotals(p.annexes);
        return {
            blocked: { name: comp.priorYear.data.fy.name, eepn: p.eepn.blocked, annexes: p.annexes.blocked, cashFlow: p.cashFlow.blocked },
            eepn: { breakdown: true, rows },
            cashFlow: { breakdown: true, rows: Object.fromEntries(Object.entries(cashFlowTotals(p.cashFlow)).map(([key, v]) => [key, k(v as Prisma.Decimal)])) },
            annexes: {
                breakdown: true,
                annex3: Object.fromEntries(Object.entries(t.annex3).map(([key, v]) => [key, k(v as Prisma.Decimal)])),
                annex4: Object.fromEntries(Object.entries(t.annex4).map(([key, v]) => [key, k(v as Prisma.Decimal)])),
            },
        };
    }
    // PDF: sólo el resultado y el patrimonio al cierre anterior (ya reexpresados por el motor de estados).
    const rows: EepnPrior["rows"] = {};
    if (result.equity.prior !== null) rows.CLOSING = result.equity.prior;
    if (result.result.prior !== null) rows.RESULT = result.result.prior;
    // Del EFE anterior en PDF sólo se conoce el efectivo al cierre (= caja y bancos comparativo del ESP).
    const cash = espAmount(result, "CASH_BANKS").prior;
    return { eepn: { breakdown: false, rows }, annexes: { breakdown: false }, cashFlow: { breakdown: false, rows: cash !== null ? { CLOSING: cash } : {} } };
}

/** Elige el renglón del EEPN (o el concepto del EFE) de un movimiento que no se deduce de las cuentas. */
export async function classifyEntry(tx: Tx, s: StmtScope, fiscalYearId: string, raw: unknown) {
    const fy = await findYear(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: no se puede modificar");
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const purpose = b.purpose === undefined ? "EEPN" : b.purpose;
    if (purpose !== "EEPN" && purpose !== "EFE") throw new ValidationError("Estado inválido.", "purpose");
    const entryId = typeof b.entryId === "string" ? b.entryId : "";
    const category = b.category === null ? null : b.category;
    if (!entryId) throw new ValidationError("Falta el asiento.", "entryId");
    if (category !== null && purpose === "EEPN" && !isEepnChoice(category)) throw new ValidationError("Renglón del estado de evolución del patrimonio neto inválido.", "category");
    if (category !== null && purpose === "EFE" && !isEfeChoice(category)) throw new ValidationError("Concepto del estado de flujo de efectivo inválido.", "category");
    const entry = await tx.journalEntry.findFirst({
        where: { id: entryId, organizationId: s.organizationId, clientId: s.clientId, ledger: "HISTORIC", date: { gte: fy.startDate, lte: fy.endDate } },
        select: { id: true },
    });
    if (!entry) throw new NotFoundError();
    const where = { fiscalYearId_purpose_journalEntryId: { fiscalYearId, purpose, journalEntryId: entryId } };
    if (category === null) await tx.eeccEntryClass.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId, purpose, journalEntryId: entryId } });
    else await tx.eeccEntryClass.upsert({
        where,
        create: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, journalEntryId: entryId, purpose, category: category as string, updatedById: s.profileId },
        update: { category: category as string, updatedById: s.profileId },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.entry_class", targetType: "JournalEntry", targetId: entryId, metadata: { purpose, category: (category as string | null) ?? "NONE" } });
    return { ok: true };
}

/** Ajusta el texto de una nota para el ejercicio ({ noteKey, body }); body null vuelve al modelo. */
export async function saveNoteText(tx: Tx, s: StmtScope, fiscalYearId: string, raw: unknown) {
    const fy = await findYear(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: no se puede modificar");
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    if (!isNoteKey(b.noteKey) || TABLE_NOTES.includes(b.noteKey)) throw new ValidationError("Nota inválida.", "noteKey");
    const body = noteBodyInput(b.body);
    if (!body.ok) throw new ValidationError(body.error, "body");
    const noteKey = b.noteKey;
    if (body.value === null) await tx.eeccNoteText.deleteMany({ where: { fiscalYearId, organizationId: s.organizationId, noteKey } });
    else await tx.eeccNoteText.upsert({
        where: { fiscalYearId_noteKey: { fiscalYearId, noteKey } },
        create: { organizationId: s.organizationId, clientId: s.clientId, fiscalYearId, noteKey, templateVersion: NOTES_MODEL.version, body: body.value, updatedById: s.profileId },
        update: { templateVersion: NOTES_MODEL.version, body: body.value, updatedById: s.profileId },
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.note_text", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { noteKey, restored: body.value === null } });
    return { ok: true };
}

/** Vista de los estados: cálculo al día y estado del comparativo. */
export async function loadStatements(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    const data = await yearData(tx, s, fy);
    const comp = await comparativeFor(tx, s, fy);
    const result = computeStatements({ ...data.input, comparative: comp.figures });
    if (comp.extra.length) {
        // El faltante de comparativo ya lo explica el aviso más preciso.
        result.issues = [...comp.extra, ...result.issues.filter((i) => i.code !== "NO_COMPARATIVE")];
        result.blocked = result.issues.some((i) => i.level === "BLOCK");
    }
    if (fy.number === null) result.issues.push({ level: "WARN", code: "NO_FY_NUMBER", message: "Falta el número de ejercicio económico (datos de la entidad): sin él se supone que no es el primero y se exige comparativo." });
    const priorEnd = iso(dayBefore(fy.startDate));
    const extras = await extrasFor(tx, s, data, result, await priorExtras(tx, s, comp, result), { hasPrior: fy.number !== 1, coefficient: comp.figures?.coefficient ?? null });
    const papers = {
        paper: serializeStatements(result),
        equity: serializeEquityStatement(extras.eepn),
        annexes: serializeAnnexes(extras.annexes),
        cashFlow: serializeCashFlow(extras.cashFlow),
        relatedParties: serializeRelatedParties(extras.relatedParties),
        notes: serializeNotes(extras.notes),
    };
    const memoria = await loadMemoria(tx, s, {
        ...papers,
        fiscalYear: { id: fy.id, number: fy.number, startDate: iso(fy.startDate), endDate: iso(fy.endDate) },
        priorFiscalYearId: comp.prior?.id ?? null,
    });
    const auditReport = await loadAuditReport(tx, s, { ...papers, fiscalYear: { id: fy.id, startDate: iso(fy.startDate), endDate: iso(fy.endDate) }, memoria });
    const missingData = await readinessFor(tx, await loadEeccData(tx, s.organizationId, s.clientId), s.organizationId, s.clientId, fy.id);
    const issuance = await loadIssuance(tx, s, { ...papers, fiscalYear: { id: fy.id }, memoria, auditReport, missingData });
    return {
        fiscalYear: { id: fy.id, name: fy.name, number: fy.number, startDate: iso(fy.startDate), endDate: iso(fy.endDate), status: fy.status, issued: !!fy.eeccIssuedAt },
        // Con una emisión vigente los papeles no se tocan: primero se anula (E5d).
        editable: EDITABLE.includes(fy.status) && !fy.eeccIssuedAt,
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
        ...papers,
        memoria,
        auditReport,
        issuance,
        erLineOptions: erLinesFor(data.input.nonProfit ?? false).map((key) => ({ key, label: erLineLabel(key, data.input.nonProfit ?? false) })),
    };
}
export type StatementsView = Awaited<ReturnType<typeof loadStatements>>;

/**
 * Datos de la entidad, firmantes y capital para el PDF (E5a). Sólo lee: lo que no
 * está cargado queda en null y el PDF lo marca como INFORMACIÓN FALTANTE.
 */
export async function loadPdfMeta(tx: Tx, s: Read, view: StatementsView): Promise<StatementsPdfMeta> {
    const fy = view.fiscalYear;
    const [client, corp, officer, year, capital, prior] = await Promise.all([
        tx.client.findFirst({ where: { id: s.clientId, organizationId: s.organizationId }, select: { name: true, cuit: true } }),
        tx.clientCorporate.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId } }),
        tx.clientOfficer.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId, signsStatements: true }, orderBy: { fullName: "asc" }, select: { fullName: true, position: true, cuit: true } }),
        tx.fiscalYear.findFirst({ where: { id: fy.id, organizationId: s.organizationId, clientId: s.clientId }, select: { auditorId: true, entitySize: true } }),
        tx.clientCapitalEvent.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId }, orderBy: { date: "asc" } }),
        view.comparative.priorFiscalYear
            ? tx.fiscalYear.findFirst({ where: { id: view.comparative.priorFiscalYear.id, organizationId: s.organizationId, clientId: s.clientId }, select: { number: true, startDate: true, endDate: true } })
            : Promise.resolve(null),
    ]);
    if (!client || !year) throw new NotFoundError();
    const auditor = year.auditorId
        ? await tx.studioAuditor.findFirst({ where: { id: year.auditorId, organizationId: s.organizationId }, select: { fullName: true, title: true, registration: true, cuit: true } })
        : null;
    const norm = corp?.jurisdiction && (JURISDICTIONS as readonly string[]).includes(corp.jurisdiction) ? JURISDICTION_NORMS_V1[corp.jurisdiction as Jurisdiction] : null;
    const entitySize = year.entitySize && (ENTITY_SIZES as readonly string[]).includes(year.entitySize) ? ENTITY_SIZE_LABEL[year.entitySize as EntitySize] : null;
    const comparative = view.paper.comparative
        ? prior
            ? { number: prior.number, startDate: iso(prior.startDate), endDate: iso(prior.endDate) }
            : { number: fy.number && fy.number > 1 ? fy.number - 1 : null, startDate: null, endDate: view.paper.comparative.endDate }
        : null;
    return {
        entity: {
            name: corp?.legalName?.trim() || client.name,
            cuit: client.cuit,
            legalFormLabel: corp?.legalForm && (LEGAL_FORMS as readonly string[]).includes(corp.legalForm) ? LEGAL_FORM_LABEL[corp.legalForm as LegalForm] : null,
            address: corp?.legalAddress ?? null, locality: corp?.legalLocality ?? null, province: corp?.legalProvince ?? null,
            mainActivity: corp?.mainActivity ?? null, duration: corp?.duration ?? null,
            statuteRegisteredOn: corp?.statuteRegisteredOn ? iso(corp.statuteRegisteredOn) : null,
            noAmendments: corp?.noAmendments ?? false,
            lastAmendmentOn: corp?.lastAmendmentOn ? iso(corp.lastAmendmentOn) : null, lastAmendmentReference: corp?.lastAmendmentReference ?? null,
            registryReference: corp?.registryReference ?? null, registryCorrelative: corp?.registryCorrelative ?? null, controlBody: corp?.controlBody ?? null,
            entitySizeLabel: entitySize,
            standard: norm?.adoptedStandard ?? null,
            adoptionResolution: norm?.adoptionResolution ?? null,
        },
        fiscalYear: { number: fy.number, startDate: fy.startDate, endDate: fy.endDate },
        comparative,
        officer,
        auditor,
        // La fecha del informe registrada (vigente) se propaga a todas las leyendas de firma.
        reportDate: view.auditReport.reportDate,
        capitalEvents: capital.map((e) => ({ kind: e.kind, date: iso(e.date), shareClass: e.shareClass, quantity: e.quantity.toString(), nominalValue: e.nominalValue.toString(), subscribedAmount: e.subscribedAmount.toString(), paidInAmount: e.paidInAmount.toString() })),
    };
}

// ——— Comparativo desde el PDF del EECC anterior ———

async function assertComparativeEditable(tx: Tx, s: Read, fiscalYearId: string) {
    const fy = await findYear(tx, s, fiscalYearId);
    if (!EDITABLE.includes(fy.status)) throw new ConflictError("el ejercicio ya está cerrado o emitido: el comparativo no se puede modificar");
    const prior = await tx.fiscalYear.findFirst({ where: { organizationId: s.organizationId, clientId: s.clientId, endDate: dayBefore(fy.startDate) }, select: { id: true } });
    if (prior) throw new ConflictError("el ejercicio anterior está en la app: el comparativo se calcula desde sus registros");
    return fy;
}

/** Guarda lo leído del PDF como borrador (reemplaza uno anterior). */
export async function importComparativePdf(tx: Tx, s: StmtScope, fiscalYearId: string, file: { name: string; sha256: string; reading: ComparativeReading; entity?: EntityReading }) {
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
        status: "DRAFT", lines: lines as unknown as Prisma.InputJsonValue, reading: { issues, ...(file.entity ? { entity: file.entity } : {}) } as unknown as Prisma.InputJsonValue,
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
