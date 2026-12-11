import { timingSafeEqual } from "node:crypto";

/** Ruta interna que llama la tarea programada netlify/functions/drive-backup-flush. */
export const DRIVE_BACKUP_CRON_PATH = "/api/internal/drive-backup";

/**
 * ¿El encabezado Authorization trae el token de la tarea de respaldo a Drive?
 * Lo usan proxy.ts (para dejarla pasar sin sesión de usuario) y la propia ruta.
 * Exige DRIVE_BACKUP_CRON_TOKEN de 32 caracteres o más y compara en tiempo constante.
 */
export function driveBackupCronAuthorized(authorization: string | null): boolean {
    const expected = process.env.DRIVE_BACKUP_CRON_TOKEN ?? "";
    const got = (authorization ?? "").replace(/^Bearer /, "");
    if (expected.length < 32 || got.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}
