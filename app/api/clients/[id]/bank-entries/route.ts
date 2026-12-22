import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { generateMonthEntry } from "@/lib/bank-statements/service";
import { generateCardMonthEntry } from "@/lib/card-statements/service";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/clients/[id]/bank-entries { financialAccountId, year, month }
// Genera o regenera el asiento mensual de una cuenta bancaria o billetera
// (reemplaza el anterior del mismo mes conservando su número). Para una tarjeta,
// el asiento de los resúmenes con cierre en ese mes (fase 3).
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();

    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new ValidationError("cuerpo inválido", "financialAccountId");
    if (typeof b.financialAccountId !== "string" || !/^[a-z0-9]{10,40}$/.test(b.financialAccountId)) throw new ValidationError("cuenta inválida", "financialAccountId");
    const year = Number(b.year);
    const month = Number(b.month);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ValidationError("año inválido", "year");
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new ValidationError("mes inválido", "month");
    const fa = await prisma.financialAccount.findFirst({ where: { id: b.financialAccountId, organizationId, clientId: id }, select: { kind: true } });
    if (!fa) throw new NotFoundError();
    const scope = { organizationId, clientId: id, profileId };
    const r = await prisma.$transaction((tx) => (fa.kind === "CARD" ? generateCardMonthEntry(tx, scope, b.financialAccountId as string, year, month) : generateMonthEntry(tx, scope, b.financialAccountId as string, year, month)), { timeout: 20_000, maxWait: 5_000 });
    return NextResponse.json(r);
});
