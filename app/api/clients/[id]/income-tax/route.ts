import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { todayInArgentina } from "@/lib/activity-catalog/date";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { lockClientForUpdate } from "@/lib/client-lock";
import { parseCompanyData } from "@/lib/income-tax/company";
import { companyPapers } from "@/lib/income-tax/company-store";
import { isHumanCuit, parseYearData } from "@/lib/income-tax/types";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/clients/[id]/income-tax — decisiones de Ganancias.
// Personas: { year, version, data }. Sociedades: { fiscalYearId, version, data }, en la fila del año de cierre.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const body = (await parseJsonBody(request)) as { year?: unknown; fiscalYearId?: unknown; version?: unknown; data?: unknown } | null;
    const fiscalYearId = typeof body?.fiscalYearId === "string" ? body.fiscalYearId : null;
    let year = body?.year;
    if (!fiscalYearId && (typeof year !== "number" || !Number.isInteger(year) || year < 2020 || year > Number(todayInArgentina().slice(0, 4)))) throw new ValidationError("Año inválido.", "year");
    const parsed = fiscalYearId ? parseCompanyData(body?.data) : parseYearData(body?.data);
    if (!parsed.ok) throw new ValidationError(parsed.error, "data");
    if (!fiscalYearId && "regime" in parsed.value && parsed.value.regime.from && !parsed.value.regime.from.startsWith(`${year}-`)) throw new ValidationError(`El cambio de régimen tiene que ser de ${year}.`, "data");
    let data = parsed.value as unknown as object;

    const version = await prisma.$transaction(async (tx) => {
        if (!await lockClientForUpdate(tx, id, organizationId)) throw new NotFoundError();
        const client = await tx.client.findFirst({ where: { id, organizationId }, select: { cuit: true } });
        if (!client) throw new NotFoundError();
        if (isHumanCuit(client.cuit) === !!fiscalYearId) throw new ValidationError("Los datos no corresponden al tipo de contribuyente.");
        if (fiscalYearId) {
            const fy = await tx.fiscalYear.findFirst({ where: { id: fiscalYearId, organizationId, clientId: id }, select: { endDate: true } });
            if (!fy) throw new NotFoundError();
            year = fy.endDate.getUTCFullYear();
        }
        if (typeof year !== "number") throw new ValidationError("Año inválido.", "year");
        const current = await tx.clientIncomeTaxYear.findFirst({ where: { organizationId, clientId: id, year }, select: { data: true, updatedAt: true } });
        if ((current?.updatedAt.toISOString() ?? null) !== body?.version) throw new ConflictError("Otra persona guardó cambios en este año. Recargá la página para verlos antes de guardar.");
        if (fiscalYearId) data = { company: { ...companyPapers(current?.data), [fiscalYearId]: data } };
        const row = await tx.clientIncomeTaxYear.upsert({
            where: { clientId_year: { clientId: id, year } },
            create: { organizationId, clientId: id, year, data, updatedById: profileId },
            update: { data, updatedById: profileId },
            select: { updatedAt: true },
        });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "client.income_tax_year", targetType: "Client", targetId: id, metadata: { year } });
        return row.updatedAt.toISOString();
    });
    return NextResponse.json({ ok: true, version });
});
