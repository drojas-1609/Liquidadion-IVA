import { NextResponse } from "next/server";
import { withApiAuthz } from "@/lib/auth/authz";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { dueIdFromToken } from "@/lib/receipt-link";
import { receiptRequest, receiveReceipt } from "@/lib/tax-due";
import { MAX_RECEIPT } from "@/lib/accounting/payment-pdf";

// Pública: el cliente llega con el enlace firmado del aviso. El token va en un encabezado para que no quede en las direcciones registradas.
const dueOf = (request: Request): string => {
    const id = dueIdFromToken(request.headers.get("x-comprobante"));
    if (!id) throw new NotFoundError();
    return id;
};

export const GET = withApiAuthz(async (request: Request) => NextResponse.json(await receiptRequest(dueOf(request)), { headers: { "Cache-Control": "no-store" } }));

export const POST = withApiAuthz(async (request: Request) => {
    const id = dueOf(request);
    if (Number(request.headers.get("content-length")) > MAX_RECEIPT) throw new ValidationError("Elegí un PDF o una foto, de hasta 3 MB.", "file");
    await receiveReceipt(id, new Uint8Array(await request.arrayBuffer()));
    return NextResponse.json({ ok: true }, { status: 201, headers: { "Cache-Control": "no-store" } });
});
