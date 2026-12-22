"use client";

import { useRef, useState } from "react";
import { addRefresh, completeFromArca, refreshText, type Refresh } from "../../client/[id]/contrapartes/arca-sync-panel";

type ClientRef = { id: string; name: string };

/** Recorre los clientes uno por uno. Un cliente con error no frena al resto; sin cupo, sin servicio o con ARCA caído, corta. */
export async function completeAllFromArca(clients: readonly ClientRef[], onProgress: (text: string) => void, complete = completeFromArca): Promise<string> {
    let total: Refresh | null = null;
    let pending = 0, down = 0, i = 0;
    const failed: string[] = [];
    for (; i < clients.length; i++) {
        const label = `Cliente ${i + 1} de ${clients.length}, ${clients[i].name}. `;
        onProgress(`${label}Consultando ARCA; no cierres esta página.`);
        const r = await complete(clients[i].id, (t) => onProgress(label + t)).catch(() => ({ arca: null, error: "sin conexión" }));
        if (r.arca) {
            pending += r.arca.pending;
            total = total ? addRefresh(total, r.arca) : r.arca;
        }
        if (r.error) failed.push(clients[i].name);
        down = r.arca?.stopped === "UNAVAILABLE" ? down + 1 : 0;
        if (r.arca?.stopped === "RATE_LIMITED" || r.arca?.stopped === "NOT_CONFIGURED" || down === 2) break;
    }
    const left = clients.slice(i + 1).map((c) => c.name);
    return [
        refreshText(total && { ...total, pending }),
        failed.length > 0 && `No se pudo completar: ${failed.join(", ")}.`,
        left.length > 0 && `Faltó recorrer: ${left.join(", ")}.`,
    ].filter(Boolean).join(" ");
}

export function CompleteAllArca({ clients }: { clients: ClientRef[] }) {
    const [msg, setMsg] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const inFlight = useRef(false);
    async function run() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        try { setMsg(await completeAllFromArca(clients, setMsg)); } finally { inFlight.current = false; setBusy(false); }
    }
    return (
        <section className="card" aria-label="Proveedores y clientes desde ARCA" style={{ marginBottom: "var(--spacing-md)" }}>
            <div style={{ display: "flex", gap: "var(--spacing-md)", alignItems: "center", flexWrap: "wrap" }}>
                <span>Completa desde ARCA la condición IVA, el domicilio y las actividades de los proveedores y clientes de todas las empresas de esta lista. Lo que cargaste a mano no se cambia.</span>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={run}>{busy ? "Consultando…" : "Completar todos desde ARCA"}</button>
            </div>
            {msg && <p role="status" className="text-sm" style={{ marginTop: "var(--spacing-sm)" }}>{msg}</p>}
        </section>
    );
}
