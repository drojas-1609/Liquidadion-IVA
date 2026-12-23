import { NextResponse } from "next/server";
import { requireAuthenticatedProfile, requirePeriodAccess, withApiAuthz } from "@/lib/auth/authz";
import { ValidationError } from "@/lib/auth/errors";
import { ROLES_CONFIG, ROLES_READ } from "@/lib/auth/roles";
import { cancelDispatch, createDispatch, dispatchEnabled, draftDispatch, lastDispatch, MAX_DISPATCH_PDF, type DispatchTax } from "@/lib/client-dispatch";

type Context = { params: Promise<{ id: string }> };

const noStore = { "Cache-Control": "private, no-store" };
const taxOf = (query: URLSearchParams): DispatchTax => {
    const tax = query.get("tax");
    if (tax !== "IVA" && tax !== "IIBB") throw new ValidationError("Impuesto inválido.", "tax");
    return tax;
};

// GET: estado del último aviso al cliente de ese impuesto.
export const GET = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId } = await requirePeriodAccess(profileId, id, ROLES_READ);
    const tax = taxOf(new URL(request.url).searchParams);
    return NextResponse.json({ enabled: dispatchEnabled(organizationId), last: await lastDispatch({ organizationId, periodId: id }, tax) }, { headers: noStore });
});

// POST: sin `digest` sólo devuelve el mensaje que se enviaría; con el `digest` de ese mensaje lo deja listo para Dero Gestión.
// Los PDF presentados a mano van en el formulario (IIBB siempre; IVA si no la presentó la app). Vale también con el período cerrado: no toca su contenido. Sólo OWNER/ADMIN.
export const POST = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    const query = new URL(request.url).searchParams, tax = taxOf(query), scope = { organizationId, periodId: id };
    if (Number(request.headers.get("content-length")) > MAX_DISPATCH_PDF + 10_000) throw new ValidationError("Elegí hasta 4 MB en PDF.", "pdf");
    const files = request.headers.get("content-type")?.startsWith("multipart/form-data") ? (await request.formData()).getAll("pdf") : [];
    const uploads = await Promise.all(files.filter((file) => file instanceof File).map(async (file) => new Uint8Array(await file.arrayBuffer())));
    const digest = query.get("digest");
    if (digest === null) {
        const { subject, message, attached, missing, digest: current } = await draftDispatch(scope, tax, uploads);
        return NextResponse.json({ subject, message, attached, missing, digest: current }, { headers: noStore });
    }
    await createDispatch(scope, period.clientId, profileId, tax, digest, query.get("again") === "1", uploads);
    return NextResponse.json({ enabled: true, last: await lastDispatch(scope, tax) }, { status: 202, headers: noStore });
});

// DELETE: cancela el aviso que Dero Gestión todavía no retiró.
export const DELETE = withApiAuthz(async (request: Request, context: Context) => {
    const { id } = await context.params;
    const { profileId } = await requireAuthenticatedProfile();
    const { organizationId, period } = await requirePeriodAccess(profileId, id, ROLES_CONFIG);
    const tax = taxOf(new URL(request.url).searchParams), scope = { organizationId, periodId: id };
    await cancelDispatch(scope, period.clientId, profileId, tax);
    return NextResponse.json({ enabled: dispatchEnabled(organizationId), last: await lastDispatch(scope, tax) }, { headers: noStore });
});
