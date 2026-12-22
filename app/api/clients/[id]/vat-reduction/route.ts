import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_CLIENT_MANAGE } from "@/lib/auth/roles";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { VAT_REDUCTION_MIN_YEAR } from "@/lib/vat-reduction";

// PUT /api/clients/[id]/vat-reduction { firstYear } — primer año de la reducción
// del saldo técnico de IVA (Ley 27.618, art. 12), confirmado por el estudio.
// null: no aplica. Los períodos cerrados conservan el porcentaje con que cerraron.
export const PUT = withApiAuthz(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_CLIENT_MANAGE, { module: "CLIENTS" });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const firstYear = ((await parseJsonBody(request)) as { firstYear?: unknown } | null)?.firstYear;
    if (firstYear !== null && !(typeof firstYear === "number" && Number.isInteger(firstYear) && firstYear >= VAT_REDUCTION_MIN_YEAR && firstYear <= new Date().getUTCFullYear() + 1))
        throw new ValidationError("Año de inicio del beneficio inválido.", "firstYear");
    await prisma.$transaction(async (tx) => {
        const client = await tx.client.findFirst({ where: { id, organizationId }, select: { condition: true, updatedAt: true } });
        if (!client) throw new NotFoundError();
        if (firstYear !== null && client.condition !== "Responsable Inscripto") throw new ValidationError("El beneficio es para responsables inscriptos en IVA.", "firstYear");
        // Conserva la versión de la ficha: el formulario abierto en la misma pantalla no edita este dato.
        const saved = await tx.client.updateMany({ where: { id, organizationId }, data: { vatReductionFirstYear: firstYear, updatedAt: client.updatedAt } });
        if (saved.count === 0) throw new NotFoundError();
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.vat_reduction", targetType: "Client", targetId: id, metadata: { firstYear } });
    });
    return NextResponse.json({ firstYear });
});
