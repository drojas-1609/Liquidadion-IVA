import "server-only";
import type { Prisma } from "@prisma/client";
import { D, sum } from "../decimal";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { computeLiquidation } from "../liquidation-calc";
import { loadPeriodLiquidationInput } from "../liquidation-totals";
import { ACCOUNT_ROLE_LABEL, type AccountRole } from "./chart-models";
import { idcbComputablePercent, type MipymeCategory } from "./profile";
import { EECC_ENTRY_KINDS, JOURNAL_KIND_LABEL, buildIibbEntry, buildVatEntry, type DraftEntry, type JournalKind } from "./journal";

type Tx = Prisma.TransactionClient;
export interface JournalScope { organizationId: string; clientId: string; profileId: string }

/** Falta una cuenta del plan para un rol, o la cuenta elegida no sirve. */
export class JournalAccountError extends Error {
    constructor(message: string, readonly field: string) { super(message); }
}

/** Estados en los que el ejercicio ya no admite asientos: se cerró (y existe el siguiente) o se emitieron los EECC. */
export const LOCKED_FY_STATUSES = ["CLOSED", "ISSUED"] as const;
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Ejercicio que contiene la fecha (o null si no hay ejercicio cargado para ella). */
export async function fiscalYearAt(tx: Tx, scope: { organizationId: string; clientId: string }, date: Date) {
    return tx.fiscalYear.findFirst({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, startDate: { lte: date }, endDate: { gte: date } },
        select: { id: true, name: true, status: true, eeccIssuedAt: true },
    });
}

/** Rechaza grabar, cambiar o borrar asientos con fecha dentro de un ejercicio cerrado. */
export async function assertDateOpen(tx: Tx, scope: { organizationId: string; clientId: string }, date: Date) {
    const fy = await fiscalYearAt(tx, scope, date);
    if (fy && (LOCKED_FY_STATUSES as readonly string[]).includes(fy.status)) {
        throw new ConflictError(`el ${dmy(isoDate(date))} pertenece al ejercicio «${fy.name}», que está cerrado: no admite asientos nuevos ni cambios`);
    }
    // EECC emitidos (E5d): bloquea aunque el cierre contable siga abierto.
    if (fy?.eeccIssuedAt) {
        throw new ConflictError(`el ${dmy(isoDate(date))} pertenece al ejercicio «${fy.name}», cuyos EECC están emitidos: para registrar cambios, anulá la emisión con el motivo`);
    }
    return fy;
}

/** Asigna a cada línea la cuenta del plan del cliente (por rol o por id). */
export async function resolveLines(tx: Tx, scope: JournalScope, draft: DraftEntry, labels?:Map<string,string>) {
    const roles = [...new Set(draft.lines.flatMap((l) => (l.role ? [l.role] : [])))];
    const ids = [...new Set(draft.lines.flatMap((l) => (l.accountId ? [l.accountId] : [])))];
    const accounts = await tx.chartAccount.findMany({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, OR: [{ role: { in: roles } }, { id: { in: ids } }] },
        select: { id: true, code:true, role: true, active: true, imputable: true, name: true },
    });
    const byRole = new Map(accounts.filter((a) => a.role).map((a) => [a.role as string, a]));
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return draft.lines.map((l, i) => {
        const acc = l.role ? byRole.get(l.role) : byId.get(l.accountId as string);
        if (!acc) {
            if (l.role) throw new JournalAccountError(`El plan de cuentas no tiene asignado el uso «${ACCOUNT_ROLE_LABEL[l.role as AccountRole]}». Asignalo en Plan de cuentas.`, "role");
            throw new JournalAccountError("La cuenta elegida no pertenece al plan del cliente.", "paymentAccountId");
        }
        if (!acc.active || !acc.imputable) throw new JournalAccountError(`La cuenta «${acc.name}» está inactiva o no es imputable.`, l.role ? "role" : "paymentAccountId");
        labels?.set(acc.id,acc.code+" · "+acc.name);
        return { organizationId: scope.organizationId, accountId: acc.id, position: i + 1, debit: l.debit, credit: l.credit, memo: l.memo, counterpartyId: l.counterpartyId ?? null };
    });
}

/**
 * Graba el asiento. Con `sourceKey` (asiento automático) reemplaza el anterior
 * de la misma fuente conservando su número; si no, toma el número siguiente.
 */
export async function saveJournalEntry(tx: Tx, scope: JournalScope, draft: DraftEntry, opts: { periodId: string | null; sourceKey: string | null; ledger?: "HISTORIC" | "ADJUSTED"; fiscalYearId?: string | null }) {
    await assertDateOpen(tx, scope, new Date(`${draft.date}T00:00:00.000Z`));
    const lines = await resolveLines(tx, scope, draft);
    const header = {
        date: new Date(`${draft.date}T00:00:00.000Z`), kind: draft.kind, description: draft.description, periodId: opts.periodId, updatedById: scope.profileId,
        ...(opts.ledger ? { ledger: opts.ledger } : {}), ...(opts.fiscalYearId !== undefined ? { fiscalYearId: opts.fiscalYearId } : {}),
    };
    const existing = opts.sourceKey
        ? await tx.journalEntry.findUnique({ where: { clientId_sourceKey: { clientId: scope.clientId, sourceKey: opts.sourceKey } }, select: { id: true, number: true, organizationId: true } })
        : null;
    if (existing && existing.organizationId === scope.organizationId) {
        const prev = await tx.journalEntry.findUnique({ where: { id: existing.id }, select: { date: true } });
        if (prev) await assertDateOpen(tx, scope, prev.date);
        if(await tx.paymentReceipt.count({where:{organizationId:scope.organizationId,clientId:scope.clientId,obligationId:existing.id}}))
            throw new JournalAccountError("El asiento ya tiene pagos vinculados. Revisá los comprobantes antes de reemplazarlo.","periodId");
        await tx.journalLine.deleteMany({ where: { entryId: existing.id } });
        await tx.journalEntry.update({ where: { id: existing.id }, data: header });
        await tx.journalLine.createMany({ data: lines.map((l) => ({ ...l, entryId: existing.id })) });
        return { id: existing.id, number: existing.number, replaced: true };
    }
    const last = await tx.journalEntry.aggregate({ where: { clientId: scope.clientId, organizationId: scope.organizationId }, _max: { number: true } });
    const number = (last._max.number ?? 0) + 1;
    const created = await tx.journalEntry.create({
        data: { ...header, organizationId: scope.organizationId, clientId: scope.clientId, number, sourceKey: opts.sourceKey, createdById: scope.profileId },
        select: { id: true },
    });
    await tx.journalLine.createMany({ data: lines.map((l) => ({ ...l, entryId: created.id })) });
    return { id: created.id, number, replaced: false };
}

/** Porcentaje computable del impuesto a los débitos y créditos según el certificado MiPyME a la fecha del pago. */
export async function clientIdcbPercent(tx: Tx, scope: { organizationId: string; clientId: string }, date: string) {
    const client = await tx.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { mipymeCategory: true, mipymeManufacturing: true, mipymeValidUntil: true } });
    if (!client) throw new NotFoundError();
    return idcbComputablePercent({
        mipymeCategory: client.mipymeCategory as MipymeCategory | null,
        mipymeManufacturing: client.mipymeManufacturing,
        mipymeValidUntil: client.mipymeValidUntil ? client.mipymeValidUntil.toISOString().slice(0, 10) : null,
    }, date).percent;
}

/** Asiento automático del período (IVA o IIBB) a partir de la liquidación vigente. */
export async function buildPeriodEntry(tx: Tx, scope: { organizationId: string; periodId: string }, kind: Extract<JournalKind, "VAT_POSITION" | "IIBB_POSITION">, period: { month: number; year: number }): Promise<DraftEntry | null> {
    const input = await loadPeriodLiquidationInput(tx, scope);
    if (!input) return null;
    const liq = computeLiquidation(input);
    if (kind === "VAT_POSITION") return buildVatEntry(liq.iva, period.month, period.year);
    if (liq.iibb.pending) return null;
    // SIRTAC por separado, con el mismo filtro de jurisdicción que la liquidación.
    const jur = input.client.iibbJurisdiction ?? null;
    const sirtac = sum(input.taxRecords.filter((t) => t.type === "SIRTAC" && (jur === null || t.jurisdictionCode == null || t.jurisdictionCode === jur)).map((t) => t.amount));
    // DDJJ presentada: el asiento se registra sobre lo presentado (la diferencia
    // con el cálculo queda en la observación de la posición).
    const pos = await tx.periodIibbPosition.findFirst({
        where: { periodId: scope.periodId, organizationId: scope.organizationId },
        select: { filedTaxAmount: true, filedDeductionsAmount: true, filedBalanceDgr: true, filedBalanceTaxpayer: true },
    });
    const filed = pos?.filedTaxAmount != null && (pos.filedBalanceDgr != null || pos.filedBalanceTaxpayer != null)
        ? { tax: pos.filedTaxAmount, deductions: pos.filedDeductionsAmount, balanceDgr: pos.filedBalanceDgr, balanceTaxpayer: pos.filedBalanceTaxpayer }
        : null;
    return buildIibbEntry({ ...liq.iibb, sirtac }, period.month, period.year, filed);
}

export const periodSourceKey = (kind: "VAT_POSITION" | "IIBB_POSITION", periodId: string) => `${kind === "VAT_POSITION" ? "VAT" : "IIBB"}:${periodId}`;

// ——— Asientos manuales y edición de asientos del libro diario ———

export interface ManualLineInput { accountId: string; debit: string; credit: string; memo: string; counterpartyId: string | null }
const MONEY_RE = /^\d{1,13}(\.\d{1,2})?$/;

/** Valida el asiento que carga el contador: fecha, concepto y líneas que cuadran. */
export function parseManualEntry(raw: unknown): { date: string; description: string; lines: ManualLineInput[] } {
    const b = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const date = typeof b.date === "string" ? b.date : "";
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new ValidationError("Fecha inválida.", "date");
    const description = typeof b.description === "string" ? b.description.trim() : "";
    if (description === "") throw new ValidationError("Escribí el concepto del asiento.", "description");
    if (description.length > 200) throw new ValidationError("El concepto admite hasta 200 caracteres.", "description");
    if (!Array.isArray(b.lines)) throw new ValidationError("Faltan las líneas del asiento.", "lines");
    if (b.lines.length > 500) throw new ValidationError("Un asiento admite hasta 500 líneas.", "lines");
    const lines: ManualLineInput[] = b.lines.map((x, i) => {
        const l = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
        const n = i + 1;
        const amount = (v: unknown, field: string) => {
            const t = typeof v === "string" ? v.trim().replace(",", ".") : typeof v === "number" ? String(v) : "";
            if (t === "") return "0";
            if (!MONEY_RE.test(t)) throw new ValidationError(`Línea ${n}: importe inválido (${field}).`, "lines");
            return t;
        };
        const accountId = typeof l.accountId === "string" ? l.accountId : "";
        if (!accountId) throw new ValidationError(`Línea ${n}: elegí la cuenta.`, "lines");
        const debit = amount(l.debit, "Debe"), credit = amount(l.credit, "Haber");
        const dz = D(debit).isZero(), cz = D(credit).isZero();
        if (dz === cz) throw new ValidationError(`Línea ${n}: cargá el importe en el Debe o en el Haber (uno solo).`, "lines");
        const memo = typeof l.memo === "string" ? l.memo.trim().slice(0, 200) : "";
        const counterpartyId = typeof l.counterpartyId === "string" && l.counterpartyId ? l.counterpartyId : null;
        return { accountId, debit, credit, memo, counterpartyId };
    });
    if (lines.length < 2) throw new ValidationError("Un asiento necesita al menos dos líneas.", "lines");
    const debit = sum(lines.map((l) => D(l.debit))), credit = sum(lines.map((l) => D(l.credit)));
    if (!debit.equals(credit)) throw new ValidationError(`El asiento no cuadra: Debe ${debit.toFixed(2)} y Haber ${credit.toFixed(2)}.`, "lines");
    return { date, description, lines };
}

async function checkCounterparties(tx: Tx, scope: JournalScope, lines: ManualLineInput[]) {
    const ids = [...new Set(lines.flatMap((l) => (l.counterpartyId ? [l.counterpartyId] : [])))];
    if (ids.length === 0) return;
    const found = await tx.clientCounterparty.count({ where: { id: { in: ids }, organizationId: scope.organizationId, clientId: scope.clientId } });
    if (found !== ids.length) throw new ValidationError("Una de las fichas no pertenece al cliente.", "lines");
}

/** Cuenta inactiva o no imputable en un asiento manual o corregido: error de validación con su motivo. */
async function asValidation<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); } catch (e) {
        if (e instanceof JournalAccountError) throw new ValidationError(e.message, "lines");
        throw e;
    }
}

const toDraft = (kind: JournalKind, p: ReturnType<typeof parseManualEntry>): DraftEntry => ({
    kind, date: p.date, description: p.description,
    lines: p.lines.map((l) => ({ accountId: l.accountId, debit: D(l.debit), credit: D(l.credit), memo: l.memo, counterpartyId: l.counterpartyId })),
});

/** Asiento manual del libro histórico. Toma el número siguiente y el ejercicio de su fecha. */
export async function createManualEntry(tx: Tx, scope: JournalScope, raw: unknown) {
    const p = parseManualEntry(raw);
    await checkCounterparties(tx, scope, p.lines);
    const fy = await assertDateOpen(tx, scope, new Date(`${p.date}T00:00:00.000Z`));
    const r = await asValidation(() => saveJournalEntry(tx, scope, toDraft("MANUAL", p), { periodId: null, sourceKey: null, ledger: "HISTORIC", fiscalYearId: fy?.id ?? null }));
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "journal.entry_manual", targetType: "Client", targetId: scope.clientId, metadata: { number: r.number, lines: p.lines.length } });
    return { id: r.id, number: r.number };
}

/**
 * Corrige un asiento ya registrado (fecha, concepto y líneas), conservando su
 * número, tipo y origen. Las fechas vieja y nueva tienen que caer en ejercicios
 * abiertos. Los asientos de los papeles del EECC (apertura, AXI, amortizaciones,
 * inventario, inversiones) se corrigen en su papel. Un asiento automático editado
 * se reemplaza si después se vuelve a generar desde su origen.
 */
export async function updateJournalEntry(tx: Tx, scope: JournalScope, entryId: string, raw: unknown) {
    const entry = await tx.journalEntry.findFirst({
        where: { id: entryId, organizationId: scope.organizationId, clientId: scope.clientId },
        select: { id: true, number: true, kind: true, date: true, ledger: true, fiscalYearId: true },
    });
    if (!entry) throw new NotFoundError();
    if (EECC_ENTRY_KINDS.includes(entry.kind as JournalKind) || entry.ledger !== "HISTORIC") {
        throw new ConflictError(`el asiento N.º ${entry.number} (${JOURNAL_KIND_LABEL[entry.kind as JournalKind] ?? entry.kind}) sale de su papel de trabajo: corregilo ahí y volvé a registrarlo`);
    }
    // Mismo criterio que el reemplazo automático: un asiento con comprobantes de pago vinculados no se modifica.
    if (await tx.paymentReceipt.count({ where: { organizationId: scope.organizationId, clientId: scope.clientId, OR: [{ entryId: entry.id }, { obligationId: entry.id }] } })) {
        throw new ConflictError(`el asiento N.º ${entry.number} tiene un comprobante de pago vinculado: revisá los comprobantes antes de modificarlo`);
    }
    // Un cobro o pago aplicado a una factura (p. ej. CASH_INVOICE) guarda su importe y fecha en la aplicación.
    if (await tx.invoicePayment.count({ where: { entryId: entry.id } })) {
        throw new ConflictError(`el asiento N.º ${entry.number} registra un cobro o pago aplicado a una factura: corregí la aplicación desde el comprobante`);
    }
    const p = parseManualEntry(raw);
    await checkCounterparties(tx, scope, p.lines);
    await assertDateOpen(tx, scope, entry.date);
    const newDate = new Date(`${p.date}T00:00:00.000Z`);
    const fy = await assertDateOpen(tx, scope, newDate);
    const lines = await asValidation(() => resolveLines(tx, scope, toDraft(entry.kind as JournalKind, p)));
    await tx.journalLine.deleteMany({ where: { entryId: entry.id } });
    await tx.journalEntry.update({
        where: { id: entry.id },
        data: { date: newDate, description: p.description, updatedById: scope.profileId, ...(entry.fiscalYearId !== null || fy ? { fiscalYearId: fy?.id ?? null } : {}) },
    });
    await tx.journalLine.createMany({ data: lines.map((l) => ({ ...l, entryId: entry.id })) });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "journal.entry_update", targetType: "Client", targetId: scope.clientId, metadata: { kind: entry.kind, number: entry.number, lines: p.lines.length } });
    return { id: entry.id, number: entry.number };
}

/** Líneas de un asiento para editarlo en el libro diario. */
export async function loadEntryForEdit(tx: Tx, scope: Omit<JournalScope, "profileId">, entryId: string) {
    const e = await tx.journalEntry.findFirst({
        where: { id: entryId, organizationId: scope.organizationId, clientId: scope.clientId },
        select: { id: true, number: true, date: true, description: true, lines: { select: { accountId: true, debit: true, credit: true, memo: true, counterpartyId: true }, orderBy: { position: "asc" } } },
    });
    if (!e) throw new NotFoundError();
    return { id: e.id, number: e.number, date: isoDate(e.date), description: e.description, lines: e.lines.map((l) => ({ accountId: l.accountId, debit: D(l.debit).toFixed(2), credit: D(l.credit).toFixed(2), memo: l.memo ?? "", counterpartyId: l.counterpartyId })) };
}
