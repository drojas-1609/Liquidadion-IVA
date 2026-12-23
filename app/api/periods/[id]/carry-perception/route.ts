import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { recordAudit } from "@/lib/auth/audit";
import { parseJsonBody, requireAuthenticatedProfile, requireOrganizationRole, requirePeriodAccess, resolveActiveOrganization, withApiAuthz } from "@/lib/auth/authz";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { ROLES_CREATE } from "@/lib/auth/roles";
import { voucherDisplayLabel, voucherType } from "@/lib/invoice-model";
import { IIBB_PERCEPTION_TYPE, f2051VoucherNumber } from "@/lib/invoice-perceptions";
import { assertNotCarried, carryEvidence, monthLabel } from "@/lib/perception-carry";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { lockTaxRecordForUpdate } from "@/lib/tax-record-lock";

const KIND: Record<string, string> = { INVOICE: "F", CREDIT_NOTE: "C", DEBIT_NOTE: "D" };

// POST /api/periods/[id]/carry-perception { record, version } — computa en ESTE
// período (abierto) una percepción de IIBB excluida de uno anterior del mismo
// cliente, que puede estar cerrado: no se escribe nada en él. Ver lib/perception-carry.
export const POST = withApiAuthz(async (request: Request, ctx: { params: Promise<{ id: string }> }) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_CREATE);
    const body = (await parseJsonBody(request)) as Record<string, unknown> | null;
    if (!body || typeof body.record !== "string" || typeof body.version !== "string") throw new ValidationError("Indicá la percepción.", "record");
    const { record, version } = body as { record: string; version: string };
    const access = await requirePeriodAccess(profileId, id, ROLES_CREATE);
    if (access.organizationId !== organizationId) throw new NotFoundError();

    await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, id, organizationId);
        const target = await tx.period.findFirst({ where: { id, organizationId }, select: { month: true, year: true, clientId: true } });
        if (!target) throw new NotFoundError();
        const locked = await lockTaxRecordForUpdate(tx, record, organizationId);
        if (!locked) throw new NotFoundError();
        const row = await tx.taxRecord.findFirst({
            where: { id: record, organizationId },
            include: { period: { select: { month: true, year: true, clientId: true } } },
        });
        if (!row || row.period.clientId !== target.clientId) throw new NotFoundError();
        if (locked.updatedAt.toISOString() !== version) throw new ConflictError("El registro cambió. Actualizá la pantalla.");
        if (row.type !== IIBB_PERCEPTION_TYPE || row.importSource?.startsWith("MOV#")) throw new ValidationError("Sólo se pueden pasar percepciones de IIBB.", "record");
        if (row.review !== "REJECTED") throw new ValidationError("Primero excluí la percepción de su período.", "record");
        if (!row.jurisdictionCode) throw new ValidationError("Completá primero la jurisdicción.", "record");
        if (row.period.year * 12 + row.period.month >= target.year * 12 + target.month) throw new ValidationError("Elegí un período posterior.", "periodId");
        await assertNotCarried(tx, organizationId, [record]);

        const inv = row.invoiceId === null ? null : await tx.invoice.findFirst({ where: { id: row.invoiceId, organizationId }, select: { voucherCode: true, pointOfSale: true, number: true, counterpartyName: true } });
        const vt = inv?.voucherCode != null ? voucherType(inv.voucherCode) : null;
        const letter = vt ? vt.letter : row.voucherLetter;
        const from = monthLabel(row.period);
        const label = inv ? `${inv.voucherCode != null ? voucherDisplayLabel(inv.voucherCode) + " " : ""}${f2051VoucherNumber(inv.pointOfSale, inv.number)}` : [row.pointOfSale, row.voucherNumber].filter(Boolean).join("-");
        const text = [`Viene de ${from}`, label].filter(Boolean).join(" · ");
        const created = await tx.taxRecord.create({
            data: {
                organizationId, periodId: id, type: row.type, date: row.date, amount: row.amount,
                description: `Percepción de IIBB · ${text}`, jurisdictionCode: row.jurisdictionCode,
                agentCuit: row.agentCuit, agentName: row.agentName ?? inv?.counterpartyName?.slice(0, 200) ?? null, baseAmount: row.baseAmount,
                voucherKind: vt ? KIND[vt.kind] ?? null : row.voucherKind,
                voucherLetter: letter && "ABCMT".includes(letter) ? letter : null,
                pointOfSale: inv ? String(inv.pointOfSale) : row.pointOfSale,
                voucherNumber: inv ? String(inv.number) : row.voucherNumber,
                createdById: profileId, updatedById: profileId,
            },
            select: { id: true },
        });
        // La base deja toda alta manual PENDIENTE y sin respaldo: se aprueba aparte.
        await tx.taxRecord.update({
            where: { id: created.id, organizationId },
            data: { review: "APPROVED", evidence: carryEvidence(record, text), reviewer: profileId, reviewedAt: new Date() },
        });
        await recordAudit(tx, {
            organizationId, actorProfileId: profileId, action: "taxrecord.carry_period",
            targetType: "TaxRecord", targetId: created.id, metadata: { fromPeriodId: row.periodId, toPeriodId: id },
        });
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json({ ok: true }, { status: 201 });
});
