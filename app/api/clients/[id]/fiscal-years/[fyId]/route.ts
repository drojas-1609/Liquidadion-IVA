import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { closeFiscalYear } from "@/lib/accounting/fiscal-years";

type Ctx = { params: Promise<{ id: string; fyId: string }> };

// POST /api/clients/[id]/fiscal-years/[fyId] { action: "close" } — cierra el ejercicio
// (exige el ejercicio siguiente abierto); desde ahí sus fechas no admiten asientos ni cambios.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || b.action !== "close") throw new ValidationError("acción inválida", "action");
    return NextResponse.json(await prisma.$transaction((tx) => closeFiscalYear(tx, { organizationId, clientId: id, profileId }, fyId)));
});
