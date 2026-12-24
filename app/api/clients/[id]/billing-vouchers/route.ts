import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_BILLING } from "@/lib/auth/roles";
import { voucherRequest } from "@/lib/arca-billing/voucher-request";

export const maxDuration = 26;

// POST { action }: revisar, emitir, consultar o registrar un comprobante (ver voucherRequest).
export const POST = withApiAuthz(async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    return NextResponse.json(await voucherRequest({ organizationId, clientId: id }, profileId, await parseJsonBody(request)), { headers: { "Cache-Control": "private, no-store" } });
});
