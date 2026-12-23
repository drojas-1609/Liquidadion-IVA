import Link from "next/link";

import { AccessNotice } from "@/app/_components/access-notice";
import { guardPage, requireAuthenticatedProfile } from "@/lib/auth/authz";
import { passkeyMessage } from "@/lib/auth/passkey";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { FaceIdManager } from "./face-id-manager";

export const dynamic = "force-dynamic";

// Configuración → Face ID: cada persona administra sólo sus propios accesos.
export default async function FaceIdPage() {
  const guard = await guardPage(async () => {
    await requireAuthenticatedProfile();
    return (await getSupabaseServerClient()).auth.passkey.list();
  });
  if (!guard.ok) return <AccessNotice notice={guard.notice} />;
  const { data, error } = guard.data;
  const day = (value?: string) => value && new Date(value).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
  return (
    <div className="container" style={{ maxWidth: "600px" }}>
      <div style={{ marginBottom: "var(--spacing-lg)" }}>
        <Link href="/settings" style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
          &larr; Volver a Configuración
        </Link>
        <h1>Entrar con Face ID o huella</h1>
        <p className="muted">Tu cara o tu huella no salen del teléfono. La contraseña sigue funcionando.</p>
      </div>
      {error
        ? <p className="card" role="alert">{passkeyMessage(error)}</p>
        : <FaceIdManager passkeys={(data ?? []).map((p) => ({ id: p.id, name: p.friendly_name || "Llave de acceso", created: day(p.created_at) ?? "", used: day(p.last_used_at) ?? null }))} />}
    </div>
  );
}
