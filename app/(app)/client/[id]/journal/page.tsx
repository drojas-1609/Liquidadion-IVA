import {obligations} from "@/lib/accounting/receipts";
import {ReceiptPanel} from "../receipt-panel";
import { pendingDues } from "@/lib/tax-due";
import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError } from "@/lib/auth/errors";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { EECC_ENTRY_KINDS, JOURNAL_KIND_LABEL, totals, type JournalKind } from "@/lib/accounting/journal";
import { LOCKED_FY_STATUSES } from "@/lib/accounting/journal-service";
import { JournalActions, DeleteEntryButton } from "./journal-actions";
import { EditEntryButton, ManualEntryEditor } from "./manual-entry-editor";

export const dynamic = "force-dynamic";

const fmtDate = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("/");

export default async function JournalPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const client = await prisma.client.findFirst({
            where: { id, organizationId },
            select: {
                id: true, name: true,
                periods: { select: { id: true, month: true, year: true }, orderBy: [{ year: "desc" }, { month: "desc" }] },
                chartAccounts: { where: { imputable: true, active: true, code: { startsWith: "1.01." } }, select: { id: true, code: true, name: true, role: true }, orderBy: { code: "asc" } },
                journalEntries: {
                    select: {
                        id: true, number: true, date: true, kind: true, description: true, sourceKey: true, ledger: true,
                        lines: { select: { id: true, accountId: true, counterpartyId: true, debit: true, credit: true, memo: true, account: { select: { code: true, name: true } } }, orderBy: { position: "asc" } },
                    },
                    orderBy: [{ date: "desc" }, { number: "desc" }],
                },
            },
        });
        if (!client) throw new NotFoundError();
        const [fiscalYears, allAccounts, counterparties] = await Promise.all([
            prisma.fiscalYear.findMany({ where: { organizationId, clientId: id }, select: { id: true, name: true, startDate: true, endDate: true, status: true }, orderBy: { startDate: "desc" } }),
            prisma.chartAccount.findMany({ where: { organizationId, clientId: id, imputable: true, active: true }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
            prisma.clientCounterparty.findMany({ where: { organizationId, clientId: id }, select: { id: true, name: true, docNumber: true }, orderBy: { name: "asc" }, take: 5000 }),
        ]);
        const debts = await obligations(prisma, { organizationId, clientId: id }, ["VAT_POSITION", "IIBB_POSITION"]);
        const uploads = (await pendingDues(organizationId, { id })).flatMap((d) => d.uploads.map((u) => ({ ...u, periodId: d.periodId, tax: d.tax })));
        return { debts, uploads, client, fiscalYears, allAccounts, counterparties, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, fiscalYears, allAccounts, counterparties, canEdit } = guard.data;
    const fichaOptions = counterparties.map((c) => ({ id: c.id, label: `${c.name} · ${c.docNumber}` }));
    const accountOptions = allAccounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }));
    const lockedYears = fiscalYears.filter((f) => (LOCKED_FY_STATUSES as readonly string[]).includes(f.status));
    const lockedBy = (d: Date) => lockedYears.find((f) => f.startDate <= d && f.endDate >= d) ?? null;
    const periods = client.periods.map((p) => ({ id: p.id, label: `${String(p.month).padStart(2, "0")}/${p.year}` }));
    const payAccounts = client.chartAccounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}`, role: a.role }));

    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Libro diario · {client.name}</h1>
                    <p className="subtitle">Asientos de la liquidación de IVA, la DDJJ de Ingresos Brutos, los pagos de impuestos y los asientos manuales. Usan las cuentas con «uso automático» del <Link href={`/client/${id}/accounts`}>plan de cuentas</Link>.</p>
                </div>
            </header>
            {canEdit && <JournalActions clientId={id} periods={periods} payAccounts={payAccounts} />}
            {canEdit && (
                <section className="card" aria-labelledby="manual-title">
                    <h2 id="manual-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>Asiento manual</h2>
                    <p className="hint">Para lo que no sale de un proceso automático (reunión de socios, ajustes, reclasificaciones). Las fechas de un ejercicio cerrado no admiten asientos nuevos ni cambios.</p>
                    <ManualEntryEditor clientId={id} accounts={accountOptions} fichas={fichaOptions} />
                </section>
            )}
            <ReceiptPanel clientId={id} debts={guard.data.debts} periods={periods} accounts={payAccounts} canEdit={canEdit} uploads={guard.data.uploads} />
            <section className="card" aria-labelledby="export-title">
                <h2 id="export-title" style={{ fontSize: "1.1rem", marginTop: 0 }}>Exportar libro diario</h2>
                <p className="text-sm muted">Para volcar en los libros societarios: orden cronológico, libro histórico, con transporte por hoja en el PDF. La versión resumida agrupa Proveedores y Deudores por ventas en su cuenta principal (sin detalle por ficha) y usa menos hojas.</p>
                <form method="get" action={`/api/clients/${id}/journal/export`} style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end" }}>
                    <label>Ejercicio<br />
                        <select name="fy" defaultValue={fiscalYears[0]?.id ?? ""}>
                            <option value="">Rango de fechas</option>
                            {fiscalYears.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                    </label>
                    <label>Desde<br /><input type="date" name="desde" /></label>
                    <label>Hasta<br /><input type="date" name="hasta" /></label>
                    <label className="text-sm"><input type="checkbox" name="resumido" value="1" /> Resumido (sin detalle por ficha)</label>
                    <label className="text-sm"><input type="checkbox" name="axi" value="1" defaultChecked /> Incluir asientos de ajuste por inflación</label>
                    <button type="submit" name="format" value="pdf" className="btn btn-primary">Descargar PDF</button>
                    <button type="submit" name="format" value="xlsx" className="btn btn-secondary">Descargar Excel</button>
                </form>
            </section>
            <section className="card" aria-labelledby="entries-title">
                <h2 id="entries-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>Asientos ({client.journalEntries.length})</h2>
                {client.journalEntries.length === 0 && <p>Todavía no hay asientos registrados.</p>}
                <div className="stack">
                    {client.journalEntries.map((e) => {
                        const t = totals(e.lines);
                        const locked = lockedBy(e.date);
                        const editable = canEdit && !locked && e.ledger === "HISTORIC" && !EECC_ENTRY_KINDS.includes(e.kind as JournalKind);
                        return (
                            <article key={e.id} style={{ borderTop: "1px solid var(--color-border, #333)", paddingTop: "var(--spacing-sm)" }}>
                                <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
                                    <h3 style={{ fontWeight: "bold" }}>N.º {e.number} · {fmtDate(e.date)} · {e.description}</h3>
                                    <span style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                                        <span className="badge">{JOURNAL_KIND_LABEL[e.kind as JournalKind] ?? e.kind}{e.sourceKey ? " · automático" : ""}{e.ledger === "ADJUSTED" ? " · libro ajustado (AXI)" : ""}</span>
                                        {locked && <span className="badge">Ejercicio cerrado · {locked.name}</span>}
                                        {canEdit && !locked && <DeleteEntryButton clientId={id} entryId={e.id} number={e.number} />}
                                    </span>
                                </div>
                                <table className="table" style={{ width: "100%" }}>
                                    <thead><tr><th>Cuenta</th><th>Detalle</th><th style={{ textAlign: "right" }}>Debe</th><th style={{ textAlign: "right" }}>Haber</th></tr></thead>
                                    <tbody>
                                        {e.lines.map((l) => (
                                            <tr key={l.id}>
                                                <td style={{ paddingLeft: l.credit.isZero() ? 0 : "2rem" }}>{l.account.code} · {l.account.name}</td>
                                                <td>{l.memo}</td>
                                                <td style={{ textAlign: "right" }}>{l.debit.isZero() ? "" : formatMoney(l.debit.toFixed(2))}</td>
                                                <td style={{ textAlign: "right" }}>{l.credit.isZero() ? "" : formatMoney(l.credit.toFixed(2))}</td>
                                            </tr>
                                        ))}
                                        <tr><td colSpan={2}><strong>Totales</strong></td><td style={{ textAlign: "right" }}><strong>{formatMoney(t.debit.toFixed(2))}</strong></td><td style={{ textAlign: "right" }}><strong>{formatMoney(t.credit.toFixed(2))}</strong></td></tr>
                                    </tbody>
                                </table>
                                {editable && (
                                    <EditEntryButton clientId={id} accounts={accountOptions} fichas={fichaOptions} automatic={e.sourceKey !== null} entry={{
                                        id: e.id, number: e.number, date: e.date.toISOString().slice(0, 10), description: e.description,
                                        lines: e.lines.map((l) => ({ accountId: l.accountId, counterpartyId: l.counterpartyId, debit: l.debit.toFixed(2), credit: l.credit.toFixed(2), memo: l.memo ?? "" })),
                                    }} />
                                )}
                            </article>
                        );
                    })}
                </div>
            </section>
        </div>
    );
}
