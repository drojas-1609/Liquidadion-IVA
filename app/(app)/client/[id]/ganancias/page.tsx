import Link from "next/link";
import prisma from "@/lib/prisma";
import { AccessNotice } from "@/app/_components/access-notice";
import { todayInArgentina } from "@/lib/activity-catalog/date";
import { guardPage, requireAuthenticatedProfile, requireClientAccess } from "@/lib/auth/authz";
import { NotFoundError } from "@/lib/auth/errors";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ROLES_READ, ROLES_UPDATE, roleAllows } from "@/lib/auth/roles";
import { loadIncomeTaxYear } from "@/lib/income-tax/store";
import { isHumanCuit } from "@/lib/income-tax/types";
import { IncomeTaxForm } from "./income-tax-form";

export const dynamic = "force-dynamic";

export default async function IncomeTaxPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ anio?: string }> }) {
    const { id } = await params;
    const today = todayInArgentina(), thisYear = Number(today.slice(0, 4));
    const asked = Number((await searchParams).anio);
    const year = Number.isInteger(asked) && asked >= 2020 && asked <= thisYear ? asked : thisYear;
    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
        const client = await prisma.client.findFirst({ where: { id, organizationId }, select: { name: true, cuit: true, condition: true, activities: { where: { nomenclator: "ARCA" }, select: { code: true, description: true } } } });
        if (!client) throw new NotFoundError();
        const notice = !isHumanCuit(client.cuit) ? "Por ahora, el resumen es para personas humanas. Las sociedades vienen en la próxima etapa."
            : client.condition === "Monotributo" ? "Este cliente es monotributista: lo que factura en el régimen no va como ingreso gravado de Ganancias." : null;
        return { client, notice, canEdit: roleAllows(ROLES_UPDATE, role), loaded: notice ? null : await loadIncomeTaxYear(prisma, { organizationId, clientId: id }, year, today) };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { client, notice, canEdit, loaded } = guard.data;
    return (
        <div className="container stack-lg">
            <header className="page-header" style={{ marginBottom: 0 }}>
                <div>
                    <p className="eyebrow"><Link href={`/client/${id}/dashboard`}>← Volver al cliente</Link></p>
                    <h1>Ganancias {year} · {client.name}</h1>
                    <p className="subtitle">Ingresos y gastos del año por categoría, para comparar con la declaración de ARCA. Todavía no calcula deducciones personales ni el impuesto.</p>
                </div>
                <nav aria-label="Año" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    {[thisYear, thisYear - 1, thisYear - 2].map((y) => <Link key={y} href={`/client/${id}/ganancias?anio=${y}`} className={`btn btn-sm ${y === year ? "btn-primary" : "btn-secondary"}`} aria-current={y === year ? "page" : undefined}>{y}</Link>)}
                </nav>
            </header>
            {loaded
                ? <IncomeTaxForm key={`${year}-${loaded.version}`} clientId={id} year={year} canEdit={canEdit} descriptions={Object.fromEntries(client.activities.map((a) => [a.code, a.description]))} {...loaded} />
                : <section className="card"><p>{notice}</p></section>}
        </div>
    );
}
