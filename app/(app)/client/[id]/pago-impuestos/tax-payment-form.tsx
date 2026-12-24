"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** Pago de IVA o Ingresos Brutos cargado a mano: genera su asiento. */
export function TaxPaymentForm({ clientId, payAccounts }: { clientId: string; payAccounts: { id: string; label: string; role: string | null }[] }) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [busy, setBusy] = useState(false);
    const [payMsg, setPayMsg] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const defaultPay = payAccounts.find((a) => a.role === "WALLET") ?? payAccounts.find((a) => a.role === "BANK") ?? payAccounts[0];
    const [pay, setPay] = useState({ tax: "IIBB", date: new Date().toISOString().slice(0, 10), capital: "", interest: "", idcb: "", paymentAccountId: defaultPay?.id ?? "", reference: "" });

    const savePayment = (e: React.FormEvent) => { e.preventDefault(); void (async () => {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true);
        setPayMsg(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/journal/tax-payment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pay) });
            const json = await res.json().catch(() => null);
            if (!res.ok) setPayMsg({ tone: "alert", text: json?.error?.message ?? "No se pudo registrar el pago." });
            else { setPayMsg({ tone: "status", text: `Pago registrado: asiento N.º ${json.number} (débitos y créditos computable ${json.idcbPercent} %).` }); setPay((p) => ({ ...p, capital: "", interest: "", idcb: "", reference: "" })); router.refresh(); }
        } catch { setPayMsg({ tone: "alert", text: "No se pudo confirmar el pago. Revisá el libro diario antes de repetirlo." }); }
        finally { inFlight.current = false; setBusy(false); }
    })(); };

    const set = (k: keyof typeof pay) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setPay({ ...pay, [k]: e.target.value });

    return (
        <form className="card" onSubmit={savePayment} aria-labelledby="pay-title">
            <h2 id="pay-title" style={{ fontSize: "1.25rem", fontWeight: "bold", marginBottom: "var(--spacing-sm)" }}>Pago de un período que no está en la lista</h2>
            <p className="hint">Sólo para deudas sin asiento en la app. Si el período aparece arriba, usá su botón «Registrar pago»: este formulario no descuenta ese saldo.</p>
            <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: "var(--spacing-sm)", maxWidth: "36rem" }}>
                <label>Impuesto
                    <select className="input" value={pay.tax} onChange={set("tax")}>
                        <option value="IIBB">Ingresos Brutos</option>
                        <option value="VAT">IVA</option>
                    </select>
                </label>
                <label>Fecha de pago<input className="input" type="date" value={pay.date} onChange={set("date")} required /></label>
                <label>Impuesto pagado (capital)<input className="input" inputMode="decimal" value={pay.capital} onChange={set("capital")} placeholder="0,00" required /></label>
                <label>Intereses resarcitorios<input className="input" inputMode="decimal" value={pay.interest} onChange={set("interest")} placeholder="0,00" /></label>
                <label>Impuesto a los débitos y créditos del pago<input className="input" inputMode="decimal" value={pay.idcb} onChange={set("idcb")} placeholder="0,00" /></label>
                <label>Pagado desde
                    <select className="input" value={pay.paymentAccountId} onChange={set("paymentAccountId")} required>
                        {payAccounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                    </select>
                </label>
                <label>Referencia (n.º de VEP)<input className="input" value={pay.reference} onChange={set("reference")} maxLength={60} /></label>
                <button type="submit" className="btn btn-primary" style={{ justifySelf: "start" }}>{busy ? "Guardando…" : "Registrar pago"}</button>
            </fieldset>
            {payMsg && <p role={payMsg.tone}>{payMsg.text}</p>}
        </form>
    );
}
