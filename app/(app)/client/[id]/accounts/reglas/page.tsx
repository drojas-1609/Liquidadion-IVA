import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { DEFAULT_COUNTERPART, DEFAULT_PURCHASE_RULES, resolveCandidate } from "@/lib/account-rules-defaults";
import { accountLabel, buildActivityRows } from "@/lib/account-rules-screen";
import { AccountRulesEditor } from "./rules-editor";
import { DefaultRulesTable } from "./default-rules-table";

export const dynamic = "force-dynamic";

/**
 * Reglas para sugerir cuentas en la ficha de proveedores y clientes: las del
 * cliente (con prioridad) y la tabla por actividad, donde cada fila muestra la
 * cuenta vigente y, con permiso de edición, se cambia ahí mismo (guarda una
 * regla del cliente con ese prefijo).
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
        return a ? accountLabel(a) : null;
    };
    const options = accounts.map((a) => ({ code: a.code, label: accountLabel(a) }));
    const rows = buildActivityRows(DEFAULT_PURCHASE_RULES, accounts, rules);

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
                <AccountRulesEditor clientId={id} canEdit={canEdit} accounts={options}
                    rules={rules.map((r) => ({ ...r, accountLabel: byCode.has(r.accountCode) ? `${r.accountCode} · ${byCode.get(r.accountCode)}` : `${r.accountCode} (no está en el plan o no es imputable)` }))} />
            )}

            <section style={{ marginTop: "var(--spacing-lg)" }}>
                <h2>Cuenta de compras por actividad (proveedores)</h2>
                <p className="muted text-sm">Tabla predeterminada del estudio para los planes modelo; gana el prefijo más largo. Con «Editar» elegís otra cuenta del plan del cliente para ese prefijo: se guarda como regla del cliente y las demás filas no cambian.</p>
                <DefaultRulesTable clientId={id} canEdit={canEdit} accounts={options} rows={rows} />
                <p className="text-sm">
                    Contrapartida predeterminada: proveedores → {resolve(DEFAULT_COUNTERPART.PURCHASES.accounts) ?? "sin cuenta en el plan"}; clientes → {resolve(DEFAULT_COUNTERPART.SALES.accounts) ?? "sin cuenta en el plan"}.
                </p>
            </section>
        </div>
    );
}
