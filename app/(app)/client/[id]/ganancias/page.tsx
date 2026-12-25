import Link from "next/link";
import prisma from "@/lib/prisma";
import { AccessNotice } from "@/app/_components/access-notice";
import { todayInArgentina } from "@/lib/activity-catalog/date";
import { clientScopeWhere, guardPage, requireAuthenticatedProfile, requireClientAccess } from "@/lib/auth/authz";
import { NotFoundError } from "@/lib/auth/errors";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { isClosed, loadCompanyTax, loadPartnerShares } from "@/lib/income-tax/company-store";
import { loadIncomeTaxYear } from "@/lib/income-tax/store";
import { isHumanCuit } from "@/lib/income-tax/types";
import { CompanyTaxForm } from "./company-tax-form";
import { IncomeTaxForm } from "./income-tax-form";

export const dynamic = "force-dynamic";

export default async function IncomeTaxPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ anio?: string; ejercicio?: string }> }) {
    const { id } = await params;
    const today = todayInArgentina(), thisYear = Number(today.slice(0, 4));
    const { anio, ejercicio } = await searchParams, asked = Number(anio);
    const year = Number.isInteger(asked) && asked >= 2020 && asked <= thisYear ? asked : thisYear;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const access = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const { organizationId, role } = access;
        const client = await prisma.client.findFirst({ where: { id, organizationId }, select: { name: true, cuit: true, condition: true, activities: { where: { nomenclator: "ARCA" }, select: { code: true, description: true } } } });
        if (!client) throw new NotFoundError();
        const canEdit = roleAllows(ROLES_UPDATE, role);
        if (!isHumanCuit(client.cuit)) {
            const years = await prisma.fiscalYear.findMany({ where: { organizationId, clientId: id }, select: { id: true, name: true, status: true }, orderBy: { endDate: "desc" } });
            // Sin elección: el último cerrado; si no hay, el más reciente.
            const chosen = years.find((y) => y.id === ejercicio) ?? years.find((y) => isClosed(y.status)) ?? years[0];
            return { kind: "company" as const, client, canEdit, years, view: chosen ? await prisma.$transaction((tx) => loadCompanyTax(tx, { organizationId, clientId: id }, chosen.id)) : null };
        }
        const monotributo = client.condition === "Monotributo";
        const shares = await prisma.$transaction((tx) => loadPartnerShares(tx, organizationId, client.cuit, year, clientScopeWhere(access)));
        return { kind: "person" as const, monotributo, client, canEdit, shares, loaded: await loadIncomeTaxYear(prisma, { organizationId, clientId: id }, year, today, monotributo, shares.shares) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    if (guard.data.kind === "company") {
        const { client, canEdit, years, view } = guard.data;
        return (
            <div className="container stack-lg">
                <header className="page-header" style={{ marginBottom: 0 }}>
                    <div>
                        <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                        <h1>Ganancias · {client.name}</h1>
                        <p className="subtitle">Del resultado del balance al impositivo, para comparar con la declaración de ARCA (F.713).</p>
                    </div>
                    <nav aria-label="Ejercicio" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                        {years.map((y) => <Link key={y.id} href={`/client/${id}/ganancias?ejercicio=${y.id}`} className={`btn btn-sm ${y.id === view?.fiscalYear.id ? "btn-primary" : "btn-secondary"}`} aria-current={y.id === view?.fiscalYear.id ? "page" : undefined}>{y.name}</Link>)}
                    </nav>
                </header>
                {!view ? <section className="card"><p>Este cliente todavía no tiene ejercicios contables. Creá el primero en Contabilidad para partir de su balance.</p></section>
                    : view.exempt ? <section className="card"><p>La entidad figura como exenta de Ganancias en sus datos. Si no lo está, corregilo en los datos de la entidad.</p></section>
                        : <CompanyTaxForm key={`${view.fiscalYear.id}-${view.version}`} clientId={id} canEdit={canEdit} view={view} />}
            </div>
        );
    }
    const { client, canEdit, loaded, monotributo, shares } = guard.data;
    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Ganancias {year} · {client.name}</h1>
                    <p className="subtitle">Resultado por categoría, deducciones, impuesto y saldo del año, para comparar con la declaración de ARCA.</p>
                </div>
                <nav aria-label="Año" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    {[thisYear, thisYear - 1, thisYear - 2].map((y) => <Link key={y} href={`/client/${id}/ganancias?anio=${y}`} className={`btn btn-sm ${y === year ? "btn-primary" : "btn-secondary"}`} aria-current={y === year ? "page" : undefined}>{y}</Link>)}
                </nav>
            </header>
            <IncomeTaxForm key={`${year}-${loaded.version}`} clientId={id} year={year} canEdit={canEdit} currentMonotributo={monotributo} yearClosed={year < thisYear} descriptions={Object.fromEntries(client.activities.map((a) => [a.code, a.description]))} shares={shares} {...loaded} />
        </div>
    );
}
