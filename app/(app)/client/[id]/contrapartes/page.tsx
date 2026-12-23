import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { AccessNotice } from "@/app/_components/access-notice";
import { parsePageParam } from "@/lib/pagination";
import { normalizeSearch } from "@/lib/invoice-search";
import { formatIsoDate } from "@/lib/format";
import { DOCUMENT_TYPES, VAT_CONDITIONS } from "@/lib/arca/catalogs";
import { COUNTERPARTY_SORTS, listCounterparties, type BookAccountView, type CounterpartySort } from "@/lib/counterparties";
import { PURCHASE_SOURCE_LABEL } from "@/lib/accounting/book-accounts";
import { arcaSyncSummary } from "@/lib/counterparty-sync";
import { ArcaSyncPanel } from "./arca-sync-panel";
import { HeaderFilter } from "@/app/(app)/_components/header-filter";

export const dynamic = "force-dynamic";

type Raw = string | string[] | undefined;
const SOURCE_TEXT: Record<BookAccountView["source"], string> = { ...PURCHASE_SOURCE_LABEL, RECORD: "Asignada en la ficha" };
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v) ?? "";

/**
 * Proveedores y clientes del cliente (módulo Comprobantes): uno por documento,
 * con sus comprobantes de todos los períodos y la ficha editable.
 */
export default async function CounterpartiesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, Raw>> }) {
    const { id } = await params;
    const sp = await searchParams;
    const category = one(sp?.tipo) === "clientes" ? "SALES" : "PURCHASES";
    const query = normalizeSearch(sp?.q);
    const requestedPage = parsePageParam(sp?.page);
    const onlyReview = one(sp?.revisar) === "1";
    // Filtros y orden de las columnas (parámetros de la URL, como el resto de la lista).
    const F = { nombre: one(sp?.nombre).slice(0, 60), doc: one(sp?.doc).slice(0, 20), condicion: one(sp?.condicion).slice(0, 10), comp: one(sp?.comp).slice(0, 5),
        ultimo: one(sp?.ultimo).slice(0, 7), cuenta: one(sp?.cuenta).slice(0, 130), orden: one(sp?.orden), dir: one(sp?.dir) === "desc" ? "desc" : "" };
    const sort = (COUNTERPARTY_SORTS as readonly string[]).includes(F.orden) ? (F.orden as CounterpartySort) : undefined;
    const active = Object.fromEntries(Object.entries({ ...F, orden: sort ?? "", dir: sort ? F.dir : "" }).filter(([, v]) => v !== ""));

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: "IVA" });
        const [data, arca] = await Promise.all([
            listCounterparties(prisma, { organizationId, clientId: id }, category, query, requestedPage, onlyReview,
                { name: F.nombre, doc: F.doc, condition: F.condicion, invoices: F.comp, last: F.ultimo, account: F.cuenta, sort, desc: F.dir === "desc" }),
            arcaSyncSummary(prisma, { organizationId, clientId: id }),
        ]);
        return { canEdit: ROLES_UPDATE.includes(role), clientName: client.name, arca, ...data };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { canEdit, clientName, rows, window, total, reviewCount, arca, filterOptions } = guard.data;
    const providers = category === "PURCHASES";
    const base = `/client/${id}/contrapartes`;
    const qs = (over: Record<string, string>) => new URLSearchParams({ tipo: providers ? "proveedores" : "clientes", ...(query ? { q: query } : {}), ...(onlyReview ? { revisar: "1" } : {}), ...active, ...over }).toString();
    const docLabel = (t: number) => DOCUMENT_TYPES.find((d) => d.code === t)?.label ?? `Tipo ${t}`;
    const conditionLabel = (c: number | null) => (c === null ? "Sin informar" : VAT_CONDITIONS.find((v) => v.code === c)?.label ?? String(c));

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/comprobantes?libro=${providers ? "compras" : "ventas"}`} style={{ color: "var(--secondary)", fontSize: "0.875rem", display: "inline-block", marginBottom: "var(--spacing-xs)" }}>
                    &larr; Comprobantes
                </Link>
                <h1>{providers ? "Fichas de proveedores" : "Fichas de clientes"}</h1>
                <p className="muted">{clientName} · según los comprobantes de todos los períodos. La ficha se usa en las cargas siguientes; al guardarla podés corregir los comprobantes de los períodos abiertos.</p>
            </div>

            <ArcaSyncPanel clientId={id} canEdit={canEdit} pending={arca.pending} changes={arca.changes} problems={arca.problems} problemCount={arca.problemCount} />

            <nav aria-label="Tipo" style={{ display: "flex", gap: "var(--spacing-sm)", marginBottom: "var(--spacing-md)" }}>
                <Link href={`${base}?tipo=proveedores`} className={providers ? "btn btn-primary" : "btn btn-secondary"} aria-current={providers ? "page" : undefined}>Proveedores</Link>
                <Link href={`${base}?tipo=clientes`} className={providers ? "btn btn-secondary" : "btn btn-primary"} aria-current={providers ? undefined : "page"}>Clientes</Link>
                {(reviewCount > 0 || onlyReview) && (
                    <Link href={`${base}?${new URLSearchParams({ tipo: providers ? "proveedores" : "clientes", ...(query ? { q: query } : {}), ...(onlyReview ? {} : { revisar: "1" }) })}`} className={onlyReview ? "btn btn-primary" : "btn btn-secondary"} aria-current={onlyReview ? "page" : undefined}>
                        {onlyReview ? "Ver todos" : `Cuentas por revisar (${reviewCount})`}
                    </Link>
                )}
            </nav>
            {onlyReview && (
                <p className="muted" style={{ marginBottom: "var(--spacing-md)" }}>
                    {providers ? "Proveedores que van a la cuenta general de compras porque ninguna regla los alcanza, que no tienen cuenta o cuya ficha tiene una que no es del plan." : "Clientes sin cuenta deudora."} Abrí la ficha y asignales la cuenta: salen de esta lista al guardarla.
                </p>
            )}

            <form method="get" action={base} className="card" style={{ display: "flex", gap: "var(--spacing-md)", alignItems: "flex-end", marginBottom: "var(--spacing-md)" }}>
                <input type="hidden" name="tipo" value={providers ? "proveedores" : "clientes"} />
                {onlyReview && <input type="hidden" name="revisar" value="1" />}
                {Object.entries(active).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <label style={{ flex: "1 1 260px" }}>Buscar<br />
                    <input type="search" name="q" defaultValue={query} maxLength={60} placeholder="Nombre o número de documento" style={{ width: "100%" }} />
                </label>
                <button type="submit" className="btn btn-primary">Buscar</button>
                <span className="muted">{total.toLocaleString("es-AR")} {providers ? "proveedores" : "clientes"}</span>
                {canEdit && <Link className="btn btn-secondary" href={`${base}/ficha?tipo=${providers ? "proveedores" : "clientes"}`}>{providers ? "Nuevo proveedor" : "Nuevo cliente"}</Link>}
                <Link className="btn btn-secondary" href={`${base}/saldos`}>Saldos por ficha</Link>
            </form>

            <div className="card" style={{ padding: 0, overflowX: "auto" }}>
                <table className="table">
                    <thead>
                        <tr>
                            <th style={{ verticalAlign: "middle" }}><HeaderFilter label="Nombre" sortKey="name" filter={{ kind: "text", param: "nombre", placeholder: "Contiene…" }} /></th>
                            <th style={{ verticalAlign: "middle" }}><HeaderFilter label="Documento" sortKey="doc" filter={{ kind: "text", param: "doc", placeholder: "Número contiene…" }} /></th>
                            <th style={{ verticalAlign: "middle" }}><HeaderFilter label="Condición IVA" sortKey="condition" filter={{ kind: "options", param: "condicion", options: filterOptions.conditions.map((c) => ({ value: c, label: c === "none" ? "Sin informar" : conditionLabel(Number(c)) })) }} /></th>
                            <th className="num" style={{ verticalAlign: "middle" }}><HeaderFilter align="right" label="Comprobantes" sortKey="invoices" filter={{ kind: "options", param: "comp", options: [{ value: "with", label: "Con comprobantes" }, { value: "none", label: "Sin comprobantes" }] }} /></th>
                            <th style={{ verticalAlign: "middle" }}><HeaderFilter label="Último" sortKey="last" filter={{ kind: "options", param: "ultimo", options: filterOptions.lasts.map((m) => ({ value: m, label: m === "none" ? "Sin comprobantes" : `${m.slice(5)}/${m.slice(0, 4)}` })) }} /></th>
                            <th style={{ verticalAlign: "middle" }}><HeaderFilter label={providers ? "Cuenta de compras" : "Cuenta deudora"} sortKey="account" filter={{ kind: "options", param: "cuenta", options: filterOptions.accounts.map((x) => ({ value: x, label: x === "none" ? "Sin cuenta" : x })) }} /></th>
                            <th style={{ verticalAlign: "middle" }}>Acciones</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 ? (
                            <tr><td colSpan={7} style={{ textAlign: "center", color: "var(--secondary)" }}>No hay {providers ? "proveedores" : "clientes"} con esa búsqueda o esos filtros.</td></tr>
                        ) : rows.map((r) => (
                            <tr key={`${r.docType}-${r.docNumber}`}>
                                <td>
                                    {r.name || <span className="muted">Sin nombre</span>}
                                    {!r.hasRecord && <div className="muted text-sm">Sin ficha</div>}
                                    {r.namesInInvoices > 1 && <div className="text-sm" style={{ color: "var(--warning, var(--secondary))" }}>Figura con {r.namesInInvoices} nombres distintos</div>}
                                </td>
                                <td className="nowrap">{docLabel(r.docType)} {r.docNumber}</td>
                                <td>{conditionLabel(r.vatConditionCode)}</td>
                                <td className="num">
                                    <Link href={`/client/${id}/comprobantes?${new URLSearchParams({ libro: providers ? "compras" : "ventas", q: r.docNumber }).toString()}`}>{r.invoices}</Link>
                                </td>
                                <td className="nowrap">{r.lastDate ? formatIsoDate(r.lastDate) : "—"}</td>
                                <td>
                                    {r.bookAccount.text ?? <span className="muted">Sin cuenta</span>}
                                    {SOURCE_TEXT[r.bookAccount.source] && <div className="muted text-sm">{SOURCE_TEXT[r.bookAccount.source]}</div>}
                                    {r.purchaseAccount && r.bookAccount.source !== "SUPPLIER" && <div className="muted text-sm">La ficha dice «{r.purchaseAccount}», que no es una cuenta del plan</div>}
                                </td>
                                <td>
                                    <Link className="btn btn-secondary" href={`${base}/ficha?${new URLSearchParams({ tipo: providers ? "proveedores" : "clientes", docType: String(r.docType), doc: r.docNumber })}`}>
                                        {canEdit ? (r.hasRecord ? "Editar ficha" : "Completar ficha") : "Ver ficha"}
                                    </Link>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {window.pageCount > 1 && (
                <nav aria-label="Páginas" style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "center", margin: "var(--spacing-md) 0" }}>
                    {window.page > 1 && <Link href={`${base}?${qs({ page: String(window.page - 1) })}`} className="btn btn-secondary" rel="prev">‹ Anterior</Link>}
                    <span>Página {window.page} de {window.pageCount}</span>
                    {window.page < window.pageCount && <Link href={`${base}?${qs({ page: String(window.page + 1) })}`} className="btn btn-secondary" rel="next">Siguiente ›</Link>}
                </nav>
            )}
        </div>
    );
}
