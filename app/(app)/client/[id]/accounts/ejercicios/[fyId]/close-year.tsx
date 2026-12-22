"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** Cierre del ejercicio: pide confirmación; el servidor exige el ejercicio siguiente abierto. */
export function CloseYearButton({ clientId, fiscalYearId, name }: { clientId: string; fiscalYearId: string; name: string }) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    async function close() {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setErr(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/fiscal-years/${encodeURIComponent(fiscalYearId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "close" }) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setErr(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo cerrar el ejercicio."); return; }
            router.refresh();
        } catch { setErr("No se pudo conectar con el servidor."); } finally { inFlight.current = false; setBusy(false); setConfirming(false); }
    }
    return (
        <div>
            {!confirming ? (
                <button type="button" className="btn btn-secondary" onClick={() => setConfirming(true)}>Cerrar el ejercicio</button>
            ) : (
                <span style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
                    <span>¿Cerrar «{name}»? Desde ahí sus fechas no admiten asientos nuevos, cambios ni bajas, y sus papeles del EECC quedan fijos.</span>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void close()}>Sí, cerrar</button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>No</button>
                </span>
            )}
            {err && <p role="alert" style={{ color: "var(--danger, #b00)" }}>{err}</p>}
        </div>
    );
}
