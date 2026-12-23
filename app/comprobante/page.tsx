import type { Metadata } from "next";
import { ReceiptForm } from "./receipt-form";

export const metadata: Metadata = { title: "Subir comprobante de pago — Dero Company", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function ReceiptPage() {
    return (
        <main className="container" style={{ maxWidth: "32rem", padding: "var(--spacing-xl) var(--spacing-md)" }}>
            <section className="card stack">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/branding/dero-company-isotipo.png" alt="Dero Company" width={56} style={{ height: "auto" }} />
                <h1>Subir comprobante de pago</h1>
                <ReceiptForm />
            </section>
        </main>
    );
}
