import { NextResponse } from "next/server";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ValidationError } from "@/lib/auth/errors";
import type { Role } from "@prisma/client";
import { ROLES_BILLING, ROLES_ORG_DELETE } from "@/lib/auth/roles";
import { chooseIssuerPoint, issuerViews, setIssuerEnabled, verifyIssuer, type IssuerScope } from "@/lib/arca-billing/issuer";
import { suggestPrint } from "@/lib/arca-billing/print-suggestion";
import { isBillingService } from "@/lib/arca-billing/services";

type Context = { params: Promise<{ id: string }> };
export const maxDuration = 26;

async function open(request: Request, context: Context, roles: readonly Role[] = ROLES_BILLING) {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, roles, { module: "IVA" });
    const body = await request.json().catch(() => null) as { service?: unknown; point?: unknown; enabled?: unknown; print?: unknown } | null;
    if (!isBillingService(body?.service)) throw new ValidationError("Servicio inválido.", "service");
    const scope: IssuerScope = { organizationId, clientId: id, targetCuit: client.cuit.replace(/\D/g, "") };
    return { profileId, scope, service: body.service, point: body.point, enabled: body.enabled, print: body.print };
}
const reply = async (scope: IssuerScope) => NextResponse.json({ issuers: await issuerViews(scope) }, { headers: { "Cache-Control": "private, no-store" } });

// GET: propone los datos impresos que faltan, desde la constancia guardada. No guarda nada.
export const GET = withApiAuthz(async (_request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_ORG_DELETE, { module: "IVA" });
    return NextResponse.json(await suggestPrint({ organizationId, clientId: id, targetCuit: client.cuit.replace(/\D/g, "") }), { headers: { "Cache-Control": "private, no-store" } });
});

// POST: le pregunta a ARCA si el cliente delegó el servicio y qué puntos de venta tiene. No emite nada.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { profileId, scope, service } = await open(request, context);
    await verifyIssuer(scope, profileId, service);
    return reply(scope);
});

// PUT: elige con qué punto de venta va a emitir.
export const PUT = withApiAuthz(async (request: Request, context: Context) => {
    const { profileId, scope, service, point } = await open(request, context);
    await chooseIssuerPoint(scope, profileId, service, Number(point));
    return reply(scope);
});

// PATCH: el titular del estudio activa o apaga la emisión real.
export const PATCH = withApiAuthz(async (request: Request, context: Context) => {
    const { profileId, scope, service, enabled, print } = await open(request, context, ROLES_ORG_DELETE);
    if (service !== "WSFE" || typeof enabled !== "boolean") throw new ValidationError("Por ahora sólo se emiten facturas del país.", "service");
    await setIssuerEnabled(scope, profileId, enabled, print);
    return reply(scope);
});
