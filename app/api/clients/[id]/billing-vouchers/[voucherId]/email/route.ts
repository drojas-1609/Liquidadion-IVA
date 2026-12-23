import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_BILLING } from "@/lib/auth/roles";
import { issuedViews } from "@/lib/arca-billing/issue";
import { sendVoucherEmail } from "@/lib/client-mail";

export const maxDuration = 26;

// POST: envía el comprobante desde el Gmail del cliente a quien eligió el que emite.
export const POST = withApiAuthz(async (request: Request, context: { params: Promise<{ id: string; voucherId: string }> }) => {
    const { id, voucherId } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    const scope = { organizationId, clientId: id };
    await sendVoucherEmail(scope, profileId, voucherId, (await parseJsonBody(request) ?? {}) as Record<string, unknown>);
    return NextResponse.json({ vouchers: await issuedViews(scope, voucherId) }, { headers: { "Cache-Control": "private, no-store" } });
});
