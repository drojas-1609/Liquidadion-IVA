import { cuitLookupResponse } from "@/lib/arca-padron/lookup-response";
import { parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { requirePortal } from "@/lib/billing-portal";

// POST: el cliente busca en ARCA a quién le factura. Usa los mismos cupos que el estudio.
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId, scope } = await requirePortal();
    return cuitLookupResponse({ profileId, organizationId: scope.organizationId }, await parseJsonBody(request));
});
