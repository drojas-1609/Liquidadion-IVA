import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { findAssetInvoices } from "@/lib/eecc/asset-invoices";

type Ctx = { params: Promise<{ id: string }> };

// GET ?kind=SALE&q=… — facturas del cliente con importe libre para asociar a un bien. Por defecto, compras.
export const GET = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    const params = new URL(request.url).searchParams;
    return NextResponse.json({ invoices: await prisma.$transaction((tx) => findAssetInvoices(tx, { organizationId, clientId: id }, params.get("kind") === "SALE" ? "SALE" : "PURCHASE", params.get("q") ?? ""), { timeout: 30_000, maxWait: 5_000 }) });
});
