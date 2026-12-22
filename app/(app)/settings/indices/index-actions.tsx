"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Botones de Configuración → Índices FACPCE: buscar la planilla ahora y aceptar
// el valor revisado de un mes ya cargado.
export function IndexActions(props: { mode: "refresh" } | { mode: "accept"; month: string }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    async function run() {
        if (props.mode === "accept" && !window.confirm("¿Reemplazar el índice cargado por el que publica hoy FACPCE? El valor anterior queda guardado.")) return;
        setBusy(true);
        setMsg(null);
        try {
            const res = await fetch("/api/facpce-index", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify(props.mode === "refresh" ? { action: "refresh" } : { action: "accept", month: props.month }),
            });
            const j = await res.json().catch(() => null) as { added?: number; message?: string | null; error?: { message?: string } } | null;
            if (!res.ok) setMsg({ ok: false, text: j?.message ?? j?.error?.message ?? "No se pudo completar." });
            else setMsg({ ok: true, text: props.mode === "refresh" ? (j?.added ? `Se agregaron ${j.added} meses.` : "No hay meses nuevos.") : "Índice actualizado." });
            router.refresh();
        } catch {
            setMsg({ ok: false, text: "No se pudo conectar." });
        } finally {
            setBusy(false);
        }
    }
    return (
        <span style={{ display: "inline-flex", gap: "var(--spacing-sm)", alignItems: "center" }}>
            <button type="button" className={props.mode === "refresh" ? "btn btn-secondary" : "btn btn-secondary btn-sm"} disabled={busy} onClick={run}>
                {busy ? "Procesando…" : props.mode === "refresh" ? "Buscar ahora en FACPCE" : "Aceptar valor publicado"}
            </button>
            {msg && <span className="text-sm" role="status" style={{ color: msg.ok ? "var(--success)" : "var(--error)" }}>{msg.text}</span>}
        </span>
    );
}
