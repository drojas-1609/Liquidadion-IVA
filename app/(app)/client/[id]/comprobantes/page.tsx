import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { AccessNotice } from "@/app/_components/access-notice";
import { parsePageParam } from "@/lib/pagination";
import { formatMoney, formatIsoDate } from "@/lib/format";
import { formatPeriodLabel, formatPeriodKey } from "@/lib/period";
import { normalizeInvoiceRow, voucherDisplayLabel } from "@/lib/invoice-model";
import { otherConceptsOf } from "@/lib/invoice-list-view";
import { invoiceEditHref } from "@/lib/invoice-form-client";
import { isPeriodClosed } from "@/lib/period-status";
import { listClientInvoices } from "@/lib/client-invoice-list";
import { clientInvoiceQuery, monthParam, parseClientInvoiceFilters } from "@/lib/client-invoice-filters";
import { MovePeriod } from "./move-period";
import { HeaderFilter } from "@/app/(app)/_components/header-filter";
import { IssuedLinks } from "@/app/(app)/_components/issued-links";
import { clientInvoiceColumns } from "@/lib/invoice-table";
import { filterParam, parseTableState, tableParams } from "@/lib/table-filter";
import { openPendingByPeriod } from "@/lib/libro-iva-import/pending-list";

export const dynamic = "force-dynamic";

type Raw = string | string[] | undefined;

/**
 * Módulo Comprobantes: ventas o compras del cliente en todos sus períodos, sin
 * abrir cada período. El período sigue siendo donde se liquida; desde acá se ve,
 * se filtra y (en compras) se cambia el período IVA de un comprobante.
 */
export default async function ClientInvoicesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, Raw>> }) {
    const { id } = await params;
    const sp = await searchParams;
    const filters = parseClientInvoiceFilters(sp);
    const requestedPage = parsePageParam(sp?.page);
    const columns = clientInvoiceColumns(filters.category);
    const state = parseTableState(sp, columns);
    const extra = tableParams(state);

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: "IVA" });
        const data = await listClientInvoices(prisma, { organizationId, clientId: id }, filters, requestedPage, state);
        const pendingByPeriod = await openPendingByPeriod(prisma, organizationId, id);
        return { role, clientName: client.name, pendingByPeriod, ...data };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { role, clientName, invoices, window, totals, periods, codes, pendingByPeriod } = guard.data;
    const pendingPeriods = periods.filter((p) => (pendingByPeriod.get(p.id) ?? 0) > 0);

    const purchases = filters.category === "PURCHASES";
    const base = `/client/${id}/comprobantes`;
    const href = (over: Partial<typeof filters>, page?: number) =>
        `${base}?${clientInvoiceQuery({ ...filters, ...over }, { ...extra, ...(page && page > 1 ? { page: String(page) } : {}) })}`;
    const openPeriods = periods.filter((p) => !isPeriodClosed(p.status));
    const canMove = purchases && ROLES_UPDATE.includes(role);
    const noun = purchases ? "compras" : "ventas";
    const monthOptions = [...periods].map((p) => ({ value: formatPeriodKey(p), label: formatPeriodLabel(p) }));

    const pager = window.pageCount > 1 && (
        <nav aria-label={`Páginas de ${noun}`} style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "center", margin: "var(--spacing-md) 0" }}>
            {window.page > 1 && <Link href={href({}, window.page - 1)} className="btn btn-secondary" rel="prev">‹ Anterior</Link>}
            <span>Página {window.page} de {window.pageCount}</span>
            {window.page < window.pageCount && <Link href={href({}, window.page + 1)} className="btn btn-secondary" rel="next">Siguiente ›</Link>}
        </nav>
    );

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/dashboard`} style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                    &larr; Volver al cliente
                </Link>
                <h1>Comprobantes de {noun}</h1>
                <p className="muted">{clientName} · todos los períodos. La liquidación (coeficiente, ajustes y DDJJ) se hace en cada período.</p>
            </div>

            {pendingPeriods.length > 0 && (
                <div className="card" role="status" style={{ marginBottom: "var(--spacing-md)" }}>
                    <strong>Pendientes de importación:</strong>{" "}
                    {pendingPeriods.map((p, i) => (
                        <span key={p.id}>{i > 0 && " · "}<Link href={`/client/${id}/period/${p.id}/import#pendientes`}>{formatPeriodLabel(p)} ({pendingByPeriod.get(p.id)})</Link></span>
                    ))}
                </div>
            )}

            <nav aria-label="Libro" style={{ display: "flex", gap: "var(--spacing-sm)", marginBottom: "var(--spacing-md)" }}>
                <Link href={href({ category: "SALES", voucherCode: null })} className={purchases ? "btn btn-secondary" : "btn btn-primary"} aria-current={purchases ? undefined : "page"}>Ventas</Link>
                <Link href={href({ category: "PURCHASES", voucherCode: null })} className={purchases ? "btn btn-primary" : "btn btn-secondary"} aria-current={purchases ? "page" : undefined}>Compras</Link>
            </nav>

            <form method="get" action={base} className="card" style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end", marginBottom: "var(--spacing-md)" }}>
                <input type="hidden" name="libro" value={purchases ? "compras" : "ventas"} />
                {/* Los filtros de las columnas se conservan al buscar. */}
                {Object.entries({ ...extra, ...(filters.voucherCode !== null ? { tipo: String(filters.voucherCode) } : {}), ...(filters.source !== null ? { origen: filters.source === "MANUAL" ? "manual" : "importado" } : {}) }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <label>Desde<br />
                    <select name="desde" defaultValue={monthParam(filters.from)}>
                        <option value="">Todos</option>
                        {[...monthOptions].reverse().map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                </label>
                <label>Hasta<br />
                    <select name="hasta" defaultValue={monthParam(filters.to)}>
                        <option value="">Todos</option>
                        {monthOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                </label>
                <label style={{ flex: "1 1 220px" }}>Buscar<br />
                    <input type="search" name="q" defaultValue={filters.query} maxLength={60} placeholder="Razón social, CUIT, PV-número o importe" style={{ width: "100%" }} />
                </label>
                <button type="submit" className="btn btn-primary">Filtrar</button>
                <Link href={`${base}?libro=${purchases ? "compras" : "ventas"}`} className="btn btn-secondary">Limpiar</Link>
            </form>

            <div className="card" role="status" style={{ display: "flex", gap: "var(--spacing-xl)", flexWrap: "wrap", marginBottom: "var(--spacing-md)" }}>
                <span><strong>{totals.count.toLocaleString("es-AR")}</strong> comprobantes</span>
                <span>Neto <strong>${formatMoney(totals.net.toFixed(2))}</strong></span>
                <span>IVA <strong>${formatMoney(totals.vat.toFixed(2))}</strong></span>
                <span>Total <strong>${formatMoney(totals.total.toFixed(2))}</strong></span>
                <span className="muted text-sm">Con signo: las notas de crédito restan. Totales de todo lo filtrado.</span>
            </div>

            {pager}
            <div className="card invoice-list" style={{ padding: 0, overflowX: "auto" }}>
                <table className="table table-cards">
                    <thead>
                        <tr>
                            {columns.map((c) => (
                                <th key={c.key} className={c.kind === "amount" ? "num" : undefined}>
                                    <HeaderFilter label={c.label} sortKey={c.key} align={c.kind === "amount" ? "right" : "left"} filter={
                                        c.key === "periodo" ? { kind: "options", param: filterParam(c.key), options: periods.map((p) => ({ value: formatPeriodLabel(p), label: formatPeriodLabel(p) })) }
                                        : c.key === "comprobante" ? { kind: "options", param: "tipo", options: codes.map((k) => ({ value: String(k), label: `${String(k).padStart(3, "0")} · ${voucherDisplayLabel(k)}` })) }
                                        : c.key === "origen" ? { kind: "options", param: "origen", options: [{ value: "importado", label: "Importado" }, { value: "manual", label: "Manual" }] }
                                        : { kind: c.kind === "options" ? "text" : c.kind ?? "text", param: filterParam(c.key) }} />
                                </th>
                            ))}
                            <th>Acciones</th>
                        </tr>
                    </thead>
                    <tbody>
                        {invoices.length === 0 ? (
                            <tr>
                                <td colSpan={11} style={{ textAlign: "center", color: "var(--secondary)" }}>
                                    {periods.length === 0 ? "El cliente todavía no tiene períodos." : `No hay ${noun} con estos filtros.`}
                                </td>
                            </tr>
                        ) : invoices.map((invoice) => {
                            const { period, ...columns } = invoice;
                            const view = normalizeInvoiceRow(columns);
                            const number = `${invoice.pointOfSale.toString().padStart(4, "0")}-${invoice.number.toString().padStart(8, "0")}`;
                            const range = invoice.numberTo !== null && invoice.numberTo !== invoice.number ? ` a ${invoice.numberTo.toString().padStart(8, "0")}` : "";
                            const closed = isPeriodClosed(period.status);
                            const targets = openPeriods.filter((p) => p.id !== period.id).map((p) => ({ id: p.id, label: formatPeriodLabel(p) }));
                            return (
                                <tr key={invoice.id}>
                                    <td className="nowrap" data-label="Período IVA">
                                        <Link href={`/client/${id}/period/${period.id}`}>{formatPeriodLabel(period)}</Link>
                                        {closed && <div className="muted text-sm">Cerrado</div>}
                                    </td>
                                    <td className="nowrap" data-label="Fecha">{formatIsoDate(view.voucherDate)}</td>
                                    <td data-label="Tipo">{view.voucherLabel}</td>
                                    <td className="nowrap" data-label="Número">{number}{range}<IssuedLinks clientId={id} voucherId={invoice.issued?.id} /></td>
                                    <td data-label={purchases ? "Proveedor" : "Cliente"}>{view.counterpartyName}{invoice.workNote && <div className="muted text-sm" title="Nota del papel de trabajo">Nota: {invoice.workNote}</div>}</td>
                                    <td className="num" data-label="Neto">${formatMoney(view.signedNet.toFixed(2))}</td>
                                    <td className="num" data-label="IVA">${formatMoney(view.signedVat.toFixed(2))}</td>
                                    <td data-label="Exento, no gravado y otros">{otherConceptsOf(columns).map((c) => <div key={c.label}>{c.label} ${formatMoney(c.signed.toFixed(2))}</div>)}</td>
                                    <td className="num" data-label="Total">${formatMoney(view.signedTotal.toFixed(2))}</td>
                                    <td data-label="Origen">{invoice.source === "IMPORT" ? "Importado" : invoice.source === "MANUAL" ? "Manual" : "—"}</td>
                                    <td data-label="Acciones">
                                        <Link href={invoiceEditHref(purchases ? "PURCHASES" : "SALES", id, period.id, invoice.id)}>Abrir</Link>
                                        {canMove && !closed && (
                                            <div style={{ marginTop: "var(--spacing-xs)" }}>
                                                <MovePeriod
                                                    key={`${invoice.id}-${invoice.updatedAt.toISOString()}`}
                                                    invoiceId={invoice.id}
                                                    updatedAt={invoice.updatedAt.toISOString()}
                                                    label={`${view.voucherLabel} ${number}`}
                                                    periods={targets}
                                                />
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {pager}
        </div>
    );
}
