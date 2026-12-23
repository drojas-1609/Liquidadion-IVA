import {UsdImport} from "./usd-import";
import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { formatMoney } from "@/lib/format";
import { sum } from "@/lib/decimal";
import { UploadStatement } from "./upload-statement";
import { EntryButton } from "./entry-button";
import { FxButton } from "./fx-button";
import { cardPaymentControl } from "@/lib/card-statements/payments";

export const dynamic = "force-dynamic";
const fmtIso = (iso: string) => iso.split("-").reverse().join("/");

const fmtDate = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("/");
const ymOf = (d: Date) => d.toISOString().slice(0, 7);

/**
 * Pagos y conciliación (fase 1): cuentas bancarias y billeteras del cliente,
 * carga mensual de extractos y, por cuenta y mes, estado de la imputación,
 * asiento generado y saldo del extracto contra el saldo contable.
 */
export default async function ReconciliationPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const [accounts, financial, groups, entries,usdMonths] = await Promise.all([
            prisma.chartAccount.findMany({ where: { organizationId, clientId: id, imputable: true, active: true }, select: { id: true, code: true, name: true, role: true }, orderBy: { code: "asc" } }),
            prisma.financialAccount.findMany({
                where: { organizationId, clientId: id },
                select: { id: true, label: true, kind: true, format: true, currency:true, accountType:true, bankKey:true, accountRef: true, chartAccountCode: true, active: true, statements: { select: { dateFrom: true, dateTo: true, closing: true, movementCount: true, newMovementCount: true }, orderBy: { dateTo: "desc" }, take: 6 } },
                orderBy: { label: "asc" },
            }),
            prisma.bankMovement.groupBy({ by: ["financialAccountId", "date", "status"], where: { organizationId, clientId: id }, _count: { _all: true }, _sum: { amount: true } }),
            prisma.journalEntry.findMany({ where: { organizationId, clientId: id, OR: [{ sourceKey: { startsWith: "BANK:" } }, { sourceKey: { startsWith: "CARD:" } }] }, select: { number: true, sourceKey: true, updatedAt: true } }),
            prisma.bankStatement.findMany({where:{organizationId,clientId:id,format:"USD_MONTH"},select:{financialAccountId:true,dateFrom:true,opening:true,closing:true,usdClosing:true,exchangeRate:true,inflows:true,outflows:true}}),
        ]);
        const payments = await cardPaymentControl(prisma, { organizationId, clientId: id });
        return { usdMonths, clientName: client.name, accounts, financial, groups, entries, payments, canEdit: roleAllows(ROLES_UPDATE, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { clientName, accounts, financial, groups, entries, payments, canEdit } = guard.data;

    // Resumen por cuenta y mes (aaaa-mm).
    type Month = { ym: string; total: number; pending: number; suggested: number; net: ReturnType<typeof sum> };
    const months = new Map<string, Map<string, Month>>();
    for (const g of groups) {
        const ym = ymOf(g.date);
        const byAcc = months.get(g.financialAccountId) ?? new Map<string, Month>();
        const m = byAcc.get(ym) ?? { ym, total: 0, pending: 0, suggested: 0, net: sum([]) };
        m.total += g._count._all;
        if (g.status === "PENDING") m.pending += g._count._all;
        if (g.status === "SUGGESTED") m.suggested += g._count._all;
        m.net = m.net.plus(g._sum.amount ?? 0);
        byAcc.set(ym, m);
        months.set(g.financialAccountId, byAcc);
    }
    const usdByMonth=new Map(guard.data.usdMonths.map(st=>[st.financialAccountId+":"+ymOf(st.dateFrom),st]));
    for(const st of guard.data.usdMonths){
        const ym=ymOf(st.dateFrom);
        const group=months.get(st.financialAccountId)??new Map<string,Month>();
        if(!group.has(ym))group.set(ym,{ym,total:0,pending:0,suggested:0,net:sum([])});
        months.set(st.financialAccountId,group);
    }
    const entryBy = new Map(entries.map((e) => [e.sourceKey as string, e]));
    const names = new Map(accounts.map((a) => [a.code, a.name]));
    const defaultFor = (kind: "BANK" | "WALLET") => accounts.find((a) => a.role === (kind === "WALLET" ? "WALLET" : "BANK"))?.code ?? "";
    const cardDefault = accounts.find((a) => a.name === "Tarjeta de crédito a pagar")?.code ?? "";

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <h1>Conciliación bancaria</h1>
                <p><Link href={`/client/${id}/conciliacion/reporte`}>Reporte de conciliación (extractos vs. saldo contable)</Link></p>
                <p className="muted">
                    {clientName} · cargá cada mes los extractos en PDF de bancos y billeteras (Banco Nación, Galicia, Santander y Mercado Pago), los Excel de Hipotecario (CA, XLSX) y Santa Cruz (XLS) y los resúmenes de tarjetas de crédito (Santander, Galicia, Banco Nación y Visa Signature del Hipotecario).
                    La app controla que los saldos cierren, imputa cada movimiento a la ficha o a la cuenta que corresponde y arma el asiento del mes.
                    Lo que no reconoce queda para revisar; con «Recordar» la próxima vez se imputa solo.
                </p>
            </div>

            {canEdit && (
                accounts.length === 0
                    ? <p className="muted">El cliente no tiene plan de cuentas. Aplicá un plan modelo en Contabilidad → Plan de cuentas.</p>
                    : <UploadStatement clientId={id} accounts={accounts.map((a) => ({ code: a.code, label: `${a.code} · ${a.name}` }))} defaults={{ BANK: defaultFor("BANK"), WALLET: defaultFor("WALLET"), CARD: cardDefault }} />
            )}

            {financial.length === 0 ? (
                <p className="muted" style={{ marginTop: "var(--spacing-lg)" }}>Todavía no hay extractos cargados.</p>
            ) : financial.map((fa) => {
                const ms = [...(months.get(fa.id)?.values() ?? [])].sort((a, b) => b.ym.localeCompare(a.ym));
                return (
                    <section key={fa.id} className="card" style={{ marginTop: "var(--spacing-lg)" }}>
                        <h2 style={{ marginTop: 0 }}>{fa.label}</h2>
                        <p className="muted text-sm">
                            {fa.kind === "WALLET" ? "Billetera" : fa.kind === "CARD" ? "Tarjeta de crédito" : "Banco"} · {fa.accountType} {fa.currency} · terminada en {(fa.bankKey??fa.accountRef).slice(-4)} · cuenta del plan {fa.chartAccountCode} {names.get(fa.chartAccountCode) ?? "(no está en el plan o no es imputable)"}
                            {fa.statements[0] && (fa.kind === "CARD"
                                ? <> · último resumen con cierre {fmtDate(fa.statements[0].dateTo)}, total a pagar {formatMoney(fa.statements[0].closing.toString())}</>
                                : <> · último extracto {fmtDate(fa.statements[0].dateFrom)} al {fmtDate(fa.statements[0].dateTo)}, saldo {formatMoney(fa.statements[0].closing.toString())}</>)}
                        </p>
                        {canEdit&&fa.currency==="USD"&&fa.active&&<UsdImport clientId={id} accountId={fa.id}/>}
                        <table className="table table-cards">
                            <thead><tr><th>Mes</th><th>Movimientos</th><th>Para revisar</th><th>{fa.kind === "CARD" ? "Consumos del mes (pesos)" : "Neto del mes"}</th><th>Asiento</th><th></th></tr></thead>
                            <tbody>
                                {ms.map((m) => {
                                    const [y, mo] = m.ym.split("-").map(Number);
                                    const usd=usdByMonth.get(fa.id+":"+m.ym);
                                    const idle=usd&&m.total===0&&usd.opening.eq(usd.closing);
                                    const entry = entryBy.get(`${fa.kind === "CARD" ? "CARD" : "BANK"}:${fa.id}:${m.ym}`);
                                    return (
                                        <tr key={m.ym}>
                                            <td data-label="Mes"><Link href={`/client/${id}/conciliacion/${fa.id}/${m.ym}`}>{String(mo).padStart(2, "0")}/{y}</Link></td>
                                            <td data-label="Movimientos">{m.total}</td>
                                            <td data-label="Para revisar">{m.pending + m.suggested === 0 ? "—" : <Link href={`/client/${id}/conciliacion/${fa.id}/${m.ym}`}>{m.pending > 0 ? `${m.pending} sin imputar` : ""}{m.pending > 0 && m.suggested > 0 ? " · " : ""}{m.suggested > 0 ? `${m.suggested} sugeridos` : ""}</Link>}</td>
                                            <td data-label={fa.kind === "CARD" ? "Consumos" : "Neto"}>{formatMoney((fa.kind === "CARD" ? m.net.neg() : m.net).toString())}
                                            {usd&&<div className="text-sm">Cierre USD {usd.usdClosing?.toFixed(2)} · TC {usd.exchangeRate?.toString()} · ARS {formatMoney(usd.closing.toFixed(2))}<br/>Diferencia de cambio $ {formatMoney(usd.closing.minus(usd.opening).minus(m.net).toFixed(2))}</div>}</td>
                                            <td data-label="Asiento">{entry ? `N° ${entry.number}` : idle ? "Sin variación" : <span className="muted">sin generar</span>}</td>
                                            <td>{canEdit && !idle && <EntryButton clientId={id} financialAccountId={fa.id} year={y} month={mo} regenerate={!!entry} />}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {fa.kind === "CARD" && (payments.get(fa.id) ?? []).length > 0 && (
                            <>
                                <h3>Pago de los resúmenes</h3>
                                <p className="text-sm muted">Pagos confirmados e imputados a la cuenta de la tarjeta en los extractos bancarios, entre el cierre y 10 días después del vencimiento.{(payments.get(fa.id) ?? [])[0]?.shared && <strong> Otras tarjetas usan la misma cuenta del plan: verificá que cada pago corresponda a esta tarjeta antes de registrar una diferencia de cambio.</strong>}</p>
                                <table className="table">
                                    <thead><tr><th>Cierre</th><th>Vencimiento</th><th style={{ textAlign: "right" }}>A pagar</th><th>Estado</th><th style={{ textAlign: "right" }}>Diferencia de cambio</th><th></th></tr></thead>
                                    <tbody>
                                        {[...(payments.get(fa.id) ?? [])].reverse().map(({ statement: st, status, fxEntry }) => (
                                            <tr key={st.id}>
                                                <td>{fmtIso(st.closeDate)}</td>
                                                <td>{st.dueDate ? fmtIso(st.dueDate) : "—"}</td>
                                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{formatMoney(st.totalArs.toString())}{st.totalUsd.isPositive() ? ` + U$S ${st.totalUsd.toFixed(2).replace(".", ",")}` : ""}</td>
                                                <td className="text-sm">
                                                    {status.kind === "NOTHING_DUE" && "Sin saldo"}
                                                    {status.kind === "NONE" && <strong>Sin pago encontrado</strong>}
                                                    {status.kind === "PAID" && <>Pagado: {status.payments.map((p) => `${fmtIso(p.date)} ${formatMoney(p.amount.toString())} (${p.label})`).join(" + ")}{status.impliedRate ? ` · TC del pago ${status.impliedRate.toFixed(2).replace(".", ",")}` : ""}</>}
                                                    {status.kind === "DIFFERENT" && <strong>Pagos por {formatMoney(status.paid.toString())} distintos del total ({formatMoney(status.expected.toString())}): revisar</strong>}
                                                </td>
                                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{status.kind === "PAID" && !status.fxDiff.isZero() ? formatMoney(status.fxDiff.toString()) : "—"}</td>
                                                <td>{canEdit && status.kind === "PAID" && !status.fxDiff.isZero() && <FxButton clientId={id} statementId={st.id} regenerate={fxEntry !== null} />}{fxEntry !== null && <span className="text-sm"> N° {fxEntry}</span>}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </>
                        )}
                    </section>
                );
            })}
        </div>
    );
}
