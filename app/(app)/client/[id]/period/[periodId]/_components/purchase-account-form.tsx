"use client";

import { readApiError } from "@/lib/new-client-submit";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { leadingCode } from "@/lib/accounting/book-accounts";

/** Cuenta contable de una compra: del plan del cliente, o la automática (ficha, actividad o cuenta general). */
export function PurchaseAccountForm({ periodId, invoiceId, updatedAt, canSaveRule, current, automatic, accounts }: {
    periodId: string;
    invoiceId: string;
    updatedAt: string;
    /** Proveedor con CUIT: se puede guardar la cuenta en su ficha. */
    canSaveRule: boolean;
    current: string | null;
    automatic: string | null;
    accounts: { code: string; name: string }[];
}) {
    const router = useRouter();
    const saved = accounts.find((a) => a.code === leadingCode(current))?.code ?? "";
    const [code, setCode] = useState(saved);
    const [saveRule, setSaveRule] = useState(false);
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const unknown = current !== null && saved === "";

    async function save() {
        setBusy(true);
        try {
            const result = await fetch(`/api/periods/${encodeURIComponent(periodId)}/purchase-account`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ invoiceId, updatedAt, accountCode: code || null, saveRule: saveRule && code !== "" }),
            });
            if (!result.ok) {
                const problem = readApiError(await result.json().catch(() => null));
                setMessage(problem?.message ?? "No se pudo guardar la cuenta.");
                return;
            }
            setMessage(saveRule && code !== "" ? "Cuenta guardada en la compra y en la ficha del proveedor." : "Cuenta guardada.");
            router.refresh();
        } catch {
            setMessage("No se pudo conectar. Recargá para comprobar el estado de la compra.");
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="card">
            <h2>Cuenta contable de la compra</h2>
            {unknown && <p>Esta compra tiene guardado «{current}», que no es una cuenta del plan: el libro usa la automática.</p>}
            {accounts.length === 0 ? <p className="muted">El cliente no tiene plan de cuentas cargado.</p> : (
                <>
                    <label>Cuenta contable{" "}
                        <select className="input" value={code} disabled={busy} onChange={(e) => { setCode(e.target.value); setMessage(""); }}>
                            <option value="">Automática: {automatic ?? "sin cuenta, va a partidas pendientes"}</option>
                            {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
                        </select>
                    </label>
                    {canSaveRule && code !== "" && <label style={{ display: "block", margin: "0.75rem 0" }}><input type="checkbox" checked={saveRule} disabled={busy} onChange={(e) => setSaveRule(e.target.checked)} /> Guardarla también en la ficha del proveedor, para sus otras compras</label>}
                    <button className="btn btn-primary" type="button" disabled={busy || (code === saved && !unknown && !saveRule)} onClick={save}>Guardar cuenta</button>
                </>
            )}
            <p role="status">{message}</p>
        </section>
    );
}
