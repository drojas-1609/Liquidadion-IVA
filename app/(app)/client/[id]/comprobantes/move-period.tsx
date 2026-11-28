"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * «Cambiar período IVA» de una compra. Recibe del servidor el id, el token
 * updatedAt y los períodos ABIERTOS del cliente (sin el actual). No es
 * optimista: la lista se recarga del servidor sólo después del 200.
 */
export function MovePeriod({ invoiceId, updatedAt, label, periods }: {
    invoiceId: string;
    updatedAt: string;
    label: string;
    periods: { id: string; label: string }[];
}) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [target, setTarget] = useState(periods[0]?.id ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const inFlight = useRef(false);
    const selectId = useId();

    if (periods.length === 0) return <span className="muted text-sm">Sin otro período abierto</span>;
    if (!open) {
        return <button type="button" className="btn btn-secondary" onClick={() => { setOpen(true); setError(null); }}>Cambiar período IVA</button>;
    }

    async function submit() {
        if (inFlight.current || !target) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/invoices/${encodeURIComponent(invoiceId)}/period`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ targetPeriodId: target, expectedUpdatedAt: updatedAt }),
            });
            if (res.ok) {
                setOpen(false);
                router.refresh();
                return;
            }
            const json = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
            const message = json?.error?.message;
            setError(typeof message === "string" && res.status < 500 ? message : "No se pudo cambiar el período. Probá de nuevo.");
        } catch {
            setError("No se pudo conectar con el servidor. Probá de nuevo.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return (
        <div role="group" aria-label={`Cambiar período IVA de ${label}`} style={{ display: "flex", gap: "var(--spacing-xs)", flexWrap: "wrap", alignItems: "center" }}>
            <label htmlFor={selectId} className="sr-only">Período de destino</label>
            <select id={selectId} value={target} onChange={(e) => setTarget(e.target.value)} disabled={busy}>
                {periods.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? "Moviendo…" : "Mover"}</button>
            <button type="button" className="btn btn-secondary" onClick={() => setOpen(false)} disabled={busy}>Cancelar</button>
            {error && <p role="alert" style={{ color: "var(--danger)", margin: 0, width: "100%" }}>{error}</p>}
        </div>
    );
}
