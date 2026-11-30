import "server-only";
import { defaultLookupDeps, lookupCuit, type CuitLookupResult } from "./service";
import { productionLookup } from "./production-lookup";
import { ARCA_LOOKUP_LIMITS, arcaLookupLimiter } from "./rate-limit";
import type { ActivityLookup, ActivityLookupResult } from "../counterparty-sync";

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
            return { kind: "FOUND", activities: result.person.activities.slice(0, 20).map((a) => ({ code: a.code, description: a.description })) };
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
