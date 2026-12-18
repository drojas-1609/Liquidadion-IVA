import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { ROLES_PERIOD_REOPEN, ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ValidationError } from "@/lib/auth/errors";
import { closeFiscalYear } from "@/lib/accounting/fiscal-years";
import { deliverReopenNotice, reopenFiscalYear } from "@/lib/accounting/fiscal-year-reopen";

type Ctx = { params: Promise<{ id: string; fyId: string }> };

// POST /api/clients/[id]/fiscal-years/[fyId]
//   { action: "close" } — cierra el ejercicio (exige el siguiente abierto).
//   { action: "reopen", reason } — reabre uno cerrado (propietario o administración)
//     y avisa por correo al contador firmante.
//   { action: "notify", reopeningId } — reintenta ese aviso.
export const POST = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, fyId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const b = (await parseJsonBody(request)) as Record<string, unknown> | null;
    const action = b && typeof b === "object" ? b.action : undefined;
    if (action === "close") {
        const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
        return NextResponse.json(await prisma.$transaction((tx) => closeFiscalYear(tx, { organizationId, clientId: id, profileId }, fyId)));
    }
    if (action === "reopen" || action === "notify") {
        const { organizationId } = await requireClientAccess(profileId, id, ROLES_PERIOD_REOPEN, { module: MODULES_CLIENT_DIRECTORY });
        const scope = { organizationId, clientId: id, profileId };
        let reopeningId: string;
        if (action === "reopen") {
            reopeningId = (await prisma.$transaction((tx) => reopenFiscalYear(tx, scope, fyId, b))).reopeningId;
        } else {
            if (typeof b!.reopeningId !== "string" || b!.reopeningId === "") throw new ValidationError("falta la reapertura", "reopeningId");
            const row = await prisma.fiscalYearReopening.findFirst({ where: { id: b!.reopeningId, organizationId, clientId: id, fiscalYearId: fyId }, select: { id: true } });
            if (!row) throw new ValidationError("reapertura inexistente", "reopeningId");
            reopeningId = row.id;
        }
        const noticeStatus = await deliverReopenNotice(prisma, scope, reopeningId);
        return NextResponse.json({ reopeningId, noticeStatus });
    }
    throw new ValidationError("acción inválida", "action");
});
