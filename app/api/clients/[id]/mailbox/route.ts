import { NextResponse } from "next/server";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { getTrustedOrigin } from "@/lib/auth/origin";
import { ROLES_CONFIG } from "@/lib/auth/roles";
import { createInvite, mailboxView, unlinkMailbox } from "@/lib/client-mail";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "private, no-store" };
async function access(context: Context) {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_CONFIG, { module: "IVA" });
    return { scope: { organizationId, clientId: id }, profileId };
}

// POST: crea el enlace para que el cliente vincule su Gmail. DELETE: lo desvincula.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { scope, profileId } = await access(context);
    const link = await createInvite(scope, profileId, getTrustedOrigin(request));
    return NextResponse.json({ link, mailbox: await mailboxView(scope) }, { status: 201, headers });
});
export const DELETE = withApiAuthz(async (_request: Request, context: Context) => {
    const { scope, profileId } = await access(context);
    await unlinkMailbox(scope, profileId);
    return NextResponse.json({ mailbox: await mailboxView(scope) }, { headers });
});
