"use server";

import { redirect } from "next/navigation";

import { getSupabaseServerClient } from "@/lib/supabase/server";
import { isSupabaseConfigError } from "@/lib/supabase/env";
import { sanitizeNext } from "@/lib/auth/origin";
import { PASSKEY_UNAVAILABLE, passkeyMessage } from "@/lib/auth/passkey";

export interface LoginState {
  error: string | null;
}

/**
 * Inicio de sesión con correo + contraseña. NO hay registro público: solo
 * `signInWithPassword`. El mensaje de error es genérico (no revela si el
 * correo existe). El destino post-login se limita a un path interno.
 */
export async function loginAction(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const next = sanitizeNext(
    typeof formData.get("next") === "string" ? (formData.get("next") as string) : null,
  );

  if (!email || !password) {
    return { error: "Ingresá tu correo y contraseña." };
  }

  let signInError: unknown = null;
  try {
    const supabase = await getSupabaseServerClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    signInError = error;
  } catch (err) {
    if (isSupabaseConfigError(err)) {
      return { error: "El servicio de autenticación no está disponible en este momento." };
    }
    return { error: "No se pudo iniciar sesión. Probá de nuevo en unos minutos." };
  }

  if (signInError) {
    return { error: "Credenciales inválidas." };
  }

  redirect(next);
}

/** Paso 1 de «Entrar con Face ID»: pide el desafío. No necesita correo ni revela si hay una cuenta. */
export async function startPasskeyLogin() {
  try {
    const { data, error } = await (await getSupabaseServerClient()).auth.passkey.startAuthentication();
    if (error || !data) return { error: passkeyMessage(error) };
    return { error: null, challengeId: data.challenge_id, options: data.options };
  } catch {
    return { error: PASSKEY_UNAVAILABLE };
  }
}

/** Paso 2: Supabase verifica la firma del teléfono y recién ahí se crea la sesión. */
export async function finishPasskeyLogin(challengeId: string, credential: PublicKeyCredentialJSON, next: string) {
  try {
    const { data, error } = await (await getSupabaseServerClient()).auth.passkey.verifyAuthentication({ challengeId, credential });
    if (error || !data?.session) return { error: passkeyMessage(error) };
    return { error: null, next: sanitizeNext(typeof next === "string" ? next : null) };
  } catch {
    return { error: PASSKEY_UNAVAILABLE };
  }
}
