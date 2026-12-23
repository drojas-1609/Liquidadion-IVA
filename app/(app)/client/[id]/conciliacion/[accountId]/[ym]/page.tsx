import Link from "next/link";
import { notFound } from "next/navigation";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { MovementAssign } from "./movement-assign";
import { BulkGroups } from "./bulk-groups";
import { listMovementGroups } from "@/lib/bank-statements/bulk";
import { HeaderFilter } from "@/app/(app)/_components/header-filter";
import { filterParam, filterRows, isFiltered, parseTableState, tableParams, type FilterColumn } from "@/lib/table-filter";

export const dynamic = "force-dynamic";

const FILTERS = { revisar: "Para revisar", pendientes: "Sin imputar", sugeridos: "Sugeridos", confirmados: "Confirmados", todos: "Todos" } as const;
type Filter = keyof typeof FILTERS;
const STATUS_OF: Record<Filter, string[]> = { revisar: ["PENDING", "SUGGESTED"], pendientes: ["PENDING"], sugeridos: ["SUGGESTED"], confirmados: ["CONFIRMED"], todos: ["PENDING", "SUGGESTED", "CONFIRMED"] };
const PAGE = 100;
const SOURCE = { RULE: "regla", CUIT: "CUIT", NAME: "nombre", DEFAULT: "predeterminada", MANUAL: "manual", OWN: "cuenta propia" } as const;

/** Movimientos de un mes de una cuenta: revisión e imputación. */
export default async function MonthPage({ params, searchParams }: { params: Promise<{ id: string; accountId: string; ym: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
    const { id, accountId, ym } = await params;
    const sp = (await searchParams) ?? {};
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || !/^[a-z0-9]{10,40}$/.test(accountId)) notFound();
    const filter: Filter = (Object.keys(FILTERS) as Filter[]).includes(sp.estado as Filter) ? (sp.estado as Filter) : "revisar";
    const page = Math.max(1, Math.min(10_000, Number.parseInt(String(sp.pagina ?? "1"), 10) || 1));
    const state = parseTableState(sp, ["fecha", "descripcion", "cuota", "importe", "usd", "imputacion"].map((key) => ({ key })));
    const filtered = isFiltered(state);
    const [y, m] = ym.split("-").map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 1));

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const fa = await prisma.financialAccount.findFirst({ where: { id: accountId, organizationId, clientId: id }, select: { id: true, label: true, kind: true, currency:true } });
        if (!fa) return null;
        const where = { financialAccountId: fa.id, date: { gte: from, lt: to } };
        const [counts, total, movements, counterparties, accounts] = await Promise.all([
            prisma.bankMovement.groupBy({ by: ["status"], where, _count: { _all: true } }),
            prisma.bankMovement.count({ where: { ...where, status: { in: STATUS_OF[filter] } } }),
            prisma.bankMovement.findMany({
                where: { ...where, status: { in: STATUS_OF[filter] } },
                select: { receipt:{select:{reference:true}}, id: true, date: true, originDate: true, description: true, amount: true, usdAmount: true, installmentNo: true, installmentOf: true, itemKind: true, status: true, target: true, accountCode: true, matchSource: true, counterparty: { select: { id: true, name: true } } },
                orderBy: [{ date: "asc" }, { seq: "asc" }],
                // Con filtros de columna se necesitan todos para filtrar antes de paginar.
                ...(filtered ? {} : { skip: (page - 1) * PAGE, take: PAGE }),
            }),
            prisma.clientCounterparty.findMany({ where: { organizationId, clientId: id }, select: { id: true, name: true, docNumber: true }, orderBy: { name: "asc" } }),
            prisma.chartAccount.findMany({ where: { organizationId, clientId: id, imputable: true, active: true }, select: { code: true, name: true }, orderBy: { code: "asc" } }),
        ]);
        const groups = roleAllows(ROLES_UPDATE, role) ? (await listMovementGroups(prisma, { organizationId, clientId: id }, fa.id, ym)).filter((g) => g.count > 1 || g.suggestion).slice(0, 60) : [];
        return { clientName: client.name, fa, counts, total, movements, counterparties, accounts, groups, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    if (!guard.data) notFound();
    const { clientName, fa, counts, total, movements, counterparties, accounts, groups, canEdit } = guard.data;
    const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
    const names = new Map(accounts.map((a) => [a.code, a.name]));
    const base = `/client/${id}/conciliacion/${fa.id}/${ym}`;
    const isCard = fa.kind === "CARD";
    const dmy = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("/");
    const usd = isCard || fa.currency === "USD";
    const all = movements.map((mv) => ({
        mv,
        date: dmy(isCard && mv.originDate ? mv.originDate : mv.date),
        installment: mv.installmentNo && mv.installmentOf ? `${mv.installmentNo} de ${mv.installmentOf}` : "—",
        ars: formatMoney((isCard ? mv.amount.neg() : mv.amount).toString()),
        usd: mv.usdAmount ? (isCard ? mv.usdAmount.neg() : mv.usdAmount).toFixed(2).replace(".", ",") : "—",
        source: mv.matchSource ? SOURCE[mv.matchSource as keyof typeof SOURCE] ?? mv.matchSource : null,
        current: mv.target === "OWN_TRANSFER" ? "Transferencia entre cuentas propias"
            : mv.target === "COUNTERPARTY" ? `${mv.counterparty?.name ?? "Ficha"} → ${mv.accountCode ?? ""} ${mv.accountCode ? names.get(mv.accountCode) ?? "" : ""}`
            : mv.accountCode ? `${mv.accountCode} ${names.get(mv.accountCode) ?? ""}` : "Sin imputar",
    }));
    const columns: FilterColumn<(typeof all)[number]>[] = [
        { key: "fecha", label: "Fecha", kind: "date", text: (r) => r.date },
        { key: "descripcion", label: "Descripción", text: (r) => r.mv.description },
        ...(isCard ? [{ key: "cuota", label: "Cuota", text: (r: (typeof all)[number]) => r.installment }] : []),
        { key: "importe", label: "Importe ARS", kind: "amount", text: (r) => r.ars },
        ...(usd ? [{ key: "usd", label: "U$S", kind: "amount" as const, text: (r: (typeof all)[number]) => r.usd }] : []),
        { key: "imputacion", label: "Imputación", text: (r) => [r.current, r.source, r.mv.receipt?.reference].filter(Boolean).join(" ") },
    ];
    const found = filterRows(all, columns, state);
    const shown = filtered ? found.length : total;
    const pages = Math.max(1, Math.ceil(shown / PAGE));
    const current = filtered ? Math.min(page, pages) : page;
    const rows = filtered ? found.slice((current - 1) * PAGE, current * PAGE) : all;
    const href = (estado: Filter, pagina = 1, extra = tableParams(state)) => `${base}?${new URLSearchParams({ estado, ...(pagina > 1 ? { pagina: String(pagina) } : {}), ...extra })}`;

    return (
        <div className="container">
            <Link href={`/client/${id}/conciliacion`} style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>&larr; Conciliación bancaria</Link>
            <h1>{fa.label} · {String(m).padStart(2, "0")}/{y}</h1>
            <p className="muted">{clientName}{isCard && " · resumen de tarjeta: las compras en cuotas se registran por el total la primera vez que aparecen"} · {count("CONFIRMED")} confirmados · {count("SUGGESTED")} sugeridos · {count("PENDING")} sin imputar. Los sugeridos y sin imputar se pueden revisar acá; el asiento del mes los toma como están (los sin imputar van a «Partidas pendientes de imputación»).</p>
            <nav style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", margin: "var(--spacing-md) 0" }}>
                {(Object.keys(FILTERS) as Filter[]).map((f) => (f === filter ? <strong key={f}>{FILTERS[f]}</strong> : <Link key={f} href={href(f)}>{FILTERS[f]}</Link>))}
            </nav>
            {canEdit && filter !== "confirmados" && (
                <BulkGroups
                    clientId={id} financialAccountId={fa.id} ym={ym}
                    groups={groups.map((g) => {
                        const s = g.suggestion;
                        const cp = s?.counterpartyId ? counterparties.find((c) => c.id === s.counterpartyId)?.name : null;
                        const label = !s ? null : s.target === "OWN_TRANSFER" ? "Transferencia entre cuentas propias" : s.target === "COUNTERPARTY" ? `${cp ?? "Ficha"} → ${s.accountCode ?? ""}` : `${s.accountCode ?? ""} ${s.accountCode ? names.get(s.accountCode) ?? "" : ""}`;
                        return { key: g.key, direction: g.direction, count: g.count, total: (isCard ? g.total.startsWith("-") ? g.total.slice(1) : `-${g.total}` : g.total), sample: g.sample, suggestionLabel: label, suggestionCount: s?.count ?? 0 };
                    })}
                    counterparties={counterparties.map((c) => ({ id: c.id, label: `${c.name} · ${c.docNumber}` }))}
                    accounts={accounts.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}` }))}
                />
            )}
            {filtered && <p className="filter-bar" role="status">Mostrando {shown} de {total}. <Link href={href(filter, 1, {})} className="btn btn-secondary btn-sm">Quitar filtros</Link></p>}
            {total === 0 ? <p className="muted">No hay movimientos con ese filtro.</p> : (
                <table className="table table-cards">
                    <thead><tr>{columns.map((c) => <th key={c.key} className={c.kind === "amount" ? "num" : undefined}><HeaderFilter label={c.label} sortKey={c.key} align={c.kind === "amount" ? "right" : "left"} filter={{ kind: c.kind === "amount" || c.kind === "date" ? c.kind : "text", param: filterParam(c.key) }} /></th>)}</tr></thead>
                    <tbody>
                        {rows.length === 0 && <tr><td colSpan={columns.length} style={{ textAlign: "center", color: "var(--secondary)" }}>Ningún movimiento cumple los filtros.</td></tr>}
                        {rows.map(({ mv, ...r }) => (
                                <tr key={mv.id} data-status={mv.status}>
                                    <td data-label="Fecha">{r.date}</td>
                                    <td className="text-sm" data-label="Descripción">{mv.description}{isCard && mv.itemKind === "TAX" && <span className="muted"> · impuesto o cargo</span>}{isCard && mv.itemKind === "CREDIT" && <span className="muted"> · devolución</span>}</td>
                                    {isCard && <td className="nowrap text-sm" data-label="Cuota">{r.installment}</td>}
                                    <td className="num" data-label="Importe ARS">{r.ars}</td>
                                    {usd && <td className="num" data-label="U$S">{r.usd}</td>}
                                    <td className="cell-wide" data-label="Imputación">
                                        {mv.receipt&&<p>Pago contabilizado · {mv.receipt.reference}</p>}
                                        <MovementAssign
                                            clientId={id}
                                            movementId={mv.id}
                                            status={mv.status as "PENDING" | "SUGGESTED" | "CONFIRMED"}
                                            current={r.current}
                                            source={r.source}
                                            canEdit={canEdit&&!mv.receipt}
                                            counterparties={counterparties.map((c) => ({ id: c.id, label: `${c.name} · ${c.docNumber}` }))}
                                            accounts={accounts.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}` }))}
                                        />
                                    </td>
                                </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {pages > 1 && (
                <p className="text-sm">
                    Página {current} de {pages} · {current > 1 && <Link href={href(filter, current - 1)}>anterior</Link>} {current < pages && <Link href={href(filter, current + 1)}>siguiente</Link>}
                </p>
            )}
        </div>
    );
}
