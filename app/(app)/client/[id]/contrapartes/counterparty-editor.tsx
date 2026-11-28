"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Result = { renamed: number; conditionSet: number; conditionSkipped: number; closedPeriodsSkipped: number };

/**
 * Edición de la ficha de un proveedor o cliente. Guarda nombre y condición
 * frente al IVA; con la casilla marcada corrige también sus comprobantes de los
 * períodos abiertos (los cerrados no se tocan). No es optimista.
 */
export function CounterpartyEditor(props: {
    clientId: string;
    category: "SALES" | "PURCHASES";
    docType: number;
    docNumber: string;
    name: string;
    vatConditionCode: number | null;
    recordUpdatedAt: string | null;
    conditions: { code: number; label: string }[];
}) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState(props.name);
    const [condition, setCondition] = useState(props.vatConditionCode === null ? "" : String(props.vatConditionCode));
    const [apply, setApply] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<Result | null>(null);
    const inFlight = useRef(false);
    const uid = useId();

    if (!open) {
        return (
            <>
                <button type="button" className="btn btn-secondary" onClick={() => { setOpen(true); setDone(null); }}>Editar ficha</button>
                {done && <p role="status" className="text-sm">Guardado. {summary(done)}</p>}
            </>
        );
    }

    async function save() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/counterparties`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    category: props.category, docType: props.docType, docNumber: props.docNumber, name,
                    vatConditionCode: condition === "" ? null : Number(condition), applyToInvoices: apply, expectedUpdatedAt: props.recordUpdatedAt,
                }),
            });
            const json = (await res.json().catch(() => null)) as (Result & { error?: { message?: string } }) | null;
            if (!res.ok) {
                setError(typeof json?.error?.message === "string" && res.status < 500 ? json.error.message : "No se pudo guardar. Probá de nuevo.");
                return;
            }
            setDone(json);
            setOpen(false);
            router.refresh();
        } catch {
            setError("No se pudo conectar con el servidor. Probá de nuevo.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    return (
        <div role="group" aria-label={`Ficha de ${props.name || props.docNumber}`} className="stack-sm" style={{ minWidth: 260 }}>
            <label htmlFor={`${uid}-n`}>Nombre o razón social</label>
            <input id={`${uid}-n`} value={name} maxLength={200} disabled={busy} onChange={(e) => setName(e.target.value)} />
            <label htmlFor={`${uid}-c`}>Condición frente al IVA</label>
            <select id={`${uid}-c`} value={condition} disabled={busy} onChange={(e) => setCondition(e.target.value)}>
                <option value="">Sin informar</option>
                {props.conditions.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
            <label className="check"><input type="checkbox" checked={apply} disabled={busy} onChange={(e) => setApply(e.target.checked)} /> Corregir también sus comprobantes de los períodos abiertos</label>
            <div style={{ display: "flex", gap: "var(--spacing-xs)" }}>
                <button type="button" className="btn btn-primary" disabled={busy || name.trim() === ""} onClick={save}>{busy ? "Guardando…" : "Guardar"}</button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
            </div>
            {error && <p role="alert" style={{ color: "var(--error)", margin: 0 }}>{error}</p>}
        </div>
    );
}

function summary(r: Result): string {
    const parts = [`Nombre corregido en ${r.renamed} comprobante(s)`];
    if (r.conditionSet > 0) parts.push(`condición actualizada en ${r.conditionSet}`);
    if (r.conditionSkipped > 0) parts.push(`${r.conditionSkipped} no admiten esa condición para su tipo de comprobante y quedaron igual`);
    if (r.closedPeriodsSkipped > 0) parts.push(`${r.closedPeriodsSkipped} período(s) cerrado(s) sin cambios`);
    return parts.join("; ") + ".";
}
