"use client";

import { useEffect, useState } from "react";

/**
 * Ficha del proveedor o cliente (módulo Comprobantes): si el documento cargado
 * tiene ficha, ofrece usar su nombre y su condición frente al IVA. Sólo
 * sugiere; la persona decide aplicarla.
 */
export function CounterpartyRecordLookup(props: {
    clientId: string;
    docType: number | null;
    docNumber: string;
    disabled?: boolean;
    onApply: (rec: { name: string; vatConditionCode: number | null }) => void;
}) {
    const { clientId, docType, docNumber, disabled = false, onApply } = props;
    const doc = docNumber.replace(/[-.\s]/g, "");
    const key = docType === null || !/^[A-Za-z0-9]{6,20}$/.test(doc) ? null : `${docType}|${doc}`;
    // Resultado de la última consulta, con la clave a la que corresponde (sin setState síncrono en el efecto).
    const [found, setFound] = useState<{ key: string; rec: { name: string; vatConditionCode: number | null } } | null>(null);

    useEffect(() => {
        if (key === null) return;
        const ctl = new AbortController();
        const t = setTimeout(() => {
            fetch(`/api/clients/${encodeURIComponent(clientId)}/counterparties?${new URLSearchParams({ docType: String(docType), docNumber: doc })}`, { signal: ctl.signal })
                .then(async (r) => (r.ok ? setFound({ key, rec: await r.json() }) : null))
                .catch(() => null);
        }, 400);
        return () => { clearTimeout(t); ctl.abort(); };
    }, [clientId, docType, doc, key]);

    const rec = found !== null && found.key === key ? found.rec : null;
    if (!rec) return null;
    return (
        <div role="status" style={{ gridColumn: "1 / -1", padding: "var(--spacing-sm)", borderRadius: "var(--radius-sm)", border: "1px solid var(--border)" }}>
            Ficha guardada: <strong>{rec.name}</strong>.{" "}
            <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => onApply(rec)}>Usar datos de la ficha</button>
        </div>
    );
}
