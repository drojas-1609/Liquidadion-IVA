import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { saveJournalEntry, JournalAccountError } from "./journal-service";
import { buildOpeningEntry, openingSourceKey, translateLegacyCodes, validateOpening, type Ledger, type OpeningLineInput } from "./opening";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;
export interface FyScope { organizationId: string; clientId: string; profileId: string }
const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Ejercicios contables del cliente y asientos de apertura (histórico y
 * ajustado por inflación). Ver lib/accounting/opening.ts.
 */
export async function listFiscalYears(db: Db, scope: Omit<FyScope, "profileId">) {
    const [years, openings] = await Promise.all([
        db.fiscalYear.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, name: true, startDate: true, endDate: true, status: true }, orderBy: { startDate: "desc" } }),
        db.journalEntry.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, kind: "OPENING" }, select: { fiscalYearId: true, ledger: true, number: true, updatedAt: true } }),
    ]);
    return years.map((y) => ({
        id: y.id, name: y.name, startDate: iso(y.startDate), endDate: iso(y.endDate), status: y.status,
        openings: Object.fromEntries(openings.filter((o) => o.fiscalYearId === y.id).map((o) => [o.ledger, { number: o.number, updatedAt: o.updatedAt.toISOString() }])) as Partial<Record<Ledger, { number: number; updatedAt: string }>>,
    }));
}

export async function createFiscalYear(tx: Tx, scope: FyScope, input: { name: string; startDate: string; endDate: string }) {
    const name = input.name.trim().slice(0, 80);
    if (name === "") throw new ValidationError("Escribí un nombre para el ejercicio.", "name");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) || Number.isNaN(Date.parse(input.startDate))) throw new ValidationError("Fecha de inicio inválida.", "startDate");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.endDate) || Number.isNaN(Date.parse(input.endDate))) throw new ValidationError("Fecha de cierre inválida.", "endDate");
    if (input.endDate < input.startDate) throw new ValidationError("La fecha de cierre debe ser posterior a la de inicio.", "endDate");
    const twoYears = new Date(at(input.startDate)); twoYears.setUTCFullYear(twoYears.getUTCFullYear() + 2);
    if (at(input.endDate) >= twoYears) throw new ValidationError("Un ejercicio no puede durar dos años o más.", "endDate");
    const overlap = await tx.fiscalYear.findFirst({ where: { organizationId: scope.organizationId, clientId: scope.clientId, startDate: { lte: at(input.endDate) }, endDate: { gte: at(input.startDate) } }, select: { name: true } });
    if (overlap) throw new ValidationError(`Se superpone con el ejercicio «${overlap.name}».`, "startDate");
    const created = await tx.fiscalYear.create({ data: { organizationId: scope.organizationId, clientId: scope.clientId, name, startDate: at(input.startDate), endDate: at(input.endDate), createdById: scope.profileId }, select: { id: true } });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "fiscal_year.create", targetType: "FiscalYear", targetId: created.id, metadata: { startDate: input.startDate, endDate: input.endDate } });
    return created;
}

/**
 * Cierra el ejercicio: desde ahí sus fechas no admiten asientos nuevos, cambios
 * ni bajas (tampoco los papeles del EECC). Sólo se cierra cuando ya está abierto
 * el ejercicio siguiente (empieza el día después del cierre).
 */
export async function closeFiscalYear(tx: Tx, scope: FyScope, fiscalYearId: string) {
    const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, name: true, endDate: true, status: true } });
    if (!fy) throw new NotFoundError();
    if (fy.status !== "OPEN" && fy.status !== "CLOSING") throw new ConflictError(`el ejercicio «${fy.name}» ya está cerrado`);
    const next = await tx.fiscalYear.findFirst({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, startDate: new Date(fy.endDate.getTime() + 86_400_000) },
        select: { id: true },
    });
    if (!next) throw new ConflictError(`antes de cerrar «${fy.name}» abrí el ejercicio siguiente (que empiece el ${iso(new Date(fy.endDate.getTime() + 86_400_000)).split("-").reverse().join("/")})`);
    await tx.fiscalYear.update({ where: { id: fy.id }, data: { status: "CLOSED" } });
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "fiscal_year.close", targetType: "FiscalYear", targetId: fy.id, metadata: { endDate: iso(fy.endDate), nextFiscalYearId: next.id } });
    return { ok: true };
}

async function findYear(db: Db, scope: Omit<FyScope, "profileId">, fiscalYearId: string) {
    const fy = await db.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, name: true, startDate: true, endDate: true } });
    if (!fy) throw new NotFoundError();
    return fy;
}

/** Líneas guardadas de la apertura (para editarla o copiarla al otro libro). */
export async function loadOpeningLines(db: Db, scope: Omit<FyScope, "profileId">, fiscalYearId: string, ledger: Ledger): Promise<OpeningLineInput[]> {
    await findYear(db, scope, fiscalYearId);
    const entry = await db.journalEntry.findFirst({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, sourceKey: openingSourceKey(fiscalYearId, ledger) },
        select: { lines: { select: { debit: true, credit: true, account: { select: { code: true } }, counterparty: { select: { docNumber: true, name: true } } }, orderBy: { position: "asc" } } },
    });
    return (entry?.lines ?? []).map((l) => ({ accountCode: l.account.code, debit: l.debit, credit: l.credit, cuit: l.counterparty?.docNumber ?? null, name: l.counterparty?.name ?? null }));
}

/**
 * Graba (o reemplaza, conservando el número) la apertura de un libro. Crea las
 * fichas que falten para los saldos detallados por CUIT.
 */
export async function saveOpening(tx: Tx, scope: FyScope, fiscalYearId: string, ledger: Ledger, rawLines: readonly OpeningLineInput[]) {
    const fy = await findYear(tx, scope, fiscalYearId);
    const plan = await tx.chartAccount.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true, code: true, name: true, imputable: true, active: true, role: true, legacyCode: true } });
    // Planes importados: se aceptan los códigos del sistema anterior y se traducen al código de la app.
    const translated = translateLegacyCodes(rawLines, plan);
    const lines = translated.lines;
    const issues = [...translated.issues, ...validateOpening(lines, plan)];
    if (issues.length > 0) throw new ValidationError(issues.slice(0, 5).map((i) => (i.row ? `Línea ${i.row}: ${i.message}` : i.message)).join(" "), "lines");
    const byCode = new Map(plan.map((a) => [a.code, a]));

    const cuits = [...new Set(lines.map((l) => l.cuit).filter((c): c is string => !!c))];
    const existing = cuits.length > 0 ? await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: { in: cuits } }, select: { id: true, docNumber: true, name: true } }) : [];
    const fichaBy = new Map(existing.map((f) => [f.docNumber, f]));
    // Fichas que falten (skipDuplicates: dos grabaciones simultáneas no chocan con el índice único).
    const missing = cuits.filter((c) => !fichaBy.has(c)).sort();
    let createdFichas = 0;
    if (missing.length > 0) {
        createdFichas = (await tx.clientCounterparty.createMany({
            data: missing.map((cuit) => {
                const sample = lines.find((l) => l.cuit === cuit)!;
                return { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: cuit, name: (sample.name ?? `CUIT ${cuit}`).slice(0, 200), category: sample.accountCode.startsWith("1") ? "SALES" : "PURCHASES", origin: "IMPORT", arcaStatus: "PENDING", updatedById: scope.profileId };
            }),
            skipDuplicates: true,
        })).count;
        const all = await tx.clientCounterparty.findMany({ where: { organizationId: scope.organizationId, clientId: scope.clientId, docType: 80, docNumber: { in: missing } }, select: { id: true, docNumber: true, name: true } });
        for (const f of all) fichaBy.set(f.docNumber, f);
    }
    const draft = buildOpeningEntry({
        startDate: iso(fy.startDate), ledger, fiscalYearName: fy.name,
        lines: lines.map((l) => {
            const acc = byCode.get(l.accountCode)!;
            const ficha = l.cuit ? fichaBy.get(l.cuit) ?? null : null;
            return { accountId: acc.id, counterpartyId: ficha?.id ?? null, debit: l.debit, credit: l.credit, memo: ficha ? `${acc.name} · ${ficha.name}` : acc.name };
        }),
    });
    let saved;
    try {
        saved = await saveJournalEntry(tx, scope, draft, { periodId: null, sourceKey: openingSourceKey(fy.id, ledger), ledger, fiscalYearId: fy.id });
    } catch (e) {
        if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
        throw e;
    }
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "fiscal_year.opening_save", targetType: "FiscalYear", targetId: fy.id, metadata: { ledger, lines: lines.length, number: saved.number, replaced: saved.replaced, createdFichas } });
    return { ...saved, createdFichas };
}
