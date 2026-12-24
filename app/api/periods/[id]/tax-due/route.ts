import { NextResponse } from "next/server";
import { parseJsonBody, requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { ValidationError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ, ROLES_UPDATE } from "@/lib/auth/roles";
import type { DispatchTax } from "@/lib/client-dispatch";
import { withReceiptPreview } from "@/lib/receipt-link";
import { discardUpload, draftNotice, readUpload, saveVep, sendNotice, settleDue } from "@/lib/tax-due";
import { MAX_RECEIPT } from "@/lib/accounting/payment-pdf";

type Context = { params: Promise<{ id: string }> };
const noStore = { "Cache-Control": "private, no-store" };
const taxOf = (request: Request): DispatchTax => {
    const tax = new URL(request.url).searchParams.get("tax");
    if (tax !== "IVA" && tax !== "IIBB") throw new ValidationError("Impuesto inválido.", "tax");
    return tax;
};

// GET ?upload=: comprobante que subió el cliente. Se descarga siempre: no lo generó el estudio.
export const GET = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_READ);
    const content = await readUpload({ organizationId, periodId: id, clientId: period.clientId }, new URL(request.url).searchParams.get("upload") ?? "");
    return new NextResponse(new Uint8Array(content), { headers: { ...noStore, "Content-Type": "application/pdf", "Content-Disposition": "attachment; filename=comprobante-del-cliente.pdf", "X-Content-Type-Options": "nosniff" } });
});

// PUT: guarda el VEP o la boleta (formulario: pdf, dueDate). No toca el contenido del período: vale con el período cerrado.
export const PUT = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_UPDATE);
    const tax = taxOf(request);
    if (Number(request.headers.get("content-length")) > MAX_RECEIPT + 10_000) throw new ValidationError("Elegí un PDF de hasta 3 MB.", "pdf");
    const form = await request.formData().catch(() => null), pdf = form?.get("pdf");
    if (!(pdf instanceof File)) throw new ValidationError("Elegí el PDF del VEP o la boleta.", "pdf");
    const warning = await saveVep({ organizationId, periodId: id, clientId: period.clientId }, profileId, tax, new Uint8Array(await pdf.arrayBuffer()), String(form?.get("dueDate") ?? ""));
    return NextResponse.json({ warning }, { headers: noStore });
});

// POST { action }: discard (comprobante del cliente) | settle (pagada sin comprobante) | notice (sin digest muestra el mensaje; con digest lo envía).
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const tax = taxOf(request), body = (await parseJsonBody(request) ?? {}) as Record<string, unknown>;
    const { organizationId, period } = await requirePeriodAccess(profileId, id, body.action === "discard" ? ROLES_UPDATE : ROLES_CONFIG);
    const scope = { organizationId, periodId: id, clientId: period.clientId };
    if (body.action === "discard") await discardUpload(scope, profileId, tax, String(body.upload));
    else if (body.action === "settle") await settleDue(scope, profileId, tax);
    else if (body.action === "notice" && (body.kind === "VEP" || body.kind === "REMINDER")) {
        if (typeof body.digest !== "string") {
            const { subject, message, fileName, digest } = await draftNotice(scope, profileId, tax, body.kind);
            return NextResponse.json({ subject, message: withReceiptPreview(message), fileName, digest }, { headers: noStore });
        }
        await sendNotice(scope, profileId, tax, body.kind, body.digest);
    } else throw new ValidationError("Acción inválida.", "action");
    return NextResponse.json({ ok: true }, { headers: noStore });
});
