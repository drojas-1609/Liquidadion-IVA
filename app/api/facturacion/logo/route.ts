import { NextResponse } from "next/server";
import { setIssuerLogo } from "@/lib/arca-billing/issuer";
import { parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { requirePortal } from "@/lib/billing-portal";

// PUT { logo }: el cliente cambia o quita (null) su propio logo. El cliente sale de su acceso, nunca del pedido.
export const PUT = withApiAuthz(async (request: Request) => {
    const { profileId, scope, client } = await requirePortal();
    const body = (await parseJsonBody(request)) as { logo?: unknown } | null;
    await setIssuerLogo({ ...scope, targetCuit: client.cuit.replace(/\D/g, "") }, profileId, body?.logo);
    return NextResponse.json({ ok: true });
});
