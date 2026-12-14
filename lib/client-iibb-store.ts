import { fiscalActivities } from "@/lib/iibb/fiscal-activities";
import "server-only";
import { Prisma } from "@prisma/client";
import { parseRate } from "./validation/decimal";
import { activityKey, type ActivityOrigin, type IibbProfileData } from "./client-profile";
import type { RateOrigin, RateTreatment } from "./iibb-rates/types";
import { currentFiscalYear, diffRateYear, type RateYearValue } from "./iibb/rate-years";
import type { IibbRegistration } from "./iibb/registration";

/**
 * Persistencia del perfil IIBB informativo de un cliente (jurisdicciones,
 * actividades y alícuotas por actividad–jurisdicción).
 *
 * Todo se ejecuta dentro de la transacción del llamador y SIEMPRE acotado por
 * `clientId` + `organizationId` (las FKs compuestas de la base impiden además
 * relaciones entre organizaciones). Nunca toca `Client.defaultIibbRate` ni el
 * cálculo de la liquidación.
 */

type Tx = Pick<Prisma.TransactionClient, "clientJurisdiction" | "clientActivity" | "clientActivityRate" | "clientIibbRateYear">;

export interface StoredIibbProfile {
    jurisdictions: Array<{ code: string; headquarters: boolean }>;
    activities: Array<{
        nomenclator: IibbProfileData["activities"][number]["nomenclator"];
        nomenclatorJurisdiction: string;
        nomenclatorReference: string | null;
        code: string;
        description: string;
        origin: ActivityOrigin;
        catalogId: string | null;
        catalogVersion: string | null;
        rates: Array<{ jurisdiction: string; rate: string | null; treatment: RateTreatment; origin: RateOrigin | null; ruleRef: string | null; minimum?: string | null; additional?: { label: string; rate: string } | null }>;
    }>;
}

/** Decimal -> string canónico ("3.5", "0"); null se conserva (sin informar). */
function rateString(rate: Prisma.Decimal | null): string | null {
    return rate === null ? null : rate.toString();
}

export async function loadIibbProfile(tx: Tx, clientId: string, organizationId: string): Promise<StoredIibbProfile> {
    const where = { clientId, organizationId };
    // Secuencial: una transacción interactiva ejecuta una consulta por vez.
    const jurisdictions = await tx.clientJurisdiction.findMany({ where, orderBy: { jurisdictionCode: "asc" } });
    const activities = await tx.clientActivity.findMany({ where, orderBy: [{ nomenclator: "asc" }, { code: "asc" }] });
    const rates = await tx.clientActivityRate.findMany({ where, orderBy: { jurisdictionCode: "asc" } });
    return {
        jurisdictions: jurisdictions.map((j) => ({ code: j.jurisdictionCode, headquarters: j.isHeadquarters })),
        activities: activities.map((a) => ({
            nomenclator: a.nomenclator,
            nomenclatorJurisdiction: a.nomenclatorJurisdiction,
            nomenclatorReference: a.nomenclatorReference,
            code: a.code,
            description: a.description,
            origin: a.origin,
            catalogId: a.catalogId,
            catalogVersion: a.catalogVersion,
            rates: rates
                .filter((r) => r.activityId === a.id)
                .map((r) => ({
                    jurisdiction: r.jurisdictionCode,
                    rate: rateString(r.rate),
                    treatment: r.treatment,
                    origin: r.rateOrigin,
                    ruleRef: r.ruleRef,
                    ...(r.minimumAmount != null ? { minimum: r.minimumAmount.toString() } : {}),
                    ...(r.additionalLabel && r.additionalRate != null ? { additional: { label: r.additionalLabel, rate: rateString(r.additionalRate)! } } : {}),
                })),
        })),
    };
}

/** Alícuota normalizada para comparar ("3.50" == "3.5"); null = sin informar. */
function canonRate(rate: string | null): string | null {
    if (rate === null) return null;
    const parsed = parseRate(rate);
    return parsed.ok ? parsed.value.toString() : rate;
}

function canonical(registration: IibbRegistration | null, p: Pick<StoredIibbProfile, "jurisdictions" | "activities">): string {
    return JSON.stringify({
        registration,
        jurisdictions: [...p.jurisdictions].sort((a, b) => a.code.localeCompare(b.code)),
        activities: [...p.activities]
            // Claves explícitas y en orden fijo: la comparación no depende del orden de construcción.
            .map((a) => ({
                nomenclator: a.nomenclator,
                nomenclatorJurisdiction: a.nomenclatorJurisdiction,
                nomenclatorReference: a.nomenclatorReference,
                code: a.code,
                description: a.description,
                origin: a.origin,
                catalogId: a.catalogId,
                catalogVersion: a.catalogVersion,
                rates: [...a.rates]
                    .map((r) => ({ jurisdiction: r.jurisdiction, rate: canonRate(r.rate), treatment: r.treatment, origin: r.origin, ruleRef: r.ruleRef, minimum: r.minimum == null ? null : String(Number(r.minimum)), additional: r.additional ? { label: r.additional.label, rate: canonRate(r.additional.rate) } : null }))
                    .sort((x, y) => x.jurisdiction.localeCompare(y.jurisdiction)),
            }))
            .sort((x, y) => activityKey(x).localeCompare(activityKey(y))),
    });
}

/** true si el perfil nuevo difiere del guardado (inscripción incluida). */
export function iibbProfileChanged(
    storedRegistration: IibbRegistration | null,
    stored: StoredIibbProfile,
    next: IibbProfileData,
): boolean {
    return canonical(storedRegistration, stored) !== canonical(next.registration, next);
}

/**
 * Reemplaza jurisdicciones, actividades y alícuotas del cliente por las del
 * perfil validado. El llamador ya bloqueó la fila del cliente, verificó su
 * versión y exigió confirmaciones exactas de las quitas (`unconfirmedRemovals`).
 * Orden: alícuotas -> actividades -> jurisdicciones (borrado) y
 * jurisdicciones -> actividades -> alícuotas (alta).
 */
export async function replaceIibbProfile(
    tx: Tx,
    args: { clientId: string; organizationId: string; profile: IibbProfileData; actorProfileId?: string | null; fiscalYear?: number },
): Promise<void> {
    const { clientId, organizationId, profile } = args;
    await syncCurrentRateYear(tx, args);
    const where = { clientId, organizationId };
    await tx.clientActivityRate.deleteMany({ where });
    await tx.clientActivity.deleteMany({ where });
    await tx.clientJurisdiction.deleteMany({ where });

    if (profile.jurisdictions.length > 0) {
        await tx.clientJurisdiction.createMany({
            data: profile.jurisdictions.map((j) => ({
                clientId,
                organizationId,
                jurisdictionCode: j.code,
                isHeadquarters: j.headquarters,
            })),
        });
    }
    if (profile.activities.length === 0) return;
    // Dos consultas en total (actividades y alícuotas), no una por actividad: la
    // transacción del PATCH corre con una base remota y cada ida y vuelta cuenta.
    const created = await tx.clientActivity.createManyAndReturn({
        data: profile.activities.map((a) => ({
            clientId,
            organizationId,
            nomenclator: a.nomenclator,
            nomenclatorJurisdiction: a.nomenclatorJurisdiction,
            nomenclatorReference: a.nomenclatorReference,
            code: a.code,
            description: a.description,
            origin: a.origin,
            catalogId: a.catalogId,
            catalogVersion: a.catalogVersion,
        })),
        select: { id: true, nomenclator: true, nomenclatorJurisdiction: true, code: true },
    });
    const idByKey = new Map(created.map((c) => [activityKey(c), c.id]));
    const rates = profile.activities.flatMap((a) => {
        const activityId = idByKey.get(activityKey(a));
        if (!activityId) throw new Error("actividad no creada tras la validación");
        return a.rates.map((r) => {
            let rate: Prisma.Decimal | null = null;
            if (r.rate !== null) {
                const parsed = parseRate(r.rate);
                // validateIibbProfile ya aplicó las mismas reglas; esto no debería fallar.
                if (!parsed.ok) throw new Error("alícuota inválida tras la validación");
                rate = parsed.value;
            }
            return {
                clientId,
                organizationId,
                activityId,
                jurisdictionCode: r.jurisdiction,
                rate,
                treatment: r.treatment,
                rateOrigin: r.origin,
                ruleRef: r.ruleRef,
                minimumAmount: r.minimum ?? null,
                additionalLabel: r.additional?.label ?? null,
                additionalRate: r.additional ? additionalDecimal(r.additional.rate) : null,
            };
        });
    });
    if (rates.length > 0) await tx.clientActivityRate.createMany({ data: rates });
}

function additionalDecimal(rate: string): Prisma.Decimal {
    const p = parseRate(rate);
    if (!p.ok) throw new Error("alícuota adicional inválida tras la validación");
    return p.value;
}

/**
 * IIBB F2: la ficha representa el año en curso; guardar sus alícuotas actualiza
 * las de ese año (las que no cambian conservan su confirmación). Los años
 * anteriores no se tocan.
 */
async function syncCurrentRateYear(
    tx: Tx,
    args: { clientId: string; organizationId: string; profile: IibbProfileData; actorProfileId?: string | null; fiscalYear?: number },
): Promise<void> {
    const { clientId, organizationId, profile } = args;
    const fiscalYear = args.fiscalYear ?? currentFiscalYear();
    const desired: RateYearValue[] = fiscalActivities(profile.activities, profile.registration, profile.jurisdictions.map(j=>j.code)).flatMap((a) =>
        a.rates.map((r) => {
            let rate: Prisma.Decimal | null = null;
            if (r.rate !== null) {
                const parsed = parseRate(r.rate);
                if (!parsed.ok) throw new Error("alícuota inválida tras la validación");
                rate = parsed.value;
            }
            return { jurisdictionCode: r.jurisdiction, activityCode: a.code, rate, treatment: r.treatment, rateOrigin: r.origin, ruleRef: r.ruleRef, minimumAmount: r.minimum == null ? null : new Prisma.Decimal(r.minimum), additionalLabel: r.additional?.label ?? null, additionalRate: r.additional ? additionalDecimal(r.additional.rate) : null };
        }),
    );
    const existing = await tx.clientIibbRateYear.findMany({
        where: { clientId, organizationId, fiscalYear },
        select: { id: true, jurisdictionCode: true, activityCode: true, rate: true, treatment: true, rateOrigin: true, ruleRef: true, minimumAmount: true, additionalLabel: true, additionalRate: true },
    });
    const { remove, create } = diffRateYear(existing, desired);
    if (remove.length > 0) await tx.clientIibbRateYear.deleteMany({ where: { id: { in: remove }, clientId, organizationId } });
    if (create.length > 0) {
        await tx.clientIibbRateYear.createMany({
            data: create.map((c) => ({ ...c, organizationId, clientId, fiscalYear, confirmedById: args.actorProfileId ?? null })),
        });
    }
}
