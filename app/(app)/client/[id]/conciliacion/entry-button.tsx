"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** Genera o regenera el asiento mensual de una cuenta bancaria o billetera. */
export function EntryButton(props: { clientId: string; financialAccountId: string; year: number; month: number; regenerate: boolean }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    const inFlight = useRef(false);

    async function run() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setMsg(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/bank-entries`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ financialAccountId: props.financialAccountId, year: props.year, month: props.month }),
            });
            const j = await res.json().catch(() => null);
            if (!res.ok) {
                setMsg(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo generar el asiento.");
                return;
            }
            setMsg(`Asiento N° ${j.number}${j.pending ? ` (${j.pending} pendientes en la cuenta transitoria)` : ""}.`);
            router.refresh();
        } catch {
            setMsg("No se pudo conectar con el servidor.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return (
        <span>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={run}>{busy ? "Generando…" : props.regenerate ? "Regenerar asiento" : "Generar asiento"}</button>
            {msg && <span role="status" className="text-sm"> {msg}</span>}
        </span>
    );
}
