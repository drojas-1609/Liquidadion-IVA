import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { FilterTable } from "@/app/(app)/_components/column-filters";
import { counterpartyBalances } from "@/lib/accounting/counterparty-balances";

export const dynamic = "force-dynamic";

/** Saldos de proveedores y clientes por ficha (libros por ficha + pagos y cobros conciliados). */
export default async function CounterpartyBalancesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ hasta?: string }> }) {
    const { id } = await params;
    const sp = (await searchParams) ?? {};
    const until = sp.hasta && /^\d{4}-\d{2}-\d{2}$/.test(sp.hasta) ? new Date(`${sp.hasta}T00:00:00.000Z`) : undefined;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        return { clientName: client.name, rows: await counterpartyBalances(prisma, { organizationId, clientId: id }, { until }) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, rows } = guard.data;
    const byAccount = new Map<string, typeof rows>();
    for (const r of rows) byAccount.set(`${r.accountCode} · ${r.accountName}`, [...(byAccount.get(`${r.accountCode} · ${r.accountName}`) ?? []), r]);

    return (
        <div className="container">
            <Link href={`/client/${id}/contrapartes`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Proveedores y clientes</Link>
            <h1>Saldos por ficha</h1>
            <p className="muted">
                {clientName} · saldo de cada proveedor y cliente según el libro diario: asientos del libro de compras y de ventas por ficha y pagos y cobros conciliados.
                Proveedores: saldo acreedor = lo que se les debe. Deudores: saldo deudor = lo que nos deben.
            </p>
            <form style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "flex-end", margin: "var(--spacing-md) 0" }}>
                <label>Hasta<br /><input type="date" name="hasta" defaultValue={sp.hasta ?? ""} /></label>
                <button type="submit" className="btn btn-secondary">Ver</button>
            </form>
            {rows.length === 0 ? <p className="muted">Todavía no hay asientos con fichas. Generá el libro de compras y de ventas por ficha en Contabilidad → Libro diario.</p> : [...byAccount].map(([account, list]) => (
                <section key={account} className="card" style={{ marginTop: "var(--spacing-md)" }}>
                    <h2 style={{ marginTop: 0 }}>{account}</h2>
                    <FilterTable className="table table-cards" label={account} empty="Todas las fichas tienen saldo cero."
                        columns={[{ key: "ficha", label: "Ficha" }, { key: "documento", label: "Documento" }, { key: "debe", label: "Debe", kind: "amount", num: true }, { key: "haber", label: "Haber", kind: "amount", num: true }, { key: "saldo", label: "Saldo", kind: "amount", num: true }, { key: "sentido", label: "Sentido", kind: "options" }]}
                        rows={list.filter((r) => !r.balance.isZero()).map((r) => ({ id: r.counterpartyId, cells: {
                            ficha: r.name, documento: r.docNumber, debe: formatMoney(r.debit.toString()), haber: formatMoney(r.credit.toString()), saldo: formatMoney(r.balance.abs().toString()), sentido: r.balance.isNegative() ? "Acreedor" : "Deudor",
                        }, node: (
                                <tr>
                                    <td data-label="Ficha">{r.name}</td><td data-label="Documento">{r.docNumber}</td>
                                    <td className="num" data-label="Debe">{formatMoney(r.debit.toString())}</td>
                                    <td className="num" data-label="Haber">{formatMoney(r.credit.toString())}</td>
                                    <td className="num" data-label="Saldo"><strong>{formatMoney(r.balance.abs().toString())}</strong></td>
                                    <td data-label="Sentido">{r.balance.isNegative() ? "Acreedor" : "Deudor"}</td>
                                </tr>
                            ) }))} />
                    <p className="text-sm muted">{list.filter((r) => r.balance.isZero()).length} fichas con saldo cero no se muestran.</p>
                </section>
            ))}
        </div>
    );
}
