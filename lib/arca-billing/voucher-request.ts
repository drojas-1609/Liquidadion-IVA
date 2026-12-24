import "server-only";
import { NextResponse } from "next/server";
import { ConflictError, NotFoundError, ValidationError } from "../auth/errors";
import prisma from "../prisma";
import { confirmation, exportTables, findOriginal, issueDeps, issuedForPdf, issuedViews, issueVoucher, parseIssueInput, parseOriginalRef, portalVouchers, prepareIssue, settle } from "./issue";
import { certificateCuit } from "./issuer-check";
import type { VoucherPreview } from "./preview-types";
import type { ClientScope } from "./products";
import { renderVoucherPdf, voucherPdfName } from "./voucher-pdf";

/**
 * Pedidos de la pantalla de emisión, del estudio y del cliente (`portal`). «original» busca el comprobante que corrige una nota; «preview» lo arma sin consultar a ARCA;
 * «countries» trae de ARCA los países para una factura E; «issue» lo emite; «retry» consulta uno que quedó en espera o registra la venta de uno ya autorizado.
 * El cliente sólo corrige lo emitido desde la app, y registrar ventas es del estudio.
 */
export async function voucherRequest(scope: ClientScope, profileId: string, raw: unknown, portal = false) {
    const body = (raw ?? {}) as { action?: unknown; input?: unknown; original?: unknown; confirm?: unknown; id?: unknown };
    const parse = () => {
        const input = parseIssueInput(body.input);
        if (portal && input.associated) throw new ValidationError("Desde acá sólo se corrigen comprobantes emitidos en la app. Por los demás, consultá al estudio.", "associated");
        return input;
    };
    if (body.action === "preview") {
        const representative = certificateCuit();
        if (!representative) throw new ConflictError("La conexión con ARCA no está habilitada acá. Sólo se emite en producción.");
        const { voucher: v, stored } = await prepareIssue(scope, parse(), representative, Date.now(), prisma, portal);
        const preview: VoucherPreview = {
            confirm: confirmation(v), letter: v.letter, kind: v.kind, code: v.code, point: v.point, date: v.date, service: v.service ?? null, due: v.due ?? null, payment: v.payment, currency: v.currency,
            receiver: { name: v.receiver.name, doc: v.receiver.doc, docType: v.receiver.docType, condition: v.receiver.condition, address: v.receiver.address, country: v.receiver.country ?? null, taxId: v.receiver.taxId ?? null },
            fce: v.fce ?? null,
            lines: v.lines.map((l, i) => ({ description: l.description, quantity: l.quantity.toFixed(), price: l.price.toFixed(), vat: l.vat, amount: l.amount.toFixed(2), activityCode: portal ? null : stored.classes[i].activityCode, iibbActivityCode: portal ? null : stored.classes[i].iibbActivityCode })),
            vat: v.vat.map((t) => ({ rate: t.rate, base: t.base.toFixed(2), amount: t.amount.toFixed(2) })),
            totals: { net: v.totals.net.toFixed(2), exempt: v.totals.exempt.toFixed(2), untaxed: v.totals.untaxed.toFixed(2), total: v.totals.total.toFixed(2) },
        };
        return { preview };
    }
    if (body.action === "original" && !portal) return { original: await findOriginal(scope, parseOriginalRef(body.original), await issueDeps(scope.organizationId, profileId)) };
    if (body.action === "countries") return await exportTables(scope, await issueDeps(scope.organizationId, profileId));
    let voucherId: string;
    if (body.action === "issue") {
        if (typeof body.confirm !== "string") throw new ValidationError("Revisá el comprobante antes de emitirlo.", "confirm");
        const input = parse();
        voucherId = (await issueVoucher(scope, profileId, input, body.confirm, await issueDeps(scope.organizationId, profileId), prisma, portal)).id;
    } else if (body.action === "retry") {
        const row = typeof body.id === "string" && /^[0-9a-f-]{36}$/.test(body.id) ? await prisma.issuedVoucher.findFirst({ where: { ...scope, id: body.id, ...(portal ? { status: "RESERVED" } : {}) } }) : null;
        if (!row) throw new NotFoundError();
        voucherId = (await settle(row, profileId, row.status === "RESERVED" ? await issueDeps(scope.organizationId, profileId) : null)).id;
    } else throw new ValidationError("Acción inválida.", "action");
    return { voucherId, vouchers: portal ? await portalVouchers(scope) : await issuedViews(scope, voucherId) };
}

/** El PDF de un comprobante autorizado, armado con los datos guardados al emitirlo. */
export async function voucherPdfResponse(scope: ClientScope, id: string): Promise<NextResponse> {
    const { voucher, auth, print, environment } = await issuedForPdf(scope, id);
    return new NextResponse(Buffer.from(await renderVoucherPdf(voucher, auth, print, environment)), {
        headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${voucherPdfName(voucher, auth)}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
}
