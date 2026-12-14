import { readF931 } from "@/lib/payroll/f931-pdf";
import { ZERO } from "@/lib/decimal";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireAuthenticatedProfile, resolveActiveOrganization, requireOrganizationRole, requirePeriodAccess, parseJsonBody, withApiAuthz } from "@/lib/auth/authz";
import { recordAudit } from "@/lib/auth/audit";
import { ROLES_UPDATE } from "@/lib/auth/roles";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { lockPeriodForWrite } from "@/lib/period-lock";
import { annexIZone } from "@/lib/payroll/annex-i";
import { annexICredit, buildF931Entry, buildF931Input } from "@/lib/accounting/journal";
import { JournalAccountError, saveJournalEntry } from "@/lib/accounting/journal-service";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/periods/[id]/payroll-f931 — graba el F.931 del período:
//  · crédito Anexo I Ley 27.541 = base imponible de contribuciones × puntos de
//    la zona del cliente, cargado en el ajuste de crédito fiscal del período
//    (sólo con pago y cómputo confirmados);
//  · asiento «F.931 MM/AAAA» si el cliente tiene plan de cuentas.
// lockPeriodForWrite: con el período cerrado responde 409.
export const PUT = withApiAuthz(async (request: Request, ctx: Ctx) => {
    const { id } = await ctx.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await resolveActiveOrganization(profileId);
    await requireOrganizationRole(profileId, organizationId, ROLES_UPDATE);
    const body = await parseJsonBody(request) as Record<string, unknown>;
    const access = await requirePeriodAccess(profileId, id, ROLES_UPDATE);
    if (access.organizationId !== organizationId) throw new NotFoundError();
    const clientId = access.period.clientId;

    const pdf = body?.pdf !== undefined ? await readF931(body.pdf) : null;
    const parsed = buildF931Input(pdf ? {
        contributionsBase: pdf.base.toFixed(2), employerContributions: pdf.employer.toFixed(2),
        reference: `PDF F.931 ${pdf.period} R${pdf.revision} · ${body.paid === true ? "Pago verificado" : "Sin cómputo IVA"}`,
    } : body);
    if (!parsed.ok) throw new ValidationError(parsed.error, parsed.field);
    const result = await prisma.$transaction(async (tx) => {
        await lockPeriodForWrite(tx, id, organizationId);
        const period = await tx.period.findFirst({ where: { id, organizationId }, select: { month: true, year: true, client: { select: { payrollZoneCode: true, cuit: true } } } });
        if (!period) throw new NotFoundError();
        const zone = annexIZone(period.client.payrollZoneCode);
        if (!zone) throw new ValidationError("Definí la zona del Anexo I del cliente en Sueldos antes de cargar el F.931.", "zoneCode");
        const { contributionsBase, employerContributions, reference } = parsed.value;
        const estimate = annexICredit(contributionsBase, zone.percent);
        const p = `${String(period.month).padStart(2, "0")}/${period.year}`;
        const existing = await tx.payrollF931.findUnique({ where: { periodId: id }, select: { reference: true, creditAmount: true, updatedAt: true } });
        if (pdf) {
            if (pdf.cuit !== period.client.cuit.replace(/\D/g, "")) throw new ValidationError("El CUIT del F.931 no corresponde al cliente.", "pdf");
            if (pdf.period !== p) throw new ValidationError("El F.931 corresponde a " + pdf.period + ". Seleccioná ese período.", "pdf");
            if (body.preview === true) return {
                period: p, revision: pdf.revision, zone: zone.code, rate: zone.percent, base10: pdf.base10.toFixed(2),
                deduction: pdf.deduction.toFixed(2), base: pdf.base.toFixed(2), employer: pdf.employer.toFixed(2),
                total: pdf.total.toFixed(2), estimate: estimate.toFixed(2), replace: !!existing, version: existing?.updatedAt.toISOString() ?? null,
                lines: pdf.lines.filter(l=>!l.amount.isZero()).map(l=>({code:l.code,label:l.label,amount:l.amount.toFixed(2)})),
            };
            if (body.version !== (existing?.updatedAt.toISOString() ?? null) || body.zone !== zone.code || body.confirm !== true || (existing && body.replace !== true))
                throw new ValidationError("Volvé a revisar el resumen y la zona antes de confirmar.", "pdf");
            if (body.paid === true && (estimate.gt(pdf.lines.find(l=>l.code==="351")!.amount) || !pdf.employer.gt(0)))
                throw new ValidationError("Revisá la base y las contribuciones antes de computar IVA.", "pdf");
        } else if (existing?.reference?.startsWith("PDF F.931")) {
            throw new ValidationError("Volvé a adjuntar el PDF para conservar el desglose del asiento.", "pdf");
        }
        const credit = body?.paid === true ? estimate : ZERO;
        if (credit.isZero() && (existing?.creditAmount.gt(0) || await tx.periodVatCreditAdjustment.findFirst({
            where: { periodId: id, organizationId, regime: "LEY_27541_ANEXO_I", computableAmount: { gt: 0 } }, select: { periodId: true },
        }))) throw new ValidationError("Ya existe crédito de IVA. Revisalo antes de reemplazarlo.", "paid");
        const ref = (reference ?? `F.931 ${p}`) + ` · zona ${zone.code} (${zone.percent.replace(".", ",")} %)`;
        const data = { zoneCode: zone.code, annexIPercent: zone.percent, contributionsBase, employerContributions, creditAmount: credit, reference: reference, updatedById: profileId };
        await tx.payrollF931.upsert({ where: { periodId: id }, create: { ...data, organizationId, clientId, periodId: id, createdById: profileId }, update: data });
        if (credit.isZero()) {
            await tx.periodVatCreditAdjustment.deleteMany({ where: { periodId: id, organizationId, regime: "LEY_27541_ANEXO_I" } });
        } else {
            const adj = { contributionsAmount: contributionsBase, computableAmount: credit, reference: ref.slice(0, 120), updatedById: profileId };
            await tx.periodVatCreditAdjustment.upsert({
                where: { periodId_regime: { periodId: id, regime: "LEY_27541_ANEXO_I" } },
                create: { ...adj, organizationId, periodId: id, regime: "LEY_27541_ANEXO_I", createdById: profileId },
                update: adj,
            });
        }
        let entry: { number: number; replaced: boolean } | null = null;
        const hasChart = (await tx.chartAccount.count({ where: { organizationId, clientId } })) > 0;
        if (hasChart && (pdf || !employerContributions.isZero() || !credit.isZero())) {
            try {
                entry = await saveJournalEntry(tx, { organizationId, clientId, profileId }, buildF931Entry({ details: pdf?.lines, employerContributions, credit, month: period.month, year: period.year }), { periodId: id, sourceKey: `F931:${id}` });
            } catch (e) {
                if (e instanceof JournalAccountError) throw new ValidationError(e.message, e.field);
                throw e;
            }
        }
        await recordAudit(tx, { organizationId, actorProfileId: profileId, action: "payroll.f931_save", targetType: "Period", targetId: id, metadata: { zoneCode: zone.code, entryNumber: entry?.number ?? null } });
        return { credit: credit.toFixed(2), percent: zone.percent, zoneCode: zone.code, entryNumber: entry?.number ?? null };
    }, { maxWait: 5000, timeout: 10000 });
    return NextResponse.json(result);
});
