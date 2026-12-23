import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_BILLING } from "@/lib/auth/roles";
import { productViews, saveProduct } from "@/lib/arca-billing/products";
import type { ProductInput } from "@/lib/arca-billing/product-types";

// POST: agrega o modifica un producto o servicio del cliente, con su IVA y sus actividades.
export const POST = withApiAuthz(async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    const b = (await parseJsonBody(request) ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    const scope = { organizationId, clientId: id };
    await saveProduct(scope, profileId, {
        ...(text(b.id) ? { id: text(b.id)! } : {}), name: text(b.name) ?? "", kind: b.kind as ProductInput["kind"], vat: text(b.vat) as ProductInput["vat"],
        activityCode: text(b.activityCode), iibbActivityCode: text(b.iibbActivityCode), active: b.active !== false,
    });
    return NextResponse.json({ products: await productViews(scope) }, { headers: { "Cache-Control": "private, no-store" } });
});
