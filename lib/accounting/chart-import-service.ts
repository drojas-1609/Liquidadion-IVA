import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import { mapToAppStructure, parseChartSheet, planChartImport, type ChartImportPlan } from "./chart-import";

type Db = Prisma.TransactionClient | PrismaClient;
type Scope = { organizationId: string; clientId: string };

/** Lo que ya usa códigos o cuentas del plan: si hay algo, el plan no se reemplaza (sólo se agrega). */
export async function chartBlockers(db: Db, s: Scope): Promise<string[]> {
    const w = { organizationId: s.organizationId, clientId: s.clientId };
    const [lines, banks, rules, fichas, movements, movRules, slips, suppliers, invoices] = await Promise.all([
        db.journalLine.count({ where: { account: w } }),
        db.financialAccount.count({ where: w }),
        db.clientAccountRule.count({ where: w }),
        db.clientCounterparty.count({ where: { ...w, contraAccountCode: { not: null } } }),
        db.bankMovement.count({ where: { organizationId: s.organizationId, accountCode: { not: null }, statement: { financialAccount: w } } }),
        db.movementRule.count({ where: { ...w, accountCode: { not: null } } }),
        db.payrollUnionSlip.count({ where: { ...w, paymentAccountId: { not: null } } }),
        db.supplierPurchaseAccount.count({ where: w }),
        db.invoice.count({ where: { organizationId: s.organizationId, period: { clientId: s.clientId }, purchaseAccount: { not: null } } }),
    ]);
    const out: string[] = [];
    if (lines) out.push(`${lines} líneas de asientos`);
    if (banks) out.push(`${banks} cuentas bancarias o tarjetas`);
    if (rules + movRules) out.push(`${rules + movRules} reglas de imputación`);
    if (fichas + suppliers) out.push(`${fichas + suppliers} cuentas asignadas a fichas`);
    if (movements) out.push(`${movements} movimientos imputados`);
    if (slips) out.push(`${slips} pagos sindicales`);
    if (invoices) out.push(`${invoices} comprobantes con cuenta asignada`);
    return out;
}

export interface ChartImportPreview extends ChartImportPlan { renumbered: boolean; total: number }

export async function previewChartImport(db: Db, s: Scope, rows: readonly (readonly unknown[])[]): Promise<ChartImportPreview> {
    const parsed = parseChartSheet(rows);
    const mapped = mapToAppStructure(parsed.accounts);
    const existing = await db.chartAccount.findMany({ where: { organizationId: s.organizationId, clientId: s.clientId }, select: { id: true, code: true, name: true, imputable: true, role: true, legacyCode: true }, orderBy: { code: "asc" } });
    const blockers = existing.length > 0 ? await chartBlockers(db, s) : [];
    const plan = planChartImport(mapped.accounts, existing, blockers, mapped.renumbered);
    return { ...plan, issues: [...parsed.issues, ...mapped.issues, ...plan.issues], renumbered: mapped.renumbered, total: parsed.accounts.length };
}

/** Aplica la importación. Recalcula la vista previa dentro de la transacción (no confía en la del navegador). */
export async function applyChartImport(tx: Prisma.TransactionClient, s: Scope & { profileId: string }, rows: readonly (readonly unknown[])[], expectedMode: ChartImportPlan["mode"], acknowledgeIssues = false) {
    // Serializa las importaciones y ediciones del plan del mismo cliente mientras se revisa y se aplica.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Client" WHERE id = ${s.clientId} AND "organizationId" = ${s.organizationId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError();
    const p = await previewChartImport(tx, s, rows);
    // Filas o capítulos que no se importan: hay que confirmarlo (y nunca se reemplaza un plan por uno parcial sin confirmar).
    if (p.issues.length > 0 && !acknowledgeIssues) throw new ValidationError(`La planilla tiene ${p.issues.length} aviso(s): revisalos y confirmá que las filas con avisos no se importan.`, "acknowledgeIssues");
    if (p.mode !== expectedMode) throw new ConflictError("El plan del cliente cambió desde la vista previa: volvé a leer la planilla.");
    if (p.create.length === 0 && p.update.length === 0) return { mode: p.mode, created: 0, updated: 0, removed: 0 };
    let removed = 0;
    if (p.mode === "REPLACE") {
        removed = (await tx.chartAccount.deleteMany({ where: { organizationId: s.organizationId, clientId: s.clientId } })).count;
        await tx.client.update({ where: { id_organizationId: { id: s.clientId, organizationId: s.organizationId } }, data: { chartModel: null } });
    }
    for (const u of p.update) {
        await tx.chartAccount.update({ where: { id: u.id }, data: { ...(u.newName ? { name: u.newName } : {}), legacyCode: u.legacyCode, updatedById: s.profileId } });
    }
    const created = (await tx.chartAccount.createMany({
        data: p.create.map((a) => ({ organizationId: s.organizationId, clientId: s.clientId, code: a.code, name: a.name, imputable: a.imputable, role: a.role, legacyCode: a.legacyCode, createdById: s.profileId, updatedById: s.profileId })),
    })).count;
    return { mode: p.mode, created, updated: p.update.length, removed };
}
