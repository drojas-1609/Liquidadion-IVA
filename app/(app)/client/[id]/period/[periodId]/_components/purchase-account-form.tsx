"use client";

import { readApiError } from "@/lib/new-client-submit";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { requestCuitLookup } from "@/lib/arca-lookup-client";
import { suggestSupplierAccounts } from "@/lib/supplier-purchase-account";

export function PurchaseAccountForm({ periodId, invoiceId, updatedAt, cuit, current, supplierRule }: {
    periodId: string;
    invoiceId: string;
    updatedAt: string;
    cuit: string | null;
    current: string | null;
    supplierRule: string | null;
}) {
    const router = useRouter();
    const [account, setAccount] = useState(current ?? supplierRule ?? "");
    const [saveRule, setSaveRule] = useState(false);
    const [selected, select] = useState("");
    const [suggestions, setSuggestions] = useState<ReturnType<typeof suggestSupplierAccounts>>([]);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);

    async function consult() {
        if (!cuit) return;
        select("");
        setBusy(true);
        try {
            const result = await requestCuitLookup(cuit);
            if (result.status === "FOUND") {
                setSuggestions(suggestSupplierAccounts(result.person.activities));
                setMessage(result.person.activities.length ? "" : "El padrón no devolvió actividades.");
            } else {
                setSuggestions([]);
                setMessage("No se obtuvieron actividades de ARCA. Podés elegir la cuenta manualmente.");
            }
        } finally {
            setBusy(false);
        }
    }

    async function save() {
        setBusy(true);
        try {
            const result = await fetch(`/api/periods/${encodeURIComponent(periodId)}/purchase-account`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ invoiceId, updatedAt, account, saveRule }),
            });
            if (!result.ok) {
                const problem = readApiError(await result.json().catch(() => null));
                setMessage(problem?.message ?? "No se pudo guardar la cuenta.");
                return;
            }
            setMessage(saveRule ? "Cuenta y regla guardadas." : "Cuenta guardada.");
            if (result.ok) router.refresh();
        } catch {
            setMessage("No se pudo conectar. Recargá para comprobar el estado de la compra.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="card">
            <h2>Cuenta contable de la compra</h2>
            {supplierRule && <p>Regla vigente del proveedor: {supplierRule}</p>}
            {current && <p>Cuenta guardada en esta compra: {current}</p>}
            <p>Elegí la cuenta según la compra. El concepto fiscal se completa en Presentación ARCA.</p>
            {cuit && <button type="button" disabled={busy} onClick={consult}>Sugerir por actividad de ARCA</button>}
            {suggestions.length > 0 && (
                <fieldset disabled={busy}>
                    <legend>Actividad del proveedor para sugerir la cuenta</legend>
                    {suggestions.map((item, index) => (
                        <label key={index} style={{display:"block", padding:"0.4rem", cursor:"pointer"}}>
                            <input type="radio" name="supplierActivity" checked={selected===String(index)}
                                onChange={() => { select(String(index)); setAccount(item.account); setMessage(""); }} />
                            {" "}{item.code} · {item.description} — <strong>{item.account}</strong>
                        </label>
                    ))}
                    <small>La actividad orienta la elección. Podés editar la cuenta antes de guardar.</small>
                </fieldset>
            )}
            <label>Cuenta contable <input className="input" disabled={busy} value={account} maxLength={120} onChange={(e) => {setAccount(e.target.value); setMessage("");}} /></label>
            {cuit && <label style={{display:"block",margin:"0.75rem 0"}}><input type="checkbox" checked={saveRule} disabled={busy} onChange={(e) => setSaveRule(e.target.checked)} /> Usar en futuras importaciones de este proveedor para esta empresa</label>}
            <button className="btn btn-primary" type="button" disabled={busy || !account.trim()} onClick={save}>{saveRule ? "Guardar cuenta y regla del proveedor" : "Guardar cuenta"}</button>
            <p role="status">{message}</p>
        </section>
    );
}
