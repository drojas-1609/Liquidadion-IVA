"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

/** Alta de un ejercicio contable (nombre y fechas; el primero puede ser irregular). */
export function NewFiscalYear(props: { clientId: string }) {
    const router = useRouter();
    const [name, setName] = useState("");
    const [startDate, setStart] = useState("");
    const [endDate, setEnd] = useState("");
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    const inFlight = useRef(false);
    async function create() {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/fiscal-years`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, startDate, endDate }) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo crear el ejercicio."); return; }
            router.push(`/client/${props.clientId}/accounts/ejercicios/${j.id}`);
        } catch {
            setMsg("No se pudo conectar con el servidor.");
        } finally { inFlight.current = false; setBusy(false); }
    }
    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Nuevo ejercicio</h2>
            <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end" }}>
                <label>Nombre<br /><input value={name} maxLength={80} placeholder="Ej.: Ejercicio 2026 (primero, irregular)" onChange={(e) => setName(e.target.value)} style={{ width: 300 }} /></label>
                <label>Desde<br /><input type="date" value={startDate} onChange={(e) => setStart(e.target.value)} /></label>
                <label>Hasta<br /><input type="date" value={endDate} onChange={(e) => setEnd(e.target.value)} /></label>
                <button type="button" className="btn btn-primary" disabled={busy || !name.trim() || !startDate || !endDate} onClick={create}>{busy ? "Creando…" : "Crear ejercicio"}</button>
            </div>
            {msg && <p role="alert" className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>{msg}</p>}
        </section>
    );
}
