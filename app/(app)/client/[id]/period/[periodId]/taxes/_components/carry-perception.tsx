"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** «Computar en otro período»: una percepción de IIBB excluida, sin mover el comprobante. */
export function CarryPerception({ record, version, periods }: { record: string; version: string; periods: { id: string; label: string }[] }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    if (periods.length === 0) return <p className="muted">Para computarla en otro período, creá primero el período siguiente.</p>;
    return (
        <form style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 6 }} onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const target = String(new FormData(e.currentTarget).get("target"));
            setBusy(true);
            setError("");
            try {
                const r = await fetch(`/api/periods/${encodeURIComponent(target)}/carry-perception`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ record, version }) });
                if (r.ok) router.refresh();
                else setError((await r.json().catch(() => null))?.error?.message ?? "No se pudo computar. Probá de nuevo.");
            } catch {
                setError("No se pudo conectar con el servidor. Probá de nuevo.");
            } finally {
                setBusy(false);
            }
        }}>
            <select name="target" aria-label="Período de destino" disabled={busy}>{periods.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
            <button className="btn btn-primary" disabled={busy}>{busy ? "Computando…" : "Computar en otro período"}</button>
            <small className="muted">Pasa sólo la percepción. El comprobante y su IVA no se mueven.</small>
            {error && <p role="alert" style={{ color: "var(--error)", margin: 0, width: "100%" }}>{error}</p>}
        </form>
    );
}
