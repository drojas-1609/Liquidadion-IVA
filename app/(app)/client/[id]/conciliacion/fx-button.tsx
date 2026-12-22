"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** Registra (o regenera) la diferencia de cambio del pago de un resumen de tarjeta. */
export function FxButton(props: { clientId: string; statementId: string; regenerate: boolean }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    const inFlight = useRef(false);
    async function run() {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/card-statements/${encodeURIComponent(props.statementId)}/fx`, { method: "POST" });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo registrar."); return; }
            setMsg(`Asiento N° ${j.number}.`);
            router.refresh();
        } catch {
            setMsg("No se pudo conectar con el servidor.");
        } finally { inFlight.current = false; setBusy(false); }
    }
    return (
        <span>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={run}>{busy ? "Registrando…" : props.regenerate ? "Regenerar diferencia de cambio" : "Registrar diferencia de cambio"}</button>
            {msg && <span role="status" className="text-sm"> {msg}</span>}
        </span>
    );
}
