import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_CONFIG } from "@/lib/auth/roles";
import { invitePortal, portalView, revokePortal } from "@/lib/billing-portal";
import { acceptInviteRedirect } from "@/lib/users/route-authz";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
async function access(context: Context) {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_CONFIG, { module: "IVA" });
    return { scope: { organizationId, clientId: id }, profileId };
}

// POST { email }: invita al cliente a emitir sus comprobantes, o reenvía la invitación. DELETE: le quita el acceso.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { scope, profileId } = await access(context);
    const { email } = (await parseJsonBody(request) ?? {}) as { email?: unknown };
    const delivery = await invitePortal(scope, profileId, email, acceptInviteRedirect(request));
    return NextResponse.json({ delivery, portal: await portalView(scope) }, { status: 201, headers });
});
export const DELETE = withApiAuthz(async (_request: Request, context: Context) => {
    const { scope, profileId } = await access(context);
    await revokePortal(scope, profileId);
    return NextResponse.json({ portal: await portalView(scope) }, { headers });
});
