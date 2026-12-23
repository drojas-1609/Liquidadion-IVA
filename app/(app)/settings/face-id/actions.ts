"use server";

import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getAuthClaims } from "@/lib/auth/claims";
import { PASSKEY_UNAVAILABLE, passkeyMessage } from "@/lib/auth/passkey";

const NO_SESSION = "Tu sesión venció. Volvé a ingresar.";

/** Pide de nuevo la contraseña: un equipo que quedó abierto no alcanza para sumar un acceso permanente. */
export async function startPasskeyRegistration(password: string) {
  try {
    const claims = await getAuthClaims();
    if (!claims?.email) return { error: NO_SESSION };
    const { auth } = await getSupabaseServerClient();
    const login = await auth.signInWithPassword({ email: claims.email, password: String(password ?? "") });
    if (login.error || login.data.user?.id !== claims.sub) return { error: "La contraseña no es correcta." };
    const { data, error } = await auth.passkey.startRegistration();
    if (error || !data) return { error: passkeyMessage(error) };
    return { error: null, challengeId: data.challenge_id, options: data.options };
  } catch {
    return { error: PASSKEY_UNAVAILABLE };
  }
}

export async function finishPasskeyRegistration(challengeId: string, credential: PublicKeyCredentialJSON) {
  try {
    if (!(await getAuthClaims())) return { error: NO_SESSION };
    const { error } = await (await getSupabaseServerClient()).auth.passkey.verifyRegistration({ challengeId, credential });
    return { error: error ? passkeyMessage(error) : null };
  } catch {
    return { error: PASSKEY_UNAVAILABLE };
  }
}

/** Supabase sólo borra accesos de la persona de la sesión. */
export async function removePasskey(passkeyId: string) {
  try {
    if (!(await getAuthClaims())) return { error: NO_SESSION };
    const { error } = await (await getSupabaseServerClient()).auth.passkey.delete({ passkeyId });
    return { error: error ? "No se pudo quitar el acceso. Probá de nuevo." : null };
  } catch {
    return { error: "No se pudo quitar el acceso. Probá de nuevo." };
  }
}
