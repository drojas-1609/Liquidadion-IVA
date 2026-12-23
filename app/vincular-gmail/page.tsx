import type { Metadata } from "next";
import { LinkForm } from "./link-form";

export const metadata: Metadata = { title: "Vincular Gmail — Dero Company", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function LinkGmailPage({ searchParams }: { searchParams: Promise<{ resultado?: string }> }) {
    const { resultado } = await searchParams;
    return (
        <main className="container" style={{ maxWidth: "32rem", padding: "var(--spacing-xl) var(--spacing-md)" }}>
            <section className="card stack">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/branding/dero-company-isotipo.png" alt="Dero Company" width={56} style={{ height: "auto" }} />
                <h1>Vincular Gmail</h1>
                <LinkForm result={resultado} />
            </section>
        </main>
    );
}
