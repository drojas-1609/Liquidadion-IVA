import Link from "next/link";
import { AccessNotice } from "@/app/_components/access-notice";
import { clientScopeWhere, guardPage, requireAuthenticatedProfile, requireOrganizationRole, resolveActiveOrganization } from "@/lib/auth/authz";
import { ForbiddenError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { dispatchEnabled, today } from "@/lib/client-dispatch";
import { pendingDues } from "@/lib/tax-due";
import { DuePayments } from "./_components/due-payments";

export const dynamic = "force-dynamic";

export default async function Home() {
  const guard = await guardPage(async () => {
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    // Sin el módulo de IVA el inicio se ve igual, sin la lista de pagos.
    const access = await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: "IVA" }).catch((error) => { if (error instanceof ForbiddenError) return null; throw error; });
    return { rows: access ? await pendingDues(organizationId, clientScopeWhere(access)) : [], sends: dispatchEnabled(organizationId), role: access?.role ?? "VIEWER" };
  });
  if (!guard.ok) return <AccessNotice notice={guard.notice} />;
  const { rows, sends, role } = guard.data;
  return (
    <div className="container">
      <header style={{ marginBottom: "var(--spacing-xl)" }}>
        <h1 style={{ marginBottom: "var(--spacing-sm)" }}>
          Dashboard
        </h1>
        <p className="muted">Bienvenido al sistema de liquidación de impuestos.</p>
      </header>

      <DuePayments rows={rows} today={today()} sends={sends} canSend={roleAllows(ROLES_CONFIG, role)} canEdit={roleAllows(ROLES_UPDATE, role)} showClient />

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "var(--spacing-lg)" }}>
        <div className="card">
          <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Clientes</h3>
          <p style={{ marginBottom: "var(--spacing-lg)", color: "var(--secondary)" }}>
            Gestiona tus clientes y sus datos fiscales.
          </p>
          <Link href="/clients" className="btn btn-primary">
            Ver Clientes
          </Link>
        </div>

        <div className="card">
          <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Liquidaciones Recientes</h3>
          <p style={{ marginBottom: "var(--spacing-lg)", color: "var(--secondary)" }}>
            Accede a las últimas liquidaciones generadas.
          </p>
          <button className="btn btn-secondary">Ver Historial</button>
        </div>
      </div>
    </div>
  );
}
