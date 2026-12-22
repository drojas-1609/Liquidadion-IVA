"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Target = "COUNTERPARTY" | "ACCOUNT" | "OWN_TRANSFER";

/** Imputación de un movimiento: confirmar la sugerencia o elegir ficha / cuenta / transferencia propia. */
export function MovementAssign(props: {
    clientId: string;
    movementId: string;
    status: "PENDING" | "SUGGESTED" | "CONFIRMED";
    current: string;
    source: string | null;
    canEdit: boolean;
    counterparties: { id: string; label: string }[];
    accounts: { code: string; label: string }[];
}) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [target, setTarget] = useState<Target>("COUNTERPARTY");
    const [counterpartyId, setCounterpartyId] = useState("");
    const [accountCode, setAccountCode] = useState("");
    const [remember, setRemember] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inFlight = useRef(false);

    async function save() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/bank-movements/${encodeURIComponent(props.movementId)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ target, counterpartyId: target === "COUNTERPARTY" ? counterpartyId : null, accountCode: target === "ACCOUNT" ? accountCode : null, remember }),
            });
            const j = await res.json().catch(() => null);
            if (!res.ok) {
                setError(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo guardar. Probá de nuevo.");
                return;
            }
            setOpen(false);
            router.refresh();
        } catch {
            setError("No se pudo conectar con el servidor.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const ready = target === "OWN_TRANSFER" || (target === "COUNTERPARTY" ? counterpartyId !== "" : accountCode !== "");
    const tag = props.status === "CONFIRMED" ? null : props.status === "SUGGESTED" ? "sugerido" : "sin imputar";

    if (!open) {
        return (
            <div style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "center", flexWrap: "wrap" }}>
                <span className="text-sm">{props.current}{props.source && <span className="muted"> · {props.source}</span>}{tag && <strong> · {tag}</strong>}</span>
                {props.canEdit && <button type="button" className="btn btn-secondary" onClick={() => { setOpen(true); setError(null); }}>{props.status === "CONFIRMED" ? "Cambiar" : "Imputar"}</button>}
            </div>
        );
    }
    return (
        <div onKeyDown={(e) => { if (e.key === "Escape" && !busy) setOpen(false); }}>
            <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", alignItems: "center" }}>
                <select value={target} disabled={busy} onChange={(e) => setTarget(e.target.value as Target)} aria-label="Tipo de imputación">
                    <option value="COUNTERPARTY">Ficha (proveedor o cliente)</option>
                    <option value="ACCOUNT">Cuenta del plan</option>
                    <option value="OWN_TRANSFER">Transferencia entre cuentas propias</option>
                </select>
                {target === "COUNTERPARTY" && (
                    <select value={counterpartyId} disabled={busy} onChange={(e) => setCounterpartyId(e.target.value)} aria-label="Ficha" style={{ maxWidth: 280 }}>
                        <option value="">Elegí una ficha</option>
                        {props.counterparties.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </select>
                )}
                {target === "ACCOUNT" && (
                    <select value={accountCode} disabled={busy} onChange={(e) => setAccountCode(e.target.value)} aria-label="Cuenta del plan" style={{ maxWidth: 280 }}>
                        <option value="">Elegí una cuenta</option>
                        {props.accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                    </select>
                )}
                <label className="text-sm"><input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} /> Recordar</label>
                <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={save}>{busy ? "Guardando…" : "Guardar"}</button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
            </div>
            {error && <p role="alert" className="text-sm" style={{ color: "var(--danger, #dc2626)", margin: "var(--spacing-xs) 0 0" }}>{error}</p>}
        </div>
    );
}
