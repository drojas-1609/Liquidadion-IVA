import { voucherPdfResponse } from "@/lib/arca-billing/voucher-request";
import { withApiAuthz } from "@/lib/auth/authz";
import { requirePortal } from "@/lib/billing-portal";

// GET: el PDF de un comprobante propio.
export const GET = withApiAuthz(async (_request: Request, context: { params: Promise<{ voucherId: string }> }) => {
    const { scope } = await requirePortal();
    return voucherPdfResponse(scope, (await context.params).voucherId);
});
