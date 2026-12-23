import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { reconciliationReport } from "@/lib/bank-statements/reconciliation-report";

export const dynamic = "force-dynamic";
const KIND = { BANK: "Banco", WALLET: "Billetera", CARD: "Tarjeta de crédito" } as const;

/** Reporte de conciliación: saldo de extractos y resúmenes vs. saldo contable al cierre del mes. */
export default async function ReconciliationReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<{ mes?: string }> }) {
    const { id } = await params;
    const sp = (await searchParams) ?? {};
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const last = await prisma.bankMovement.findFirst({ where: { organizationId, clientId: id }, orderBy: { date: "desc" }, select: { date: true } });
        const ym = sp.mes && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.mes) ? sp.mes : (last?.date ?? new Date()).toISOString().slice(0, 7);
        return { clientName: client.name, ym, rows: await reconciliationReport(prisma, { organizationId, clientId: id }, ym) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, ym, rows } = guard.data;
    const [y, m] = ym.split("-");
    return (
        <div className="container">
            <Link href={`/client/${id}/conciliacion`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Conciliación bancaria</Link>
            <h1>Reporte de conciliación · {m}/{y}</h1>
            <p className="muted">{clientName} · al último día del mes: saldo según los extractos (bancos y billeteras) o los resúmenes (tarjetas: total a pagar en pesos más los dólares al tipo de cambio cargado) contra el saldo contable de la cuenta del plan en el libro diario.</p>
            <form method="get" style={{ display: "flex", gap: "var(--spacing-md)", alignItems: "flex-end", margin: "var(--spacing-md) 0" }}>
                <label>Mes<br /><input type="month" name="mes" defaultValue={ym} /></label>
                <button type="submit" className="btn btn-secondary">Ver</button>
                <a className="btn btn-secondary" href={`/api/clients/${id}/conciliacion-report?mes=${ym}`}>Descargar Excel</a>
            </form>
            {rows.length === 0 ? <p className="muted">Todavía no hay extractos ni resúmenes cargados.</p> : (
                <table className="table">
                    <thead><tr><th>Cuenta del plan</th><th>Cuentas</th><th style={{ textAlign: "right" }}>Según extractos</th><th style={{ textAlign: "right" }}>Contable</th><th style={{ textAlign: "right" }}>Diferencia</th><th>Observaciones</th></tr></thead>
                    <tbody>
                        {rows.map((r) => (
                            <tr key={r.chartAccountCode}>
                                <td>{r.chartAccountCode} · {r.chartAccountName}<div className="text-sm muted">{KIND[r.kind]}</div></td>
                                <td className="text-sm">{r.accounts.map((a) => <div key={a.id}><Link href={`/client/${id}/conciliacion/${a.id}/${ym}`}>{a.label}</Link> · {a.entryNumber ? `asiento N° ${a.entryNumber}` : a.hasData ? "sin asiento del mes" : "sin datos"}</div>)}</td>
                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{r.statementBalance ? formatMoney(r.statementBalance.toString()) : "—"}</td>
                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{formatMoney(r.ledgerBalance.toString())}</td>
                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{r.difference === null ? "—" : r.difference.isZero() ? "✓ 0,00" : <strong>{formatMoney(r.difference.toString())}</strong>}</td>
                                <td className="text-sm">{r.hints.join(" · ") || "—"}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
