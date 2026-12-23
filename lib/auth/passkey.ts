/** Mensajes y soporte de «Entrar con Face ID» (llaves de acceso). Sirve en el servidor y en el navegador. */

export const PASSKEY_UNAVAILABLE = "Face ID no está disponible en este momento. Entrá con tu contraseña.";

/** Traduce el código de error de Supabase sin revelar nada de la cuenta. */
export function passkeyMessage(error: unknown): string {
  switch ((error as { code?: string } | null)?.code) {
    case "passkey_disabled": return "Face ID todavía no está habilitado en el sistema. Entrá con tu contraseña.";
    case "webauthn_credential_not_found": return "Este acceso con Face ID ya no está activo. Entrá con tu contraseña y activalo de nuevo desde Configuración.";
    case "webauthn_challenge_not_found":
    case "webauthn_challenge_expired": return "Se venció el tiempo para confirmar. Probá de nuevo.";
    case "webauthn_credential_exists": return "Este teléfono ya tiene Face ID activado.";
    case "too_many_passkeys": return "Llegaste al máximo de accesos con Face ID. Quitá uno que ya no uses.";
    default: return PASSKEY_UNAVAILABLE;
  }
}

/** Errores que da el propio teléfono al confirmar. */
export function deviceMessage(error: unknown): string {
  switch ((error as { name?: string } | null)?.name) {
    case "NotAllowedError": return "No se confirmó con Face ID. Probá de nuevo o entrá con tu contraseña.";
    case "InvalidStateError": return "Este teléfono ya tiene Face ID activado.";
    default: return PASSKEY_UNAVAILABLE;
  }
}

export function passkeySupported(): boolean {
  return typeof PublicKeyCredential !== "undefined" && typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function";
}
