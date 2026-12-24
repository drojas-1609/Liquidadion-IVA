"use client";

import { useState } from "react";
import { dmy, SYMBOL, VoucherForm, voucherName } from "@/app/(app)/client/[id]/emision/vouchers";
import type { IssuedView } from "@/lib/arca-billing/issue";
import type { ProductView } from "@/lib/arca-billing/product-types";
import type { BillingService } from "@/lib/arca-billing/services";
import type { VoucherKind } from "@/lib/arca-billing/voucher";
import { formatMoney } from "@/lib/format";

const STATUS = { AUTHORIZED: "Autorizado", REJECTED: "Rechazado: no se emitió", RESERVED: "Esperando a ARCA" } as const;
const CUT = "Se cortó la conexión. Recargá la página: si el comprobante figura en la lista, no lo emitas de nuevo.";

export function Portal({ initial, products, discriminatesVat, enabled, services, cbu, today }: { services: BillingService[]; cbu: string; initial: IssuedView[]; products: ProductView[]; discriminatesVat: boolean; enabled: boolean; today: string }) {
    const [vouchers, setVouchers] = useState(initial);
    const [form, setForm] = useState<{ id: string; kind: VoucherKind; original?: IssuedView } | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);

    async function call(_url: string, method: "POST", body: unknown) {
        setBusy(true); setMessage(null);
        try {
            const response = await fetch("/api/facturacion/comprobantes", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const data = await response.json().catch(() => null);
            if (response.ok) return data;
            setMessage({ tone: "alert", text: data?.error?.message ?? CUT });
        } catch { setMessage({ tone: "alert", text: CUT }); }
        finally { setBusy(false); }
        return null;
    }
    function settled(data: { voucherId: string; vouchers: IssuedView[] }) {
        setVouchers(data.vouchers); setForm(null);
        const v = data.vouchers.find((x) => x.id === data.voucherId);
        if (v?.status === "AUTHORIZED") setMessage({ tone: "status", text: `Listo: ${voucherName(v)} ${v.label} autorizada por ARCA. Ya podés bajar el PDF.` });
        else if (v?.status === "REJECTED") setMessage({ tone: "alert", text: `ARCA la rechazó: ${v.messages.map((m) => m.text).join(" · ") || "sin detalle"}. No se emitió.` });
        else setMessage({ tone: "alert", text: "ARCA no confirmó la respuesta. No la emitas de nuevo: esperá unos minutos y tocá «Consultar en ARCA»." });
    }
    const start = (kind: VoucherKind, original?: IssuedView) => { setMessage(null); setForm({ id: crypto.randomUUID(), kind, original }); window.scrollTo({ top: 0 }); };
    const ready = enabled && products.length > 0;

    return (
        <>
            {message && <p role={message.tone} className={`card ${message.tone === "alert" ? "text-error" : ""}`} style={{ marginBottom: "var(--spacing-lg)" }}>{message.text}</p>}
            {(form || !ready) && <section className="card stack" style={{ marginBottom: "var(--spacing-lg)" }}>
                {form ? <VoucherForm key={form.id} {...form} portal services={services} cbu={cbu} products={products} activities={{ discriminatesVat, arca: [], iibb: [] }} today={today} busy={busy} call={call} onClose={() => setForm(null)} onDone={settled} />
                    : <p>Todavía no podés emitir desde acá: el estudio tiene que terminar de habilitarlo.</p>}
            </section>}
            {!form && ready && <div style={{ marginBottom: "var(--spacing-lg)" }}><button type="button" className="btn btn-primary" onClick={() => start("FACTURA")}>Nueva factura</button></div>}
            <section className="card stack">
                <h2 style={{ fontSize: "1.25rem" }}>Emitidos</h2>
                {vouchers.length === 0 ? <p className="muted">Todavía no hay comprobantes emitidos desde acá.</p> : <div style={{ overflowX: "auto" }}><table className="table table-cards" style={{ width: "100%" }}>
                    <thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th className="num">Total</th><th>Estado</th><th>Acciones</th></tr></thead>
                    <tbody>{vouchers.map((v) => <tr key={v.id}>
                        <td data-label="Fecha">{dmy(v.date)}</td><td data-label="Comprobante">{voucherName(v)} {v.status === "REJECTED" ? "" : v.label}</td><td data-label="Cliente">{v.receiver}</td><td className="num" data-label="Total">{SYMBOL[v.currency]} {formatMoney(v.total)}</td>
                        <td data-label="Estado"><span>{STATUS[v.status]}{v.status === "REJECTED" && v.messages[0] && <small className="muted"> · {v.messages[0].text}</small>}</span></td>
                        <td data-label="Acciones"><div style={{ display: "flex", gap: "var(--spacing-xs)", flexWrap: "wrap" }}>
                            {v.status === "AUTHORIZED" && <a className="btn btn-secondary" href={`/api/facturacion/comprobantes/${v.id}`}>PDF</a>}
                            {v.status === "RESERVED" && <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => { const data = await call("", "POST", { action: "retry", id: v.id }); if (data) settled(data); }}>Consultar en ARCA</button>}
                            {ready && !form && v.status === "AUTHORIZED" && <><button type="button" className="btn btn-secondary" onClick={() => start("CREDITO", v)}>Nota de crédito</button><button type="button" className="btn btn-secondary" onClick={() => start("DEBITO", v)}>Nota de débito</button></>}
                        </div></td>
                    </tr>)}</tbody>
                </table></div>}
            </section>
        </>
    );
}
