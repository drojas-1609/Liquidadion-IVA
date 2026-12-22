import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { acceptAdjustment, deleteAdjustment, loadAdjustments, proposeAdjustment, rejectAdjustment, reopenAdjustment, updateAdjustment } from "@/lib/eecc/adjustments-service";

type Ctx = { params: Promise<{ id: string; fyId: string }> };

// GET /api/clients/[id]/fiscal-years/[fyId]/adjustments — hoja de correcciones del auditor (EECC E7a).
export const GET = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => loadAdjustments(tx, { organizationId, clientId: id }, fyId), { timeout: 30_000, maxWait: 5_000 }));
});

// POST { action: "propose", description, lines } | { action: "update"|"accept"|"reject"|"reopen"|"delete", id, … }
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("datos inválidos", "action");
    const s = { organizationId, clientId: id, profileId };
    if (b.action === "propose") return NextResponse.json(await prisma.$transaction((tx) => proposeAdjustment(tx, s, fyId, b), { timeout: 30_000, maxWait: 5_000 }));
    if (typeof b.id !== "string" || b.id.length === 0 || b.id.length > 40) throw new ValidationError("corrección inválida", "id");
    const adj = b.id;
    switch (b.action) {
        case "update": return NextResponse.json(await prisma.$transaction((tx) => updateAdjustment(tx, s, fyId, adj, b), { timeout: 30_000, maxWait: 5_000 }));
        case "accept": return NextResponse.json(await prisma.$transaction((tx) => acceptAdjustment(tx, s, fyId, adj), { timeout: 30_000, maxWait: 5_000 }));
        case "reject": return NextResponse.json(await prisma.$transaction((tx) => rejectAdjustment(tx, s, fyId, adj, b.note), { timeout: 30_000, maxWait: 5_000 }));
        case "reopen": return NextResponse.json(await prisma.$transaction((tx) => reopenAdjustment(tx, s, fyId, adj), { timeout: 30_000, maxWait: 5_000 }));
        case "delete": return NextResponse.json(await prisma.$transaction((tx) => deleteAdjustment(tx, s, fyId, adj), { timeout: 30_000, maxWait: 5_000 }));
        default: throw new ValidationError("acción inválida", "action");
    }
});
