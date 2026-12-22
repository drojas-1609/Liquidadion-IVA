import { Prisma, type PrismaClient } from "@prisma/client";
import type { Workpaper } from "./iibb/cm-workpaper";
import { balancesFromClose } from "./filing-check";
import { vatReductionPercent } from "./vat-reduction";

export async function closedBalances(db: Pick<PrismaClient,"period">, scope: {
    organizationId:string; clientId:string; year:number; month:number;
}, localCode?:string|null) {
    const {organizationId,clientId}=scope;
    const month=scope.month===1?12:scope.month-1;
    const year=scope.year-Number(scope.month===1);
    const prior=await db.period.findFirst({
        where:{organizationId,clientId,year,month,status:"CLOSED"},
        select:{cmDraft:{select:{data:true}},liquidationVersions:{
            where:{supersededAt:null},orderBy:{version:"desc"},take:1,select:{summary:true}
        }}
    });
    return balancesFromClose(prior?.liquidationVersions[0]?.summary, (prior?.cmDraft?.data as Workpaper|null)?.balances,localCode);
}

type VatPrevious = {
    previousTechnicalBalance: Prisma.Decimal; previousTechnicalBalanceReference?: string | null;
    previousFreeBalance: Prisma.Decimal; previousFreeBalanceReference?: string | null;
};
export type VatCarry =
    | { status: "CLOSED"; technical: Prisma.Decimal; free: Prisma.Decimal; label: string; reference: string }
    | { status: "OPEN"; label: string };

/** El estudio no cargó saldos del período anterior: ni importes ni referencias. */
export function vatUnloaded(s: VatPrevious | null | undefined): boolean {
    return !s || (s.previousTechnicalBalance.isZero() && s.previousFreeBalance.isZero() && !s.previousTechnicalBalanceReference && !s.previousFreeBalanceReference);
}

/**
 * Saldos a favor del contribuyente que deja el cierre del mes anterior (saldo
 * técnico y libre disponibilidad, tal como se cotejaron con la DDJJ al cerrar).
 * null: no hay mes anterior registrado. OPEN: existe pero no está cerrado.
 */
export async function vatCarry(db: Pick<PrismaClient, "period">, scope: { organizationId: string; clientId: string; year: number; month: number }): Promise<VatCarry | null> {
    const month = scope.month === 1 ? 12 : scope.month - 1;
    const year = scope.year - Number(scope.month === 1);
    const label = `${String(month).padStart(2, "0")}/${year}`;
    const prior = await db.period.findFirst({
        where: { organizationId: scope.organizationId, clientId: scope.clientId, year, month },
        select: { status: true, liquidationVersions: { where: { supersededAt: null }, orderBy: { version: "desc" }, take: 1, select: { summary: true } } },
    });
    if (!prior) return null;
    if (prior.status !== "CLOSED") return { status: "OPEN", label };
    const b = balancesFromClose(prior.liquidationVersions[0]?.summary);
    return {
        status: "CLOSED", label, reference: `Arrastre del período ${label} cerrado`,
        technical: new Prisma.Decimal(b["IVA técnico a favor"] ?? 0), free: new Prisma.Decimal(b["IVA libre"] ?? 0),
    };
}

/** Reducción del saldo técnico del período: la de la ficha si está abierto; si está cerrado, la que se liquidó al cerrar. */
export async function effectiveVatReduction(db: Pick<PrismaClient, "period">, scope: { organizationId: string; periodId: string; year: number; status: string }, firstYear: number | null): Promise<number> {
    if (scope.status === "OPEN") return vatReductionPercent(firstYear, scope.year);
    const closed = await db.period.findFirst({
        where: { id: scope.periodId, organizationId: scope.organizationId },
        select: { liquidationVersions: { where: { supersededAt: null }, orderBy: { version: "desc" }, take: 1, select: { summary: true } } },
    });
    const summary = closed?.liquidationVersions[0]?.summary as { liquidation?: { iva?: { technicalReductionPercent?: number } } } | null | undefined;
    return summary?.liquidation?.iva?.technicalReductionPercent ?? 0;
}

type VatSettingsRow = VatPrevious & { creditProrationMode: Prisma.PeriodVatSettingsGetPayload<object>["creditProrationMode"]; globalCoefficient: Prisma.Decimal | null; turivaIncluded: boolean };

/** Saldos del período anterior que usa la liquidación: los cargados o, sin carga, los del cierre anterior. */
export async function effectiveVatPrevious(db: Pick<PrismaClient, "period">, scope: { organizationId: string; clientId: string; year: number; month: number; status: string }, s: VatSettingsRow | null): Promise<VatSettingsRow | null> {
    // Sólo períodos abiertos: un período cerrado conserva lo que se liquidó y presentó.
    if (scope.status !== "OPEN" || !vatUnloaded(s)) return s;
    const c = await vatCarry(db, scope);
    if (c?.status !== "CLOSED") return s;
    return {
        creditProrationMode: "NONE", globalCoefficient: null, turivaIncluded: false, ...s,
        previousTechnicalBalance: c.technical, previousTechnicalBalanceReference: c.reference, previousFreeBalance: c.free, previousFreeBalanceReference: c.reference,
    };
}
