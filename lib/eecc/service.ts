import type { Prisma } from "@prisma/client";
import { NotFoundError, ValidationError, ConflictError } from "@/lib/auth/errors";
import { recordAudit } from "@/lib/auth/audit";
import { attributesFromRow, validateAttributes, suggestAttributes } from "./attributes";
import { ATTRIBUTE_KEYS, type EeccAttributes } from "./catalog";
import {
    EntityInputError, validateCapitalEvent, validateContribution, validateCorporate, validateFiscalYearEecc, validateLoan, validateMinute,
    validateOfficer, validatePartner,
} from "./entity";
import { eeccReadiness, type MissingItem } from "./readiness";
import type { Jurisdiction } from "./jurisdictions-v1";

/**
 * Persistencia de los datos de E1 (datos societarios, registros de socios y
 * capital, atributos EECC del plan y datos del ejercicio). Todo dentro de la
 * transacción que abre la ruta, con su registro de auditoría.
 */

type Tx = Prisma.TransactionClient;
export interface Scope { organizationId: string; clientId: string; profileId: string }

const day = (s: string | null) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Convierte el error de validación de `entity.ts` al error de la API. */
export function asValidation<T>(fn: () => T): T {
    try { return fn(); } catch (e) {
        if (e instanceof EntityInputError) throw new ValidationError(e.message, e.field);
        throw e;
    }
}

// ── Datos societarios ─────────────────────────────────────────────────────────

export async function saveCorporate(tx: Tx, s: Scope, raw: unknown) {
    const v = asValidation(() => validateCorporate(raw));
    const data = {
        ...v, statuteRegisteredOn: day(v.statuteRegisteredOn), lastAmendmentOn: day(v.lastAmendmentOn), updatedById: s.profileId,
    };
    await tx.clientCorporate.upsert({
        where: { clientId: s.clientId },
        create: { clientId: s.clientId, organizationId: s.organizationId, ...data },
        update: data,
    });
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.corporate_save", targetType: "Client", targetId: s.clientId, metadata: { jurisdiction: v.jurisdiction, legalForm: v.legalForm } });
    return v;
}

// ── Registros (socios, administradores, actas, capital, aportes, préstamos) ───

export const RECORD_KINDS = ["partners", "officers", "minutes", "capital", "contributions", "loans"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export const isRecordKind = (k: string): k is RecordKind => (RECORD_KINDS as readonly string[]).includes(k);

async function ownPartner(tx: Tx, s: Scope, partnerId: string) {
    const p = await tx.clientPartner.findFirst({ where: { id: partnerId, clientId: s.clientId, organizationId: s.organizationId }, select: { id: true } });
    if (!p) throw new ValidationError("el socio no pertenece a esta sociedad", "partnerId");
}
async function ownMinute(tx: Tx, s: Scope, minuteId: string | null, field: string) {
    if (!minuteId) return;
    const m = await tx.clientMinute.findFirst({ where: { id: minuteId, clientId: s.clientId, organizationId: s.organizationId }, select: { id: true } });
    if (!m) throw new ValidationError("el acta no pertenece a esta sociedad", field);
}

/** Datos listos para Prisma de cada tipo de registro (valida y controla referencias). */
async function recordData(tx: Tx, s: Scope, kind: RecordKind, raw: unknown) {
    switch (kind) {
        case "partners": return asValidation(() => validatePartner(raw));
        case "officers": {
            const v = asValidation(() => validateOfficer(raw));
            return { ...v, mandateFrom: day(v.mandateFrom), mandateTo: day(v.mandateTo) };
        }
        case "minutes": {
            const v = asValidation(() => validateMinute(raw));
            return { ...v, heldOn: day(v.heldOn)! };
        }
        case "capital": {
            const v = asValidation(() => validateCapitalEvent(raw));
            await ownMinute(tx, s, v.minuteId, "minuteId");
            return { ...v, date: day(v.date)! };
        }
        case "contributions": {
            const v = asValidation(() => validateContribution(raw));
            await ownPartner(tx, s, v.partnerId);
            await ownMinute(tx, s, v.approvalMinuteId, "approvalMinuteId");
            return { ...v, integratedOn: day(v.integratedOn)!, agreementOn: day(v.agreementOn) };
        }
        case "loans": {
            const v = asValidation(() => validateLoan(raw));
            await ownPartner(tx, s, v.partnerId);
            return { ...v, date: day(v.date)!, nonDemandAgreementOn: day(v.nonDemandAgreementOn) };
        }
    }
}

/* eslint-disable @typescript-eslint/no-explicit-any -- delegado de Prisma elegido por tipo de registro */
function delegate(tx: Tx, kind: RecordKind): any {
    return { partners: tx.clientPartner, officers: tx.clientOfficer, minutes: tx.clientMinute, capital: tx.clientCapitalEvent, contributions: tx.clientContribution, loans: tx.clientPartnerLoan }[kind];
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Sólo los socios tienen una clave única propia (CUIT por cliente); el resto, por si se agrega alguna. */
const UNIQUE_CONFLICT: Record<RecordKind, string> = {
    partners: "ya hay un socio con ese CUIT", officers: "ese administrador ya está cargado", minutes: "esa acta ya está cargada",
    capital: "ese movimiento de capital ya está cargado", contributions: "ese aporte ya está cargado", loans: "ese préstamo ya está cargado",
};
function isUnique(e: unknown) { return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002"; }
function isFkRestrict(e: unknown) { return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2003"; }

export async function createRecord(tx: Tx, s: Scope, kind: RecordKind, raw: unknown) {
    const data = await recordData(tx, s, kind, raw);
    try {
        const row = await delegate(tx, kind).create({ data: { ...data, organizationId: s.organizationId, clientId: s.clientId }, select: { id: true } });
        await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.record_create", targetType: "Client", targetId: s.clientId, metadata: { kind, recordId: row.id } });
        return row as { id: string };
    } catch (e) {
        if (isUnique(e)) throw new ConflictError(UNIQUE_CONFLICT[kind]);
        throw e;
    }
}

async function findRecord(tx: Tx, s: Scope, kind: RecordKind, recordId: string) {
    const row = await delegate(tx, kind).findFirst({ where: { id: recordId, clientId: s.clientId, organizationId: s.organizationId }, select: { id: true } });
    if (!row) throw new NotFoundError();
}

export async function updateRecord(tx: Tx, s: Scope, kind: RecordKind, recordId: string, raw: unknown) {
    await findRecord(tx, s, kind, recordId);
    const data = await recordData(tx, s, kind, raw);
    try {
        // Con el alcance en la condición: si otra persona lo borró después de findRecord, es «no encontrado».
        const r = await delegate(tx, kind).updateMany({ where: { id: recordId, clientId: s.clientId, organizationId: s.organizationId }, data });
        if (r.count === 0) throw new NotFoundError();
    } catch (e) {
        if (isUnique(e)) throw new ConflictError(UNIQUE_CONFLICT[kind]);
        throw e;
    }
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.record_update", targetType: "Client", targetId: s.clientId, metadata: { kind, recordId } });
}

export async function deleteRecord(tx: Tx, s: Scope, kind: RecordKind, recordId: string) {
    await findRecord(tx, s, kind, recordId);
    try {
        // Con el alcance en la condición: si otra persona lo borró después de findRecord, es «no encontrado».
        const r = await delegate(tx, kind).deleteMany({ where: { id: recordId, clientId: s.clientId, organizationId: s.organizationId } });
        if (r.count === 0) throw new NotFoundError();
    } catch (e) {
        if (isFkRestrict(e)) throw new ConflictError(kind === "partners" ? "el socio tiene aportes, préstamos o cuentas del plan vinculadas" : "el acta está citada en movimientos de capital o aportes");
        throw e;
    }
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.record_delete", targetType: "Client", targetId: s.clientId, metadata: { kind, recordId } });
}

// ── Atributos EECC del plan de cuentas ────────────────────────────────────────

/** Entidad sin fines de lucro (modelo CENCyA 28) según sus datos societarios. */
export async function isNonProfit(tx: Tx, s: Pick<Scope, "clientId" | "organizationId">): Promise<boolean> {
    const c = await tx.clientCorporate.findFirst({ where: { clientId: s.clientId, organizationId: s.organizationId }, select: { nonProfit: true } });
    return c?.nonProfit ?? false;
}

const COLUMN: Record<(typeof ATTRIBUTE_KEYS)[number], string> = {
    espGroup: "eeccEspGroup", termClass: "eeccTermClass", monetary: "eeccMonetary", erGroup: "eeccErGroup", expenseFunction: "eeccExpenseFunction",
    expenseNature: "eeccExpenseNature", annex: "eeccAnnex", cashFlow: "eeccCashFlow", relatedParty: "eeccRelatedParty",
    resourceType: "eeccResourceType", expenseDestination: "eeccExpenseDestination",
};
export function attributesToColumns(a: EeccAttributes): Record<string, unknown> {
    return Object.fromEntries(ATTRIBUTE_KEYS.map((k) => [COLUMN[k], a[k]]));
}

/** Atributos tal como el editor los leyó (sólo la forma: se comparan contra la base, no se guardan). */
function parseBase(raw: unknown): EeccAttributes | null {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    if (Object.keys(o).some((k) => !(ATTRIBUTE_KEYS as readonly string[]).includes(k))) return null;
    for (const k of ATTRIBUTE_KEYS) {
        const v = o[k];
        if (k === "relatedParty" ? typeof v !== "boolean" : k === "monetary" ? !(v === null || typeof v === "boolean") : !(v === null || typeof v === "string")) return null;
    }
    return o as unknown as EeccAttributes;
}

/** Guarda atributos de varias cuentas imputables del cliente (una sola transacción). */
export async function saveChartAttributes(tx: Tx, s: Scope, raw: unknown) {
    if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { items?: unknown }).items)) throw new ValidationError("datos inválidos", "items");
    const items = (raw as { items: unknown[] }).items;
    if (items.length === 0 || items.length > 1000) throw new ValidationError("entre 1 y 1000 cuentas por envío", "items");
    const entity = { nonProfit: await isNonProfit(tx, s) };
    const parsed = items.map((it, i) => {
        const o = it as { accountId?: unknown; attributes?: unknown; base?: unknown; partnerId?: unknown; basePartnerId?: unknown };
        if (typeof o?.accountId !== "string") throw new ValidationError(`cuenta ${i + 1}: falta la cuenta`, "accountId");
        const r = validateAttributes(o.attributes, entity);
        if (!r.ok) throw new ValidationError(`cuenta ${i + 1}: ${r.error}`, r.field);
        const base = o.base === undefined ? null : parseBase(o.base);
        if (o.base !== undefined && !base) throw new ValidationError(`cuenta ${i + 1}: datos inválidos`, "base");
        // Socio vinculado (Anexo V): opcional; sólo en cuentas de parte relacionada.
        const optId = (v: unknown, field: string) => {
            if (v === undefined || v === null) return v as undefined | null;
            if (typeof v !== "string" || v.length === 0 || v.length > 40) throw new ValidationError(`cuenta ${i + 1}: socio inválido`, field);
            return v;
        };
        const partnerId = optId(o.partnerId, "partnerId");
        const basePartnerId = optId(o.basePartnerId, "basePartnerId");
        if (partnerId && !r.value.relatedParty) throw new ValidationError(`cuenta ${i + 1}: sólo se vincula un socio a cuentas de parte relacionada`, "partnerId");
        return { accountId: o.accountId, attributes: r.value, base, partnerId, basePartnerId };
    });
    const ids = [...new Set(parsed.map((p) => p.accountId))];
    if (ids.length !== parsed.length) throw new ValidationError("una cuenta aparece dos veces", "accountId");
    const own = await tx.chartAccount.findMany({ where: { id: { in: ids }, clientId: s.clientId, organizationId: s.organizationId, imputable: true }, select: { id: true } });
    if (own.length !== ids.length) throw new ValidationError("hay cuentas que no son imputables o no son de este cliente", "accountId");
    const partnerIds = [...new Set(parsed.map((p) => p.partnerId).filter((x): x is string => typeof x === "string"))];
    if (partnerIds.length) {
        const found = await tx.clientPartner.count({ where: { id: { in: partnerIds }, clientId: s.clientId, organizationId: s.organizationId } });
        if (found !== partnerIds.length) throw new ValidationError("el socio elegido no es de este cliente", "partnerId");
    }
    // Con `base` (los atributos que el editor leyó) se escribe sólo si la cuenta sigue así:
    // si otra persona la cambió mientras tanto, se rechaza todo el envío en vez de pisar su cambio.
    for (const p of parsed) {
        // Una cuenta que deja de ser de parte relacionada pierde el socio vinculado.
        const partner = !p.attributes.relatedParty ? { eeccPartnerId: null } : p.partnerId !== undefined ? { eeccPartnerId: p.partnerId } : {};
        const basePartner = p.basePartnerId !== undefined ? { eeccPartnerId: p.basePartnerId } : {};
        const r = await tx.chartAccount.updateMany({ where: { id: p.accountId, ...(p.base ? attributesToColumns(p.base) : {}), ...basePartner }, data: { ...attributesToColumns(p.attributes), ...partner } });
        if (r.count === 0) throw new ConflictError("otra persona cambió alguna de estas cuentas mientras las editabas; recargá la página y volvé a cargar tus cambios");
    }
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.chart_attributes_save", targetType: "Client", targetId: s.clientId, metadata: { accounts: parsed.length } });
    return { saved: parsed.length };
}

/**
 * Completa con la sugerencia las cuentas imputables que todavía no tienen
 * rubro. Nunca pisa lo cargado: sólo llena los atributos vacíos (lo ya
 * guardado manda) y escribe con la condición de que la cuenta siga como se
 * leyó (atributos, nombre y rol), así un guardado simultáneo del editor o un
 * cambio de nombre o rol de la cuenta no se pierden.
 * Excepción: «parte relacionada» es NOT NULL DEFAULT false, así que un false
 * no se distingue de «sin cargar»; en estas cuentas, que nunca tuvieron rubro,
 * la sugerencia puede encenderla (socios o accionistas), nunca apagarla.
 */
export async function applySuggestedAttributes(tx: Tx, s: Scope) {
    const entity = { nonProfit: await isNonProfit(tx, s) };
    const accounts = await tx.chartAccount.findMany({ where: { clientId: s.clientId, organizationId: s.organizationId } });
    const names = new Map(accounts.map((a) => [a.code, a.name]));
    let applied = 0;
    for (const a of accounts) {
        if (!a.imputable || a.eeccEspGroup !== null) continue;
        const sug = suggestAttributes(a, names);
        if (!sug || !sug.espGroup) continue;
        // Una entidad sin fines de lucro no tiene reserva legal: se propone «otros superávits reservados».
        if (entity.nonProfit && sug.espGroup === "EQ_LEGAL_RESERVE") sug.espGroup = "EQ_OTHER_RESERVES";
        const current = attributesFromRow(a);
        const merged = Object.fromEntries(ATTRIBUTE_KEYS.map((k) => [k, k === "relatedParty" ? current.relatedParty || sug.relatedParty : current[k] ?? sug[k]])) as unknown as EeccAttributes;
        const check = validateAttributes(merged, entity);
        if (!check.ok) continue; // lo cargado no es compatible con la sugerencia: queda para revisar a mano
        const r = await tx.chartAccount.updateMany({ where: { id: a.id, name: a.name, role: a.role, ...attributesToColumns(current) }, data: attributesToColumns(check.value) });
        applied += r.count;
    }
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.chart_attributes_suggest", targetType: "Client", targetId: s.clientId, metadata: { applied } });
    return { applied };
}

// ── Ejercicio ─────────────────────────────────────────────────────────────────

export async function saveFiscalYearEecc(tx: Tx, s: Scope, fiscalYearId: string, raw: unknown) {
    const v = asValidation(() => validateFiscalYearEecc(raw));
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, clientId: s.clientId, organizationId: s.organizationId }, select: { id: true, status: true, auditorId: true, eeccIssuedAt: true } });
    if (!fy) throw new NotFoundError();
    if (fy.status === "ISSUED" || fy.eeccIssuedAt) throw new ConflictError("los EECC de este ejercicio ya se emitieron");
    // Con el ejercicio cerrado, el firmante queda fijo: el aviso de reapertura le llega a él.
    if (fy.status === "CLOSED" && (v.auditorId ?? null) !== (fy.auditorId ?? null)) {
        throw new ConflictError("el ejercicio está cerrado: el contador firmante no se puede cambiar hasta reabrirlo");
    }
    // Uno que ya estaba asignado se conserva aunque después se haya desactivado.
    if (v.auditorId && v.auditorId !== fy.auditorId) {
        const a = await tx.studioAuditor.findFirst({ where: { id: v.auditorId, organizationId: s.organizationId, active: true }, select: { id: true } });
        if (!a) throw new ValidationError("El contador elegido no está activo en el estudio.", "auditorId");
    }
    // La condición repite «no emitido»: una emisión que se confirme entre la lectura y esta escritura no se pisa.
    const w = await tx.fiscalYear.updateMany({ where: { id: fiscalYearId, clientId: s.clientId, organizationId: s.organizationId, status: { not: "ISSUED" }, eeccIssuedAt: null, ...(fy.status === "CLOSED" ? { auditorId: fy.auditorId } : {}) }, data: v });
    if (w.count === 0) throw new ConflictError("los EECC de este ejercicio ya se emitieron");
    await recordAudit(tx, { organizationId: s.organizationId, actorProfileId: s.profileId, action: "eecc.fiscal_year_save", targetType: "FiscalYear", targetId: fiscalYearId, metadata: { number: v.number, entitySize: v.entitySize, auditorId: v.auditorId } });
    return v;
}

// ── Lectura y faltantes ───────────────────────────────────────────────────────

export async function loadEeccData(tx: Tx, organizationId: string, clientId: string) {
    const [client, corporate, partners, officers, minutes, capital, contributions, loans, fiscalYears, auditors] = await Promise.all([
        tx.client.findFirst({ where: { id: clientId, organizationId }, select: { cuit: true, name: true } }),
        tx.clientCorporate.findUnique({ where: { clientId } }),
        tx.clientPartner.findMany({ where: { clientId, organizationId }, orderBy: { fullName: "asc" } }),
        tx.clientOfficer.findMany({ where: { clientId, organizationId }, orderBy: [{ signsStatements: "desc" }, { fullName: "asc" }] }),
        tx.clientMinute.findMany({ where: { clientId, organizationId }, orderBy: { heldOn: "desc" } }),
        tx.clientCapitalEvent.findMany({ where: { clientId, organizationId }, orderBy: { date: "asc" } }),
        tx.clientContribution.findMany({ where: { clientId, organizationId }, orderBy: { integratedOn: "asc" } }),
        tx.clientPartnerLoan.findMany({ where: { clientId, organizationId }, orderBy: { date: "asc" } }),
        tx.fiscalYear.findMany({ where: { clientId, organizationId }, orderBy: { startDate: "desc" }, select: { id: true, name: true, startDate: true, endDate: true, number: true, entitySize: true, entitySizeBasis: true, status: true, auditorId: true } }),
        tx.studioAuditor.count({ where: { organizationId, active: true } }),
    ]);
    if (!client) throw new NotFoundError();
    const str = (d: Prisma.Decimal | null) => (d === null ? null : d.toString());
    return {
        client,
        corporate: corporate && { ...corporate, statuteRegisteredOn: iso(corporate.statuteRegisteredOn), lastAmendmentOn: iso(corporate.lastAmendmentOn), jurisdiction: corporate.jurisdiction as Jurisdiction | null },
        partners: partners.map((p) => ({ id: p.id, fullName: p.fullName, cuit: p.cuit, sharePercent: str(p.sharePercent), relatedParty: p.relatedParty })),
        officers: officers.map((o) => ({ id: o.id, fullName: o.fullName, cuit: o.cuit, position: o.position, mandateFrom: iso(o.mandateFrom), mandateTo: iso(o.mandateTo), signsStatements: o.signsStatements })),
        minutes: minutes.map((m) => ({ id: m.id, kind: m.kind, heldOn: iso(m.heldOn)!, topics: m.topics, resolutions: m.resolutions, documentUrl: m.documentUrl })),
        capital: capital.map((c) => ({ id: c.id, kind: c.kind, date: iso(c.date)!, shareClass: c.shareClass, quantity: c.quantity.toString(), nominalValue: c.nominalValue.toString(), subscribedAmount: c.subscribedAmount.toString(), paidInAmount: c.paidInAmount.toString(), minuteId: c.minuteId })),
        contributions: contributions.map((c) => ({ id: c.id, partnerId: c.partnerId, integratedOn: iso(c.integratedOn)!, amount: c.amount.toString(), medium: c.medium, agreementOn: iso(c.agreementOn), agreementUrl: c.agreementUrl, approvalMinuteId: c.approvalMinuteId, conversionTerms: c.conversionTerms })),
        loans: loans.map((l) => ({ id: l.id, partnerId: l.partnerId, date: iso(l.date)!, amount: l.amount.toString(), direction: l.direction, interestRate: l.interestRate, term: l.term, nonDemandAgreementOn: iso(l.nonDemandAgreementOn), agreementUrl: l.agreementUrl })),
        fiscalYears: fiscalYears.map((f) => ({ ...f, startDate: iso(f.startDate)!, endDate: iso(f.endDate)! })),
        activeAuditors: auditors,
    };
}
export type EeccData = Awaited<ReturnType<typeof loadEeccData>>;

/** Faltantes para un ejercicio: datos societarios + cuentas imputables con movimientos en él sin atributos completos. */
export async function readinessFor(tx: Tx, data: EeccData, organizationId: string, clientId: string, fiscalYearId: string | null): Promise<MissingItem[]> {
    const fy = fiscalYearId ? data.fiscalYears.find((f) => f.id === fiscalYearId) ?? null : data.fiscalYears[0] ?? null;
    // Un ejercicio pedido que no es del cliente se rechaza (si no, se omitirían los faltantes del plan de cuentas).
    if (fiscalYearId && !fy) throw new NotFoundError();
    let accounts: { code: string; name: string; attributes: EeccAttributes }[] = [];
    if (fy) {
        const used = await tx.journalLine.findMany({
            where: { organizationId, entry: { clientId, date: { gte: day(fy.startDate)!, lte: day(fy.endDate)! } } },
            distinct: ["accountId"], select: { accountId: true },
        });
        const rows = await tx.chartAccount.findMany({ where: { id: { in: used.map((u) => u.accountId) }, clientId, organizationId }, orderBy: { code: "asc" } });
        accounts = rows.map((r) => ({ code: r.code, name: r.name, attributes: attributesFromRow(r) }));
    }
    return eeccReadiness({
        corporate: data.corporate, cuit: data.client.cuit, partners: data.partners, officers: data.officers, capitalEvents: data.capital.length,
        fiscalYear: fy && { endDate: fy.endDate, number: fy.number, entitySize: fy.entitySize }, activeAuditors: data.activeAuditors, accounts,
    });
}
