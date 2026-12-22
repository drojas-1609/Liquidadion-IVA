import "server-only";
import type { Prisma, PrismaClient } from "@prisma/client";
import { NotFoundError, ValidationError } from "../auth/errors";
import { recordAudit } from "../auth/audit";
import { counterpartAccount, rulePatternFrom, type MovementTarget } from "./match";
import { assignMovement, loadMatchContext, type BankScope } from "./service";
import { ZERO } from "../decimal";

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

/**
 * Imputar en lote (etapa 4): los movimientos sin confirmar de una cuenta y un
 * mes se agrupan por dirección (entrada / salida) y por el texto que usa
 * «Recordar» (descripción normalizada sin números largos). Cada grupo se puede
 * confirmar con su sugerencia o imputar entero a una ficha / cuenta /
 * transferencia propia, opcionalmente recordándolo como regla.
 */
export const groupKeyOf = (m: { description: string; amount: Prisma.Decimal; usdAmount?: Prisma.Decimal | null }) => {
    const out = m.amount.isNegative() || (m.amount.isZero() && !!m.usdAmount && m.usdAmount.isNegative());
    return `${out ? "OUT" : "IN"}|${rulePatternFrom(m.description)}`;
};

const monthRange = (ym: string) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new ValidationError("mes inválido", "ym");
    const [y, m] = ym.split("-").map(Number);
    return { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
};

async function openMovements(db: Db, scope: Omit<BankScope, "profileId">, financialAccountId: string, ym: string) {
    const fa = await db.financialAccount.findFirst({ where: { id: financialAccountId, organizationId: scope.organizationId, clientId: scope.clientId }, select: { id: true } });
    if (!fa) throw new NotFoundError();
    return db.bankMovement.findMany({
        where: { financialAccountId: fa.id, date: monthRange(ym), status: { not: "CONFIRMED" } },
        select: { id: true, description: true, amount: true, usdAmount: true, status: true, target: true, accountCode: true, counterpartyId: true },
        orderBy: [{ date: "asc" }, { seq: "asc" }],
    });
}

export interface MovementGroup {
    key: string;
    pattern: string;
    direction: "IN" | "OUT";
    count: number;
    /** Suma en pesos (con signo). */
    total: string;
    sample: string;
    /** Sugerencia común del grupo (la más frecuente) y cuántos movimientos la tienen. */
    suggestion: { target: MovementTarget; accountCode: string | null; counterpartyId: string | null; count: number } | null;
}

export async function listMovementGroups(db: Db, scope: Omit<BankScope, "profileId">, financialAccountId: string, ym: string): Promise<MovementGroup[]> {
    const movs = await openMovements(db, scope, financialAccountId, ym);
    const groups = new Map<string, typeof movs>();
    for (const m of movs) groups.set(groupKeyOf(m), [...(groups.get(groupKeyOf(m)) ?? []), m]);
    return [...groups.entries()]
        .map(([key, ms]) => {
            const sugg = new Map<string, { target: MovementTarget; accountCode: string | null; counterpartyId: string | null; count: number }>();
            for (const m of ms) if (m.status === "SUGGESTED" && m.target) {
                const k = `${m.target}|${m.accountCode ?? ""}|${m.counterpartyId ?? ""}`;
                const s = sugg.get(k) ?? { target: m.target as MovementTarget, accountCode: m.accountCode, counterpartyId: m.counterpartyId, count: 0 };
                s.count++;
                sugg.set(k, s);
            }
            const best = [...sugg.values()].sort((a, b) => b.count - a.count)[0] ?? null;
            return { key, pattern: key.slice(key.indexOf("|") + 1), direction: key.startsWith("OUT") ? "OUT" as const : "IN" as const, count: ms.length, total: ms.reduce((s, m) => s.plus(m.amount), ZERO).toFixed(2), sample: ms[0].description.slice(0, 120), suggestion: best };
        })
        .sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern));
}

export type BulkInput =
    | { action: "CONFIRM"; financialAccountId: string; ym: string; key: string }
    | { action: "ASSIGN"; financialAccountId: string; ym: string; key: string; target: MovementTarget; counterpartyId?: string | null; accountCode?: string | null; remember: boolean };

/** Aplica la acción a todos los movimientos sin confirmar del grupo. Devuelve cuántos quedaron confirmados. */
export async function bulkAssign(tx: Tx, scope: BankScope, input: BulkInput) {
    const group = (await openMovements(tx, scope, input.financialAccountId, input.ym)).filter((m) => groupKeyOf(m) === input.key);
    if (group.length === 0) throw new ValidationError("Ese grupo ya no tiene movimientos para revisar.", "key");
    let updated = 0, rematched = 0;
    if (input.action === "CONFIRM") {
        const ids = group.filter((m) => m.status === "SUGGESTED" && m.target).map((m) => m.id);
        if (ids.length > 0) updated = (await tx.bankMovement.updateMany({ where: { id: { in: ids }, status: "SUGGESTED" }, data: { status: "CONFIRMED", updatedById: scope.profileId } })).count;
    } else {
        const inflow = group[0].amount.isPositive();
        const ctx = await loadMatchContext(tx, scope, input.financialAccountId);
        let counterpartyId: string | null = null, accountCode: string | null = null;
        if (input.target === "COUNTERPARTY") {
            const cp = ctx.counterparties.find((c) => c.id === input.counterpartyId);
            if (!cp) throw new ValidationError("Elegí una ficha del cliente.", "counterpartyId");
            counterpartyId = cp.id;
            accountCode = counterpartAccount(cp, inflow, ctx.accounts);
            if (!accountCode) throw new ValidationError("La ficha no tiene cuenta contrapartida y el plan no tiene Proveedores / Deudores por ventas.", "counterpartyId");
        } else if (input.target === "ACCOUNT") {
            if (!ctx.accounts.some((a) => a.code === input.accountCode)) throw new ValidationError("Elegí una cuenta imputable y activa del plan.", "accountCode");
            accountCode = input.accountCode as string;
        }
        if (input.remember) {
            // La regla se crea igual que con «Recordar» en un movimiento (y reimputa los no confirmados del cliente).
            rematched = (await assignMovement(tx, scope, group[0].id, { target: input.target, counterpartyId, accountCode, remember: true })).rematched;
        }
        // Los que la regla no haya confirmado al reimputar quedan con la misma imputación, manual.
        await tx.bankMovement.updateMany({
            where: { id: { in: group.map((m) => m.id) }, status: { not: "CONFIRMED" } },
            data: { status: "CONFIRMED", target: input.target, counterpartyId, accountCode, matchSource: "MANUAL", ruleId: null, updatedById: scope.profileId },
        });
        updated = await tx.bankMovement.count({ where: { id: { in: group.map((m) => m.id) }, status: "CONFIRMED" } });
        rematched = Math.max(0, rematched - (updated - 1));
    }
    await recordAudit(tx, { organizationId: scope.organizationId, actorProfileId: scope.profileId, action: "bank.movement_bulk_assign", targetType: "Client", targetId: scope.clientId, metadata: { action: input.action, target: input.action === "ASSIGN" ? input.target : "SUGGESTED", count: updated, remember: input.action === "ASSIGN" && input.remember, rematched } });
    return { updated, rematched };
}
