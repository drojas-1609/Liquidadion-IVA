import { timingSafeEqual } from "node:crypto";

/** Ruta interna que llama la tarea diaria de índices FACPCE (sin sesión de usuario). */
export const FACPCE_INDEX_CRON_PATH = "/api/internal/facpce-index";

/**
 * Autoriza la tarea programada de índices FACPCE: «Bearer <FACPCE_INDEX_CRON_TOKEN>»,
 * con un secreto de 32 caracteres o más. La usan proxy.ts (para dejarla pasar
 * sin sesión) y la propia ruta (defensa en profundidad).
 */
export function facpceCronAuthorized(authorization: string | null): boolean {
    const secret = process.env.FACPCE_INDEX_CRON_TOKEN;
    if (!secret || secret.length < 32 || !authorization?.startsWith("Bearer ")) return false;
    const received = Buffer.from(authorization.slice(7));
    const expected = Buffer.from(secret);
    return received.length === expected.length && timingSafeEqual(received, expected);
}
