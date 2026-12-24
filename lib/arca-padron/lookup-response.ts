import "server-only";
import { NextResponse } from "next/server";
import { normalizeCuit } from "@/lib/cuit";
import { ValidationError } from "@/lib/auth/errors";
import { defaultLookupDeps, lookupCuit, type CuitLookupResult } from "@/lib/arca-padron/service";
import { productionLookup } from "@/lib/arca-padron/production-lookup";
import { ARCA_LOOKUP_LIMITS, arcaLookupLimiter } from "@/lib/arca-padron/rate-limit";
import { ARCA_NOT_CONFIGURED_MESSAGE } from "@/lib/arca-lookup-client";

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

const ERROR_RESPONSES = {
    TIMEOUT: { status: 504, code: "ARCA_TIMEOUT", message: "ARCA no respondió a tiempo. Podés reintentar o completar los datos manualmente." },
    UNAVAILABLE: { status: 502, code: "ARCA_UNAVAILABLE", message: "ARCA no está disponible. Podés reintentar o completar los datos manualmente." },
    AUTH: { status: 502, code: "ARCA_AUTH", message: "No se pudo autenticar la consulta ante ARCA. Completá los datos manualmente." },
    INVALID_RESPONSE: { status: 502, code: "ARCA_INVALID_RESPONSE", message: "ARCA devolvió una respuesta que no se pudo interpretar. Completá los datos manualmente." },
    STORE_UNAVAILABLE: { status: 503, code: "ARCA_CONTROL_UNAVAILABLE", message: "La consulta a ARCA no está disponible en este momento. Completá los datos manualmente." },
} as const;
const CONTROL_UNAVAILABLE = ERROR_RESPONSES.STORE_UNAVAILABLE;

const waitText = (seconds: number) => (seconds < 120 ? `${seconds} segundos` : `${Math.ceil(seconds / 60)} minutos`);
const errorJson = (status: number, code: string, message: string, retryAfterSeconds?: number, reference?: string) =>
    NextResponse.json(
        { error: { code, message, ...(reference ? { reference } : {}) } },
        { status, headers: retryAfterSeconds === undefined ? NO_STORE : { ...NO_STORE, "Retry-After": String(retryAfterSeconds) } },
    );

function lookupResponse(result: CuitLookupResult) {
    switch (result.status) {
        case "FOUND":
            return NextResponse.json(
                { status: "FOUND", cuit: result.cuit, source: result.source, consultedAt: result.consultedAt, person: result.person },
                { headers: NO_STORE },
            );
        case "NOT_FOUND":
            return NextResponse.json({ status: "NOT_FOUND", cuit: result.cuit }, { headers: NO_STORE });
        case "NOT_CONFIGURED":
            return NextResponse.json({ status: "NOT_CONFIGURED", message: ARCA_NOT_CONFIGURED_MESSAGE }, { headers: NO_STORE });
        case "INVALID_CUIT":
            throw new ValidationError(result.error, "cuit");
        case "RETRY_LATER":
            return errorJson(503, "ARCA_AUTH_PENDING", `La autenticación con ARCA está en espera. Intentá de nuevo en ${waitText(result.retryAfterSeconds)} o completá los datos manualmente.`, result.retryAfterSeconds);
        case "ERROR": {
            const e = ERROR_RESPONSES[result.code];
            const reference = result.stage ? `ARCA-${result.stage}-${result.code}` : undefined;
            const message = reference ? `${e.message} Referencia: ${reference}.` : e.message;
            return errorJson(e.status, e.code, message, undefined, reference);
        }
    }
}

/** Consulta del CUIT para quien ya pasó el control de acceso: validación, cupos, consulta y respuesta. */
export async function cuitLookupResponse({ profileId, organizationId }: { profileId: string; organizationId: string }, body: unknown): Promise<NextResponse> {
    const cuit = normalizeCuit(typeof body === "object" && body !== null ? (body as { cuit?: unknown }).cuit : undefined);
    if (!cuit.ok) throw new ValidationError(cuit.error, "cuit");

    const deps = defaultLookupDeps();
    if (deps.production) {
        const outcome = await productionLookup({ profileId, organizationId, cuit: cuit.value }, deps);
        switch (outcome.kind) {
            case "LOOKUP":
                return lookupResponse(outcome.result);
            case "NOT_ENABLED":
                console.warn("[arca-production] lookup blocked", "CONTROL_NOT_ENABLED");
                return lookupResponse({ status: "NOT_CONFIGURED" });
            case "RATE_LIMITED":
                return errorJson(429, "RATE_LIMITED", `Se alcanzó el cupo interno de consultas a ARCA del estudio. Intentá de nuevo en ${waitText(outcome.retryAfterSeconds)}.`, outcome.retryAfterSeconds);
            case "CONTROL_UNAVAILABLE":
            case "QUOTA_UNAVAILABLE":
            case "AUDIT_UNAVAILABLE":
                return errorJson(503, CONTROL_UNAVAILABLE.code, CONTROL_UNAVAILABLE.message);
        }
    }

    const allowed = arcaLookupLimiter.tryConsume(
        [
            { key: `p:${profileId}`, rule: ARCA_LOOKUP_LIMITS.perProfile },
            { key: `o:${organizationId}`, rule: ARCA_LOOKUP_LIMITS.perOrganization },
        ],
        Date.now(),
    );
    if (!allowed) {
        return NextResponse.json(
            { error: { code: "RATE_LIMITED", message: "Demasiadas consultas a ARCA. Esperá un minuto e intentá de nuevo." } },
            { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } },
        );
    }

    return lookupResponse(await lookupCuit(cuit.value, deps));
}
