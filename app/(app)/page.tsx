import Link from "next/link";
import { redirect } from "next/navigation";
import { AccessNotice } from "@/app/_components/access-notice";
import { clientScopeWhere, guardPage, requireAuthenticatedProfile, requireOrganizationRole, resolveActiveOrganization } from "@/lib/auth/authz";
import { ForbiddenError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { unregisteredVouchers } from "@/lib/arca-billing/issue";
import { requirePortal } from "@/lib/billing-portal";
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
    return { unregistered: access ? await unregisteredVouchers(clientScopeWhere(access)) : [], rows: access ? await pendingDues(organizationId, clientScopeWhere(access)) : [], sends: dispatchEnabled(organizationId), role: access?.role ?? "VIEWER" };
  });
  if (!guard.ok) {
    // El cliente que emite sus comprobantes entra con el mismo ingreso y va a su pantalla.
    if (guard.notice === "no-organization" && (await guardPage(requirePortal)).ok) redirect("/facturacion");
    return <AccessNotice notice={guard.notice} />;
  }
  const { unregistered, rows, sends, role } = guard.data;
  return (
    <div className="container">
      <header style={{ marginBottom: "var(--spacing-xl)" }}>
        <h1 style={{ marginBottom: "var(--spacing-sm)" }}>
          Inicio
        </h1>
        <p className="muted">Elegí un cliente en el buscador de arriba o entrá a la lista completa.</p>
      </header>

      {unregistered.length > 0 && <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
        <h2 style={{ fontSize: "1.25rem" }}>Comprobantes emitidos que faltan en Ventas</h2>
        <p>ARCA los autorizó, pero su mes está cerrado o no está creado. Hasta registrarlos no entran en la liquidación.</p>
        <ul>{unregistered.map((c) => <li key={c.id}><Link href={`/client/${c.id}/emision`}>{c.name}</Link> · {c.count}</li>)}</ul>
      </section>}

      <DuePayments rows={rows} today={today()} sends={sends} canSend={roleAllows(ROLES_CONFIG, role)} canEdit={roleAllows(ROLES_UPDATE, role)} showClient />

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "var(--spacing-lg)" }}>
        <div className="card">
          <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Clientes</h3>
          <p style={{ marginBottom: "var(--spacing-lg)", color: "var(--secondary)" }}>
            Fichas, impuestos y contabilidad de cada cliente.
          </p>
          <Link href="/clients" className="btn btn-primary">
            Ver clientes
          </Link>
        </div>

        <div className="card">
          <h3 style={{ fontSize: "1.25rem", marginBottom: "var(--spacing-md)" }}>Configuración</h3>
          <p style={{ marginBottom: "var(--spacing-lg)", color: "var(--secondary)" }}>
            Usuarios, respaldo en Drive, contadores que firman e índices.
          </p>
          <Link href="/settings" className="btn btn-secondary">
            Abrir configuración
          </Link>
        </div>
      </div>
    </div>
  );
}
