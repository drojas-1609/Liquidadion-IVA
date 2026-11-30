import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { createFiscalYear } from "@/lib/accounting/fiscal-years";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/fiscal-years { name, startDate, endDate } — crea un ejercicio
// contable (Contabilidad → Ejercicios contables). No se superpone con otro.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b) || typeof b.name !== "string" || typeof b.startDate !== "string" || typeof b.endDate !== "string") throw new ValidationError("datos inválidos", "name");
    const r = await prisma.$transaction((tx) => createFiscalYear(tx, { organizationId, clientId: id, profileId }, { name: b.name as string, startDate: b.startDate as string, endDate: b.endDate as string }));
    return NextResponse.json(r, { status: 201 });
});
