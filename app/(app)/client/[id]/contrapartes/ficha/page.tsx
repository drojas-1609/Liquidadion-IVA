import Link from "next/link";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, guardPage } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { AccessNotice } from "@/app/_components/access-notice";
import { DOCUMENT_TYPES, VAT_CONDITIONS } from "@/lib/arca/catalogs";
import { JURISDICTIONS } from "@/lib/iibb/jurisdictions";
import { loadCounterpartyProfile } from "@/lib/counterparty-profile";
import { CounterpartyForm } from "./counterparty-form";

export const dynamic = "force-dynamic";

type Raw = string | string[] | undefined;
const one = (v: Raw) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Ficha completa de un proveedor o cliente (alta si no viene documento). */
export default async function CounterpartyProfilePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, Raw>> }) {
    const { id } = await params;
    const sp = await searchParams;
    const category = one(sp?.tipo) === "clientes" ? "SALES" : "PURCHASES";
    const dt = one(sp?.docType);
    const docType = /^\d{1,2}$/.test(dt) ? Number(dt) : null;
    const rawDoc = one(sp?.doc);
    const docNumber = /^[A-Za-z0-9]{1,20}$/.test(rawDoc) && docType !== null ? rawDoc : "";

    const guard = await guardPage(async () => {
        const { profileId } = await requireAuthenticatedProfile();
        const { organizationId, role, client } = await requireClientAccess(profileId, id, ROLES_READ, { module: "IVA" });
        const data = await loadCounterpartyProfile(prisma, { organizationId, clientId: id }, category, docNumber ? docType : null, docNumber);
        return { canEdit: ROLES_UPDATE.includes(role), clientName: client.name, ...data };
    });
    if (!guard.ok) return <AccessNotice notice={guard.notice} />;
    const { canEdit, clientName, view, activities, accounts } = guard.data;
    const providers = category === "PURCHASES";
    const title = view.docNumber ? view.name || view.docNumber : providers ? "Nuevo proveedor" : "Nuevo cliente";

    return (
        <div className="container">
            <div style={{ marginBottom: "var(--spacing-lg)" }}>
                <Link href={`/client/${id}/contrapartes?tipo=${providers ? "proveedores" : "clientes"}`} style={{ color: "var(--secondary)", fontSize: "0.875rem", display: "inline-block", marginBottom: "var(--spacing-xs)" }}>
                    &larr; {providers ? "Proveedores" : "Clientes"}
                </Link>
                <h1>{title}</h1>
                <p className="muted">
                    {clientName} · {providers ? "proveedor" : "cliente"}
                    {view.docNumber && <> · <Link href={`/client/${id}/comprobantes?${new URLSearchParams({ libro: providers ? "compras" : "ventas", q: view.docNumber })}`}>{view.invoices} comprobante(s)</Link></>}
                    {!view.exists && view.docNumber && " · todavía sin ficha guardada (datos tomados del último comprobante)"}
                </p>
            </div>
            <CounterpartyForm
                key={`${view.docType}-${view.docNumber}`}
                clientId={id}
                view={view}
                canEdit={canEdit}
                documentTypes={DOCUMENT_TYPES.map((d) => ({ code: d.code, label: `${d.code} · ${d.label}` }))}
                conditions={VAT_CONDITIONS.map((c) => ({ code: c.code, label: c.label }))}
                provinces={JURISDICTIONS.map((j) => ({ code: j.code, label: j.name }))}
                activities={activities}
                accounts={accounts}
            />
        </div>
    );
}
