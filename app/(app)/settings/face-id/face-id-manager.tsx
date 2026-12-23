"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { deviceMessage, passkeySupported } from "@/lib/auth/passkey";
import { finishPasskeyRegistration, removePasskey, startPasskeyRegistration } from "./actions";

const noSubscribe = () => () => {};
type Passkey = { id: string; name: string; created: string; used: string | null };

export function FaceIdManager({ passkeys }: { passkeys: Passkey[] }) {
  const router = useRouter();
  const supported = useSyncExternalStore(noSubscribe, passkeySupported, () => true);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function run(work: () => Promise<string | null>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const error = await work();
      setMessage(error ? { text: error, ok: false } : { text: done, ok: true });
      if (!error) router.refresh();
    } catch (error) {
      setMessage({ text: deviceMessage(error), ok: false });
    }
    setBusy(false);
  }

  const activate = () => run(async () => {
    const start = await startPasskeyRegistration(password);
    if (!start.options) return start.error;
    setPassword("");
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(start.options as PublicKeyCredentialCreationOptionsJSON);
    const credential = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential;
    return (await finishPasskeyRegistration(start.challengeId, credential.toJSON() as PublicKeyCredentialJSON)).error;
  }, "Listo. La próxima vez tocá «Entrar con Face ID o huella».");

  return (
    <>
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "card" : "card text-error"} style={{ marginBottom: "var(--spacing-lg)" }}>{message.text}</p>}
      <form className="card" style={{ marginBottom: "var(--spacing-lg)" }} onSubmit={(e) => { e.preventDefault(); void activate(); }}>
        <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Activar en este equipo</h2>
        {supported ? (
          <>
            <label htmlFor="face-id-password" style={{ display: "block", margin: "var(--spacing-md) 0" }}>
              Tu contraseña actual
              <input id="face-id-password" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: "100%" }} />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Un momento…" : "Activar Face ID o huella"}</button>
          </>
        ) : <p>Este navegador no lo permite. Actualizá el teléfono y volvé a probar.</p>}
      </form>
      {passkeys.length > 0 && (
        <div className="card">
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Accesos activos</h2>
          <p className="muted">Si perdés un teléfono, quitá su acceso acá. Cambiar la contraseña no lo quita.</p>
          <ul style={{ listStyle: "none", padding: 0 }}>
            {passkeys.map((p) => (
              <li key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", marginTop: "var(--spacing-md)" }}>
                <span>{p.name}<br /><small className="muted">Activado el {p.created}{p.used ? ` · último ingreso ${p.used}` : ""}</small></span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Quitar ${p.name}`}
                  onClick={() => { if (window.confirm(`¿Quitar el acceso «${p.name}»?`)) void run(async () => (await removePasskey(p.id)).error, "Acceso quitado."); }}>Quitar</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
