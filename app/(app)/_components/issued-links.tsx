import Link from "next/link";

/** En una venta emitida desde la app: su PDF y sus acciones ante ARCA. */
export function IssuedLinks({ clientId, voucherId }: { clientId: string; voucherId: string | undefined }) {
    if (!voucherId) return null;
    return (
        <div className="text-sm" style={{ whiteSpace: "normal" }}>
            <a href={`/api/clients/${clientId}/billing-vouchers/${voucherId}`}>PDF</a> · <Link href={`/client/${clientId}/emision?comprobante=${voucherId}`}>Notas y envío</Link>
        </div>
    );
}
