"use client";

import Image from "next/image";
import { useActionState, useState, useSyncExternalStore } from "react";

import styles from "./login.module.css";
import { finishPasskeyLogin, loginAction, startPasskeyLogin, type LoginState } from "./actions";
import { deviceMessage, passkeySupported } from "@/lib/auth/passkey";

const INITIAL: LoginState = { error: null };
const noSubscribe = () => () => {};

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const canFaceId = useSyncExternalStore(noSubscribe, passkeySupported, () => false);
  const [faceId, setFaceId] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });

  async function enterWithFaceId() {
    setFaceId({ busy: true, error: null });
    try {
      const start = await startPasskeyLogin();
      if (!start.options) return setFaceId({ busy: false, error: start.error });
      const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.options as PublicKeyCredentialRequestOptionsJSON);
      const credential = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential;
      const end = await finishPasskeyLogin(start.challengeId, credential.toJSON() as PublicKeyCredentialJSON, next);
      if (!end.next) return setFaceId({ busy: false, error: end.error });
      window.location.assign(end.next);
    } catch (error) {
      setFaceId({ busy: false, error: deviceMessage(error) });
    }
  }

  return (
    <form action={formAction} className="card" style={{ width: "100%", maxWidth: "360px" }}>
      <header className={styles.brand}>
        <span className={styles.logo} aria-hidden="true">
          <Image src="/branding/dero-company-isotipo.png" alt="" width={146} height={140} />
        </span>
        <h1>Dero Company Gestión</h1>
        <p>Gestión integral para estudios contables</p>
      </header>

      <input type="hidden" name="next" value={next} />

      <label htmlFor="email" style={{ display: "block", marginBottom: "var(--spacing-md)" }}>
        <span style={{ display: "block", fontSize: "0.8rem", marginBottom: "var(--spacing-xs)" }}>
          Correo
        </span>
        <input
          id="email"
          className="input"
          type="email"
          name="email"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          style={{ width: "100%" }}
        />
      </label>

      <label htmlFor="password" style={{ display: "block", marginBottom: "var(--spacing-md)" }}>
        <span style={{ display: "block", fontSize: "0.8rem", marginBottom: "var(--spacing-xs)" }}>
          Contraseña
        </span>
        <input
          id="password"
          className="input"
          type="password"
          name="password"
          autoComplete="current-password"
          required
          style={{ width: "100%" }}
        />
      </label>

      {state.error && (
        <p className="text-error" style={{ fontSize: "0.85rem", marginBottom: "var(--spacing-md)" }}>
          {state.error}
        </p>
      )}

      <button type="submit" className="btn btn-primary" disabled={pending} style={{ width: "100%" }}>
        {pending ? "Ingresando…" : "Ingresar"}
      </button>

      {canFaceId && (
        <button type="button" className="btn btn-secondary" disabled={pending || faceId.busy} onClick={enterWithFaceId} style={{ width: "100%", marginTop: "var(--spacing-sm)" }}>
          {faceId.busy ? "Confirmando…" : "Entrar con Face ID o huella"}
        </button>
      )}
      {faceId.error && <p role="alert" className="text-error" style={{ fontSize: "0.85rem", marginTop: "var(--spacing-sm)" }}>{faceId.error}</p>}

      <p style={{ marginTop: "var(--spacing-md)", fontSize: "0.8rem" }}>
        <a href="/reset-password">¿Olvidaste tu contraseña?</a>
      </p>

      <div className={styles.studio}>
        <h2>Estudio Contable y Jurídico</h2>
        <p>Su tranquilidad es prioridad</p>
        <a href="https://www.derocompany.com.ar/" target="_blank" rel="noopener noreferrer">
          Conocé el estudio <span aria-hidden="true">↗</span><span className={styles.srOnly}>(abre en una pestaña nueva)</span>
        </a>
      </div>
    </form>
  );
}
