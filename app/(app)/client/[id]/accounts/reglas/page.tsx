import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { DEFAULT_COUNTERPART, DEFAULT_PURCHASE_RULES, resolveCandidate } from "@/lib/account-rules-defaults";
import { AccountRulesEditor } from "./rules-editor";

export const dynamic = "force-dynamic";

/**
 * Reglas para sugerir cuentas en la ficha de proveedores y clientes: las del
 * cliente (editables, con prioridad) y la tabla predeterminada (solo lectura).
 */
export default async function AccountRulesPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const [accounts, rules] = await Promise.all([
            prisma.chartAccount.findMany({ where: { organizationId, clientId: id, imputable: true, active: true }, select: { code: true, name: true }, orderBy: { code: "asc" } }),
            prisma.clientAccountRule.findMany({ where: { organizationId, clientId: id }, select: { id: true, category: true, activityPrefix: true, field: true, accountCode: true }, orderBy: [{ category: "asc" }, { field: "asc" }, { activityPrefix: "asc" }] }),
        ]);
        return { clientName: client.name, accounts, rules, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, accounts, rules, canEdit } = guard.data;
    const byCode = new Map(accounts.map((a) => [a.code, a.name]));
    const resolve = (names: string[]) => {
        const a = resolveCandidate(names, accounts);
        return a ? `${a.code} · ${a.name}` : null;
    };

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/accounts`} style={{ color: "var(--secondary)", fontSize: "0.875rem", display: "inline-block", marginBottom: "var(--spacing-xs)" }}>
                    &larr; Plan de cuentas
                </Link>
                <h1>Reglas de cuentas por actividad</h1>
                <p className="muted">
                    {clientName} · se usan en «Sugerir cuentas» de la ficha de proveedores y clientes, según las actividades de ARCA (código CLAE, F.883).
                    Orden: reglas del cliente → fichas anteriores con la misma actividad → tabla predeterminada → coincidencia de palabras. La sugerencia nunca se guarda sola.
                </p>
            </div>

            {accounts.length === 0 ? (
                <p className="muted">El cliente no tiene cuentas imputables. Aplicá un plan de cuentas modelo primero.</p>
            ) : (
                <AccountRulesEditor clientId={id} canEdit={canEdit} accounts={accounts.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}` }))}
                    rules={rules.map((r) => ({ ...r, accountLabel: byCode.has(r.accountCode) ? `${r.accountCode} · ${byCode.get(r.accountCode)}` : `${r.accountCode} (no está en el plan o no es imputable)` }))} />
            )}

            <section style={{ marginTop: "var(--spacing-lg)" }}>
                <h2>Tabla predeterminada (proveedores · cuenta de compras)</h2>
                <p className="muted text-sm">Propuesta del estudio para los planes modelo. Gana el prefijo más largo. Para cambiar una fila, cargá una regla del cliente con el mismo prefijo.</p>
                <table className="table">
                    <thead><tr><th>Prefijo</th><th>Rubro</th><th>Cuentas candidatas (por nombre)</th><th>Cuenta en el plan del cliente</th></tr></thead>
                    <tbody>
                        {[...DEFAULT_PURCHASE_RULES].sort((a, b) => a.prefix.localeCompare(b.prefix)).map((r) => {
                            const acc = resolve(r.accounts);
                            return (
                                <tr key={r.prefix}>
                                    <td>{r.prefix}</td>
                                    <td>{r.label}</td>
                                    <td className="text-sm">{r.accounts.join(" → ")}</td>
                                    <td>{acc ?? <span className="muted">No hay en el plan una cuenta «{r.accounts.join("» ni «")}»</span>}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
                <p className="text-sm">
                    Contrapartida predeterminada: proveedores → {resolve(DEFAULT_COUNTERPART.PURCHASES.accounts) ?? "sin cuenta en el plan"}; clientes → {resolve(DEFAULT_COUNTERPART.SALES.accounts) ?? "sin cuenta en el plan"}.
                </p>
            </section>
        </div>
    );
}
