import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requireClientAccess, withApiAuthz } from "@/lib/auth/authz";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/auth/errors";
import { ROLES_BILLING } from "@/lib/auth/roles";
import { certificateCuit } from "@/lib/arca-billing/issuer-check";
import { confirmation, findOriginal, issueDeps, issuedViews, issueVoucher, parseIssueInput, parseOriginalRef, prepareIssue, settle } from "@/lib/arca-billing/issue";
import type { VoucherPreview } from "@/lib/arca-billing/preview-types";
import prisma from "@/lib/prisma";

export const maxDuration = 26;

// POST { action }: «original» busca el comprobante que corrige una nota; «preview» arma el comprobante sin consultar a ARCA; «issue» lo emite; «retry» consulta uno que quedó en espera
// o registra la venta de uno ya autorizado.
export const POST = withApiAuthz(async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requireClientAccess(profileId, id, ROLES_BILLING, { module: "IVA" });
    const body = (await parseJsonBody(request) ?? {}) as { action?: unknown; input?: unknown; original?: unknown; confirm?: unknown; id?: unknown };
    const scope = { organizationId, clientId: id }, headers = { "Cache-Control": "private, no-store" };
    if (body.action === "preview") {
        const representative = certificateCuit();
        if (!representative) throw new ConflictError("La conexión con ARCA no está habilitada acá. Sólo se emite en producción.");
        const { voucher: v, stored } = await prepareIssue(scope, parseIssueInput(body.input), representative, Date.now());
        const preview: VoucherPreview = {
            confirm: confirmation(v), letter: v.letter, kind: v.kind, code: v.code, point: v.point, date: v.date, service: v.service ?? null, due: v.due ?? null, payment: v.payment, currency: v.currency,
            receiver: { name: v.receiver.name, doc: v.receiver.doc, docType: v.receiver.docType, condition: v.receiver.condition, address: v.receiver.address },
            lines: v.lines.map((l, i) => ({ description: l.description, quantity: l.quantity.toFixed(), price: l.price.toFixed(), vat: l.vat, amount: l.amount.toFixed(2), activityCode: stored.classes[i].activityCode, iibbActivityCode: stored.classes[i].iibbActivityCode })),
            vat: v.vat.map((t) => ({ rate: t.rate, base: t.base.toFixed(2), amount: t.amount.toFixed(2) })),
            totals: { net: v.totals.net.toFixed(2), exempt: v.totals.exempt.toFixed(2), untaxed: v.totals.untaxed.toFixed(2), total: v.totals.total.toFixed(2) },
        };
        return NextResponse.json({ preview }, { headers });
    }
    if (body.action === "original") return NextResponse.json({ original: await findOriginal(scope, parseOriginalRef(body.original), await issueDeps(organizationId, profileId)) }, { headers });
    let voucherId: string;
    if (body.action === "issue") {
        if (typeof body.confirm !== "string") throw new ValidationError("Revisá el comprobante antes de emitirlo.", "confirm");
        const input = parseIssueInput(body.input);
        voucherId = (await issueVoucher(scope, profileId, input, body.confirm, await issueDeps(organizationId, profileId))).id;
    } else if (body.action === "retry") {
        const row = typeof body.id === "string" && /^[0-9a-f-]{36}$/.test(body.id) ? await prisma.issuedVoucher.findFirst({ where: { ...scope, id: body.id } }) : null;
        if (!row) throw new NotFoundError();
        voucherId = (await settle(row, profileId, row.status === "RESERVED" ? await issueDeps(organizationId, profileId) : null)).id;
    } else throw new ValidationError("Acción inválida.", "action");
    return NextResponse.json({ voucherId, vouchers: await issuedViews(scope, voucherId) }, { headers });
});
