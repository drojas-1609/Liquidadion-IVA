import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { ForbiddenError, ValidationError } from "@/lib/auth/errors";
import { acknowledgeArcaChanges, createCounterpartiesFromInvoices, refreshArcaActivities } from "@/lib/counterparty-sync";
import { arcaActivityLookup, canLookupArcaPadron } from "@/lib/arca-padron/activity-lookup";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/counterparties/arca-sync — fichas automáticas (Proveedores y clientes):
//   { action: "CREATE_FROM_INVOICES" }  crea las fichas que falten desde los comprobantes ya cargados;
//   { action: "REFRESH" }               completa una tanda de actividades desde el padrón de ARCA;
//   { action: "ACK_CHANGES", ids? }      marca como vistos los avisos de cambio de actividad.
// Orden: auth -> acceso al cliente con módulo IVA y rol de edición (404/403) -> cuerpo (422) -> acción.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id: clientId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const access = await requireClientAccess(profileId, clientId, ROLES_UPDATE, { module: "IVA" });
    const scope = { organizationId: access.organizationId, clientId };
    const body = await parseJsonBody(request);
    const action = typeof body === "object" && body !== null ? (body as { action?: unknown }).action : undefined;
    switch (action) {
        case "CREATE_FROM_INVOICES": {
            const r = await createCounterpartiesFromInvoices(prisma, scope, profileId);
            const arca = (await canLookupArcaPadron(profileId, scope.organizationId)) ? await refreshArcaActivities(prisma, scope, profileId, arcaActivityLookup({ profileId, organizationId: scope.organizationId }), { max: 8, budgetMs: 8_000 }) : null;
            return NextResponse.json({ created: r.created, arca }, { status: 200 });
        }
        case "REFRESH": {
            // Mismo permiso que la consulta desde la ficha (módulo ARCA_PADRON).
            if (!(await canLookupArcaPadron(profileId, scope.organizationId))) throw new ForbiddenError("No tenés permiso para consultar el padrón de ARCA.");
            const arca = await refreshArcaActivities(prisma, scope, profileId, arcaActivityLookup({ profileId, organizationId: scope.organizationId }), { max: 10, budgetMs: 15_000 });
            return NextResponse.json({ arca }, { status: 200 });
        }
        case "ACK_CHANGES": {
            const raw = (body as { ids?: unknown }).ids;
            if (raw !== undefined && (!Array.isArray(raw) || raw.length > 200 || raw.some((x) => typeof x !== "string" || !/^[a-z0-9]{1,40}$/i.test(x)))) throw new ValidationError("ids inválidos", "ids");
            const count = await acknowledgeArcaChanges(prisma, scope, profileId, raw as string[] | undefined);
            return NextResponse.json({ count }, { status: 200 });
        }
        default:
            throw new ValidationError("acción desconocida", "action");
    }
});
