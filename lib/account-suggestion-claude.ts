import "server-only";
import { buildSuggestionRequest, parseSuggestionResponse, type AccountSuggestion, type SuggestionInput } from "./account-suggestion";

/**
 * Llamada a la API de Claude (Anthropic Messages API) para la sugerencia de
 * cuentas. La clave la carga el estudio en las variables de entorno del sitio
 * (ANTHROPIC_API_KEY); nunca se pide ni se muestra en la app. Modelo
 * configurable con ANTHROPIC_MODEL.
 */
export const DEFAULT_SUGGESTION_MODEL = "claude-sonnet-5-5";
const ENDPOINT = "https://api.anthropic.com/v1/messages";
const TIMEOUT_MS = 25_000;

export type SuggestionOutcome =
    | { status: "OK"; suggestion: AccountSuggestion; model: string }
    | { status: "NO_MATCH" }
    | { status: "NOT_CONFIGURED" }
    | { status: "ERROR"; code: "TIMEOUT" | "UNAVAILABLE" | "AUTH" | "RATE_LIMIT" | "INVALID_RESPONSE" };

export function suggestionConfig(env: NodeJS.ProcessEnv = process.env): { apiKey: string; model: string } | null {
    const apiKey = env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) return null;
    const model = env.ANTHROPIC_MODEL?.trim() || DEFAULT_SUGGESTION_MODEL;
    return { apiKey, model };
}

export async function suggestAccounts(
    input: SuggestionInput,
    deps: { config: { apiKey: string; model: string } | null; fetchImpl?: typeof fetch },
): Promise<SuggestionOutcome> {
    if (!deps.config) return { status: "NOT_CONFIGURED" };
    const fetchImpl = deps.fetchImpl ?? fetch;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res: Response;
    try {
        res = await fetchImpl(ENDPOINT, {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": deps.config.apiKey, "anthropic-version": "2023-06-01" },
            body: JSON.stringify({ model: deps.config.model, ...buildSuggestionRequest(input) }),
            signal: ctrl.signal,
        });
    } catch (e) {
        return { status: "ERROR", code: (e as { name?: string })?.name === "AbortError" ? "TIMEOUT" : "UNAVAILABLE" };
    } finally {
        clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) return { status: "ERROR", code: "AUTH" };
    if (res.status === 429) return { status: "ERROR", code: "RATE_LIMIT" };
    if (!res.ok) return { status: "ERROR", code: "UNAVAILABLE" };
    const body: unknown = await res.json().catch(() => null);
    if (body === null) return { status: "ERROR", code: "INVALID_RESPONSE" };
    const suggestion = parseSuggestionResponse(body, input);
    return suggestion ? { status: "OK", suggestion, model: deps.config.model } : { status: "NO_MATCH" };
}
