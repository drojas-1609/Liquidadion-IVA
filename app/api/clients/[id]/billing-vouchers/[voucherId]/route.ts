import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ValidationError } from "@/lib/auth/errors";
import { ROLES_BILLING, ROLES_EXPORT } from "@/lib/auth/roles";
import { issuedForPdf, issuedViews, reclassifyItem } from "@/lib/arca-billing/issue";
import { renderVoucherPdf } from "@/lib/arca-billing/voucher-pdf";

type Context = { params: Promise<{ id: string; voucherId: string }> };

// GET: el PDF del comprobante autorizado, armado con los datos guardados al emitirlo.
export const GET = withApiAuthz(async (_request: Request, context: Context) => {
    const { id, voucherId } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_EXPORT, { module: "IVA" });
    const { voucher, auth, print, environment } = await issuedForPdf({ organizationId, clientId: id }, voucherId);
    const name = `${voucher.kind.toLowerCase()}-${voucher.letter}-${String(voucher.point).padStart(5, "0")}-${String(auth.number).padStart(8, "0")}.pdf`;
    return new NextResponse(Buffer.from(await renderVoucherPdf(voucher, auth, print, environment)), {
        headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
});

// PATCH: cambia la actividad con que se liquida un renglón. El comprobante no se toca.
export const PATCH = withApiAuthz(async (request: Request, context: Context) => {
    const { id, voucherId } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    const b = (await parseJsonBody(request) ?? {}) as Record<string, unknown>;
    if (!Number.isInteger(b.position) || !/^[0-9a-f-]{36}$/.test(voucherId)) throw new ValidationError("Renglón inválido.", "position");
    const code = (v: unknown) => (typeof v === "string" && v !== "" ? v : null), scope = { organizationId, clientId: id };
    await reclassifyItem(scope, profileId, voucherId, b.position as number, { activityCode: code(b.activityCode), iibbActivityCode: code(b.iibbActivityCode) });
    return NextResponse.json({ vouchers: await issuedViews(scope) }, { headers: { "Cache-Control": "private, no-store" } });
});
