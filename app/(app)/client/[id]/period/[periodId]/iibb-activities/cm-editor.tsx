"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { JURISDICTIONS } from "@/lib/iibb/jurisdictions";
import { regime, type Rule } from "@/lib/iibb/cm-rule";

export function CmEditor({ periodId, target, rule }: { periodId: string; target: string; rule: Rule }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState("");
    return <details>
        <summary>{target.startsWith("pv:") ? "Configurar punto" : "Editar"}</summary>
        <form className="stack" onSubmit={async event => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            setBusy(true);
            setMessage("");
            try {
                const response = await fetch(`/api/periods/${encodeURIComponent(periodId)}/cm-sales`, {
                    method: "PUT", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ target, jurisdiction: form.get("jurisdiction") || null, article: Number(form.get("article")) || null }),
                });
                if (!response.ok) {
                    const data = await response.json().catch(() => null);
                    setMessage(data?.error?.message ?? "No se pudo guardar.");
                    return;
                }
                setMessage("Guardado");
                router.refresh();
            } catch { setMessage("Error de conexión. Verificá el estado antes de reintentar."); }
            finally { setBusy(false); }
        }}>
            <label className="field">Jurisdicción
                <select name="jurisdiction" defaultValue={rule.jurisdiction ?? ""} disabled={busy}>
                    <option value="">Automática</option>
                    {JURISDICTIONS.map(j => <option key={j.code} value={j.code}>{j.code} · {j.name}</option>)}
                </select>
            </label>
            <label className="field">Artículo
                <select name="article" defaultValue={rule.article ?? ""} disabled={busy}>
                    <option value="">Sin regla propia</option>
                    {Array.from({ length: 13 }, (_, i) => i + 2).map(a => <option key={a} value={a}>{a} · {regime(a)}</option>)}
                </select>
            </label>
            <button className="btn btn-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>
            <span role="status">{message}</span>
        </form>
    </details>;
}
