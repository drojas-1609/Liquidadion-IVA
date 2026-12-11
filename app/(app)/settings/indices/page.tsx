import Link from "next/link";
import prisma from "@/lib/prisma";
import { guardPage, requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole } from "@/lib/auth/authz";
import { ROLES_CONFIG, ROLES_READ, roleAllows } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { AccessNotice } from "@/app/_components/access-notice";
import { FACPCE_INDEX_PAGE } from "@/lib/eecc/facpce-index";
import { loadIndexOverview } from "@/lib/eecc/facpce-index-service";
import { IndexActions } from "./index-actions";

export const dynamic = "force-dynamic";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const monthName = (m: string) => { const [y, mm] = m.split("-").map(Number); return `${MONTHS[mm - 1]} ${y}`; };
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const fmt = (v: string) => Number(v).toLocaleString("es-AR", { minimumFractionDigits: 4, maximumFractionDigits: 4 });

// Configuración → Índices FACPCE: serie para el ajuste por inflación, tomada de la
// planilla oficial de FACPCE por una tarea diaria. Lo ven todos; buscar ahora y
// aceptar revisiones, propietario y administración.
export default async function IndicesSettingsPage(props: { searchParams: Promise<{ todos?: string }> }) {
    const { todos } = await props.searchParams;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId } = await resolveActiveOrganization(profileId);
        const { role } = await requireOrganizationRole(profileId, organizationId, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        return { overview: await loadIndexOverview(prisma), canEdit: roleAllows(ROLES_CONFIG, role) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { overview, canEdit } = guard.data;
    const { indices, lastImport, pendingMonth, nextPublication, discrepancies } = overview;
    const shown = todos === "1" ? indices : indices.slice(0, 36);
    return (
        <div className="container" style={{ maxWidth: "1000px" }}>
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href="/settings" style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
                    &larr; Volver a Configuración
                </Link>
                <h1>Índices FACPCE</h1>
                <p className="muted">
                    Índice para la reexpresión en moneda de cierre (Res. JG FACPCE 539/18, «IPC nacional empalme IPIM»). Se toma sólo de la
                    planilla oficial publicada en <a href={FACPCE_INDEX_PAGE} target="_blank" rel="noopener noreferrer">la página de índices de FACPCE</a>;
                    la app la revisa todos los días y agrega el mes nuevo cuando sale. Nunca se estima un índice faltante.
                </p>
            </div>

            <section className="card" style={{ marginBottom: "var(--spacing-lg)" }}>
                <h2 style={{ marginTop: 0 }}>Estado</h2>
                <ul className="text-sm" style={{ margin: 0 }}>
                    <li>Último índice cargado: {indices[0] ? <strong>{monthName(indices[0].month)} · {fmt(indices[0].value)}</strong> : <strong>ninguno todavía</strong>}</li>
                    {pendingMonth && <li>Próximo: {monthName(pendingMonth)}{nextPublication ? `, que FACPCE anuncia para el ${dmy(nextPublication)}` : ""}.</li>}
                    {lastImport && (
                        <li>
                            Última lectura: {new Date(lastImport.at).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })} ({lastImport.trigger === "MANUAL" ? "pedida a mano" : "automática"}) ·{" "}
                            {lastImport.status === "OK" ? (lastImport.added ? `se agregaron ${lastImport.added} meses` : "sin meses nuevos") : <span style={{ color: "var(--error)" }}>falló: {lastImport.error}</span>}
                        </li>
                    )}
                </ul>
                {discrepancies.length > 0 && (
                    <div style={{ marginTop: "var(--spacing-md)" }}>
                        <p className="text-sm"><strong>FACPCE publica otro valor para meses ya cargados.</strong> No se cambian solos: revisá y aceptá cada uno.</p>
                        <table className="table text-sm">
                            <thead><tr><th>Mes</th><th style={{ textAlign: "right" }}>Cargado</th><th style={{ textAlign: "right" }}>Publicado hoy</th><th /></tr></thead>
                            <tbody>
                                {discrepancies.map((d) => (
                                    <tr key={d.month}><td>{monthName(d.month)}</td><td style={{ textAlign: "right" }}>{d.stored}</td><td style={{ textAlign: "right" }}>{d.published}</td>
                                        <td>{canEdit && <IndexActions mode="accept" month={d.month} />}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {canEdit && <div style={{ marginTop: "var(--spacing-md)" }}><IndexActions mode="refresh" /></div>}
            </section>

            <section className="card">
                <h2 style={{ marginTop: 0 }}>Serie cargada</h2>
                {indices.length === 0 ? <p className="muted">Todavía no se cargó ningún índice.</p> : (
                    <>
                        <table className="table text-sm">
                            <thead><tr><th>Mes</th><th style={{ textAlign: "right" }}>Índice</th><th>Observación</th></tr></thead>
                            <tbody>
                                {shown.map((i) => (
                                    <tr key={i.month}><td>{monthName(i.month)}</td><td style={{ textAlign: "right" }}>{fmt(i.value)}</td>
                                        <td className="muted">{i.revisedAt && i.previousValue ? `revisado el ${dmy(i.revisedAt)} (antes ${fmt(i.previousValue)})` : ""}</td></tr>
                                ))}
                            </tbody>
                        </table>
                        {indices.length > shown.length && <p className="text-sm"><Link href="?todos=1">Ver los {indices.length} meses</Link></p>}
                        <p className="muted text-sm">Se muestran 4 decimales; los cálculos usan el valor exacto de la planilla.</p>
                    </>
                )}
            </section>
        </div>
    );
}
