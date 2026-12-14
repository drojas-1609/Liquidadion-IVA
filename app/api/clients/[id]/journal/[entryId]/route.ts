import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireClientAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import { assertDateOpen, loadEntryForEdit, updateJournalEntry } from "@/lib/accounting/journal-service";
import { MODULES_CLIENT_DIRECTORY } from "@/lib/auth/permissions";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";

type Ctx = { params: Promise<{ id: string; entryId: string }> };

// GET /api/clients/[id]/journal/[entryId] — líneas del asiento, para editarlo.
export const GET = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, entryId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_READ, { module: MODULES_CLIENT_DIRECTORY });
    return NextResponse.json(await prisma.$transaction((tx) => loadEntryForEdit(tx, { organizationId, clientId: id }, entryId)));
});

// PUT /api/clients/[id]/journal/[entryId] { date, description, lines } — corrige un
// asiento conservando su número (no los de los papeles del EECC ni en ejercicios cerrados).
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id, entryId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    const b = await parseJsonBody(request);
    return NextResponse.json(await prisma.$transaction((tx) => updateJournalEntry(tx, { organizationId, clientId: id, profileId }, entryId, b), { timeout: 30_000, maxWait: 5_000 }));
});

// DELETE /api/clients/[id]/journal/[entryId] — anula (borra) un asiento. Los
// asientos automáticos se pueden volver a generar desde el período. No en
// ejercicios cerrados.
export const DELETE = withApiAuthz(async (_request: Request, ctx: Ctx) => {
    const { id, entryId } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    const access = await requireClientAccess(profileId, id, ROLES_UPDATE, { module: MODULES_CLIENT_DIRECTORY });
    if (access.organizationId !== organizationId) throw new NotFoundError();
    await prisma.$transaction(async (tx) => {
        const entry = await tx.journalEntry.findFirst({ where: { id: entryId, clientId: id, organizationId }, select: { id: true, number: true, kind: true, date: true } });
        if (!entry) throw new NotFoundError();
        await assertDateOpen(tx, { organizationId, clientId: id }, entry.date);
        if(entryId && await tx.paymentReceipt.count({where:{organizationId,clientId:id,OR:[{entryId:entryId},{obligationId:entryId}]}}))
            throw new ValidationError("Hay un comprobante de pago vinculado a este asiento.");
        await tx.journalEntry.delete({ where: { id: entry.id } });
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "journal.entry_delete", targetType: "Client", targetId: id, metadata: { kind: entry.kind, number: entry.number } });
    });
    return NextResponse.json({ deleted: true });
});
