import { NextResponse } from "next/server";
import { setIssuerLogo } from "@/lib/arca-billing/issuer";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_BILLING } from "@/lib/auth/roles";

// PUT { logo }: el estudio cambia o quita (null) el logo de los comprobantes del cliente.
export const PUT = withApiAuthz(async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, client } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    const body = (await parseJsonBody(request)) as { logo?: unknown } | null;
    await setIssuerLogo({ organizationId, clientId: id, targetCuit: client.cuit.replace(/\D/g, "") }, profileId, body?.logo);
    return NextResponse.json({ ok: true });
});
