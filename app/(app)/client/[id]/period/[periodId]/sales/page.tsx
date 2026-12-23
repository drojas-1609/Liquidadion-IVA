import Link from "next/link";
import prisma from "@/lib/prisma";
import { listPeriodInvoices } from "@/lib/period-invoice-list";
import { parsePageParam } from "@/lib/pagination";
import { requireAuthenticatedProfile, requirePeriodAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { isPeriodClosed } from "@/lib/period-status";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney, formatIsoDate } from "@/lib/format";
import { normalizeInvoiceRow } from "@/lib/invoice-model";
import { invoiceRowActions } from "@/lib/invoice-edit";
import { otherConceptsOf } from "@/lib/invoice-list-view";
import { invoiceEditHref } from "@/lib/invoice-form-client";
import { InvoiceRowActions } from "../_components/invoice-row-actions";
import { DeletableInvoiceRow, DeletableInvoiceRows } from "../_components/invoice-deletable-row";
import { InvoicePager } from "../_components/invoice-pager";
import { InvoiceSearchForm } from "../_components/invoice-search-form";
import { normalizeSearch } from "@/lib/invoice-search";
import { HeaderFilter } from "@/app/(app)/_components/header-filter";
import { IssuedLinks } from "@/app/(app)/_components/issued-links";
import { invoiceColumns } from "@/lib/invoice-table";
import { filterParam, isFiltered, parseTableState, tableParams } from "@/lib/table-filter";


export const dynamic = "force-dynamic";

export default async function SalesPage({ params, searchParams }: { params: Promise<{ id: string; periodId: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
    const { id, periodId } = await params;
    const sp = await searchParams;
    const requestedPage = parsePageParam(sp?.page);
    const query = normalizeSearch(sp?.q);
    const columns = invoiceColumns("SALES");
    const state = parseTableState(sp, columns);
    const extra = tableParams(state);

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, period } = await requirePeriodAccess(profileId, periodId, ROLES_READ, {
            expectClientId: id,
        });
        // Detalle paginado (100 por página): con miles de comprobantes la lista
        // completa no entra en una respuesta.
        const { invoices, window, types } = await listPeriodInvoices(prisma, { organizationId, periodId }, "SALES", requestedPage, query, state);
        return { role, invoices, window, types, closed: isPeriodClosed(period.status) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { role, invoices, window, types, closed } = guard.data;
    const pager = <InvoicePager basePath={`/client/${id}/period/${periodId}/sales`} window={window} noun="ventas" query={query} extra={extra} />;
    // VIEWER o período cerrado: sin columna de acciones ni alta (sólo consulta).
    const showActions = ROLES_UPDATE.includes(role) && !closed;

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                    <Link href={`/client/${id}/period/${periodId}`} style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                        &larr; Volver al período
                    </Link>
                    <h1>Ventas</h1>
                </div>
                {closed ? (
                    <span role="status" style={{ color: "var(--secondary)" }}>Período cerrado: sólo consulta</span>
                ) : (
                    <Link href={`/client/${id}/period/${periodId}/sales/new`} className="btn btn-primary">
                        Nueva Venta
                    </Link>
                )}
            </div>

            <InvoiceSearchForm basePath={`/client/${id}/period/${periodId}/sales`} query={query} noun="ventas" matches={window.total} extra={extra} />
            {pager}
            <div className="card invoice-list" style={{ padding: 0, overflowX: "auto" }}>
                <p className="muted text-sm" style={{ padding: "var(--spacing-sm) var(--spacing-md)" }}>
                    El total incluye el exento, el no gravado, las percepciones y los otros tributos, que no forman parte del neto ni del IVA. Las notas de crédito restan.
                </p>
                {/* Retira localmente las filas cuya baja ya confirmó el servidor (204). */}
                <DeletableInvoiceRows label="Lista de ventas">
                <table className="table table-cards">
                    <thead>
                        <tr>
                            {columns.map((c) => (
                                <th key={c.key} className={c.kind === "amount" ? "num" : undefined}>
                                    <HeaderFilter label={c.label} sortKey={c.key} align={c.kind === "amount" ? "right" : "left"}
                                        filter={c.kind === "options" ? { kind: "options", param: filterParam(c.key), options: types.map((t) => ({ value: t, label: t })) } : { kind: c.kind ?? "text", param: filterParam(c.key) }} />
                                </th>
                            ))}
                            {showActions && <th>Acciones</th>}
                        </tr>
                    </thead>
                    <tbody>
                        {invoices.length === 0 ? (
                            <tr>
                                <td colSpan={showActions ? 9 : 8} style={{ textAlign: "center", color: "var(--secondary)" }}>
                                    {query || isFiltered(state) ? "Ninguna coincide con la búsqueda y los filtros." : "No hay ventas registradas."}
                                </td>
                            </tr>
                        ) : (
                            invoices.map((invoice) => {
                                // Vista única (modelo contable o fila heredada), con signo contable. Las
                                // líneas leídas sólo traen el código de alícuota: no se pasan a la vista
                                // (misma entrada que antes de agregarlas).
                                const { vatLines, ...columns } = invoice;
                                const view = normalizeInvoiceRow(columns);
                                const number = `${invoice.pointOfSale.toString().padStart(4, "0")}-${invoice.number.toString().padStart(8, "0")}`;
                                // Venta global diaria (documento 99): el rango del día, no sólo el primer número.
                                const range = invoice.numberTo !== null && invoice.numberTo !== invoice.number ? ` a ${invoice.numberTo.toString().padStart(8, "0")}` : "";
                                const actions = showActions
                                    ? invoiceRowActions(role, { ...columns, vatRateCodes: vatLines.map((l) => l.vatRateCode) })
                                    : null;
                                return (
                                    <DeletableInvoiceRow key={invoice.id} invoiceId={invoice.id}>
                                        <td className="nowrap" data-label="Fecha">{formatIsoDate(view.voucherDate)}</td>
                                        <td data-label="Tipo">{view.voucherLabel}</td>
                                        <td className="nowrap" data-label="Número">{number}{range}<IssuedLinks clientId={id} voucherId={invoice.issued?.id} /></td>
                                        <td data-label="Cliente">{view.counterpartyName}{invoice.workNote && <div className="muted text-sm" title="Nota del papel de trabajo">Nota: {invoice.workNote}</div>}</td>
                                        <td className="num" data-label="Neto">${formatMoney(view.signedNet.toFixed(2))}</td>
                                        <td className="num" data-label="IVA">${formatMoney(view.signedVat.toFixed(2))}</td>
                                        <td data-label="Exento, no gravado y otros">
                                            {otherConceptsOf(columns).map((c) => (
                                                <div key={c.label}>{c.label} ${formatMoney(c.signed.toFixed(2))}</div>
                                            ))}
                                        </td>
                                        <td className="num" data-label="Total">${formatMoney(view.signedTotal.toFixed(2))}</td>
                                        {actions && (
                                            <td data-label="Acciones">
                                                {/* Sin acciones permitidas no se envía nada al cliente. key con el
                                                    token: tras recargar, el estado de la fila se reinicia. */}
                                                {(actions.canEdit || actions.canDelete) && <InvoiceRowActions
                                                    key={`${invoice.id}-${invoice.updatedAt.toISOString()}`}
                                                    invoiceId={invoice.id}
                                                    updatedAt={invoice.updatedAt.toISOString()}
                                                    label={`${view.voucherLabel} ${number}`}
                                                    editHref={actions.canEdit ? invoiceEditHref("SALES", id, periodId, invoice.id) : null}
                                                    canDelete={actions.canDelete}
                                                    imported={invoice.source === "IMPORT"}
                                                />}
                                            </td>
                                        )}
                                    </DeletableInvoiceRow>
                                );
                            })
                        )}
                    </tbody>
                </table>
                </DeletableInvoiceRows>
            </div>
            {window.pageCount > 1 && pager}
        </div>
    );
}
