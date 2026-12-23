"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** «Excluir» (o volver a computar) desde la lista: misma decisión que en Control documental, con motivo obligatorio. */
export function ExcludeTax({ periodId, record, version, label, excluded }: { periodId: string; record: string; version: string; label: string; excluded: boolean }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const verb = excluded ? "Volver a computar" : "Excluir";
    if (!open) return <button type="button" className="btn btn-secondary" aria-label={`${verb} ${label}`} onClick={() => setOpen(true)}>{verb}</button>;
    return (
        <form className="row-decision" onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const evidence = String(new FormData(e.currentTarget).get("evidence")).trim();
            setBusy(true);
            setError("");
            try {
                const r = await fetch(`/api/periods/${encodeURIComponent(periodId)}/iibb-import`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ review: excluded ? "APPROVED" : "REJECTED", record, version, evidence }) });
                if (r.ok) router.refresh();
                else setError((await r.json().catch(() => null))?.error?.message ?? "No se pudo guardar. Probá de nuevo.");
            } catch {
                setError("No se pudo conectar con el servidor. Probá de nuevo.");
            } finally {
                setBusy(false);
            }
        }}>
            <input name="evidence" className="input" autoFocus required minLength={4} maxLength={240} placeholder="Motivo" aria-label={`Motivo para ${verb.toLowerCase()} ${label}`} disabled={busy} />
            <button className="btn btn-primary" disabled={busy}>{busy ? "Guardando…" : verb}</button>
            <button type="button" className="btn btn-secondary" onClick={() => { setOpen(false); setError(""); }} disabled={busy}>Cancelar</button>
            {error && <p role="alert" style={{ color: "var(--error)", margin: 0, width: "100%" }}>{error}</p>}
        </form>
    );
}
