import "server-only";
import { defaultLookupDeps, lookupCuit, type CuitLookupResult } from "./service";
import { productionLookup } from "./production-lookup";
import { ARCA_LOOKUP_LIMITS, arcaLookupLimiter } from "./rate-limit";
import type { ActivityLookup, ActivityLookupResult } from "../counterparty-sync";
import { recordDataFromArca } from "../counterparty-input";
import { requireOrganizationRole } from "../auth/authz";
import { ROLES_CREATE } from "../auth/roles";

/**
 * ¿Puede esta persona consultar el padrón? Mismo permiso que la consulta desde
 * la ficha (rol de alta + módulo ARCA_PADRON). Sin él, las fichas se crean igual
 * y quedan pendientes: no se consume el cupo del estudio.
 */
export async function canLookupArcaPadron(profileId: string, organizationId: string): Promise<boolean> {
    try {
        await requireOrganizationRole(profileId, organizationId, ROLES_CREATE, { module: "ARCA_PADRON" });
        return true;
    } catch {
        return false;
    }
}

/**
 * Consulta de actividades para las fichas automáticas, con las MISMAS barreras
 * que la consulta desde la ficha (app/api/arca/cuit-lookup): en producción,
 * interruptor y habilitación de la organización, cupos compartidos y auditoría
 * (lib/arca-padron/production-lookup); fuera de producción, el límite por
 * instancia. La homologación sólo admite CUIT de prueba: no consulta fichas reales.
 */
export function arcaActivityLookup(scope: { profileId: string; organizationId: string }): ActivityLookup {
    const deps = defaultLookupDeps();
    return async (cuit) => {
        if (!deps.config.configured || deps.allowedCuits) return { kind: "STOP", reason: "NOT_CONFIGURED" };
        let result: CuitLookupResult;
        if (deps.production) {
            const out = await productionLookup({ profileId: scope.profileId, organizationId: scope.organizationId, cuit }, deps);
            if (out.kind === "RATE_LIMITED") return { kind: "STOP", reason: "RATE_LIMITED" };
            if (out.kind === "NOT_ENABLED") return { kind: "STOP", reason: "NOT_CONFIGURED" };
            if (out.kind !== "LOOKUP") return { kind: "STOP", reason: "UNAVAILABLE" };
            result = out.result;
        } else {
            const ok = arcaLookupLimiter.tryConsume([
                { key: `p:${scope.profileId}`, rule: ARCA_LOOKUP_LIMITS.perProfile },
                { key: `o:${scope.organizationId}`, rule: ARCA_LOOKUP_LIMITS.perOrganization },
            ], Date.now());
            if (!ok) return { kind: "STOP", reason: "RATE_LIMITED" };
            result = await lookupCuit(cuit, deps);
        }
        return activityResultOf(result);
    };
}

export function activityResultOf(result: CuitLookupResult): ActivityLookupResult {
    switch (result.status) {
        case "FOUND":
            return { kind: "FOUND", activities: result.person.activities.slice(0, 20).map((a, i) => ({ code: a.code, description: a.description, order: i + 1 })), data: recordDataFromArca(result.person) };
        case "NOT_FOUND":
        case "INVALID_CUIT":
            return { kind: "NOT_FOUND" };
        case "NOT_CONFIGURED":
            return { kind: "STOP", reason: "NOT_CONFIGURED" };
        case "RETRY_LATER":
            return { kind: "STOP", reason: "UNAVAILABLE" };
        case "ERROR":
            return result.code === "AUTH" || result.code === "STORE_UNAVAILABLE" ? { kind: "STOP", reason: "UNAVAILABLE" } : { kind: "ERROR" };
    }
}
