import { NextResponse } from "next/server";
import { voucherRequest } from "@/lib/arca-billing/voucher-request";
import { parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { requirePortal } from "@/lib/billing-portal";

export const maxDuration = 26;

// POST { action }: el cliente revisa, emite o consulta sus comprobantes. El cliente sale de su acceso, nunca del pedido.
export const POST = withApiAuthz(async (request: Request) => {
    const { profileId, scope } = await requirePortal();
    return NextResponse.json(await voucherRequest(scope, profileId, await parseJsonBody(request), true), { headers: { "Cache-Control": "private, no-store" } });
});
