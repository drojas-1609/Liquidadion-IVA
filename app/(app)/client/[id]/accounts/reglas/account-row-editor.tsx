"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { canSaveRow, type AccountRef } from "@/lib/account-rules-screen";

/**
 * Celda «Cuenta» de una fila de reglas: muestra la cuenta vigente y, si se
 * puede editar, permite elegir otra cuenta válida del plan del cliente y
 * Guardar o Cancelar ahí mismo. El guardado lo hace `onSave` (devuelve el
 * mensaje de error o null); el editor queda abierto con lo elegido si falla.
 */
export function AccountRowEditor(props: {
    /** Descripción de la fila para el lector de pantalla, p. ej. «el prefijo 64 (Servicios financieros)». */
    rowName: string;
    current: string | null;
    accounts: AccountRef[];
    canEdit: boolean;
    editing: boolean;
    /** Otra fila está en edición o guardando: no se puede abrir esta. */
    locked: boolean;
    onStart: () => void;
    onCancel: () => void;
    onSave: (accountCode: string) => Promise<string | null>;
    children?: ReactNode;
}) {
    const { current, accounts, editing } = props;
    const currentInPlan = current !== null && accounts.some((a) => a.code === current);
    const [draft, setDraft] = useState(currentInPlan ? (current as string) : "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const selectRef = useRef<HTMLSelectElement>(null);
    const editRef = useRef<HTMLButtonElement>(null);
    const wasEditing = useRef(editing);
    const errorId = useId();

    useEffect(() => {
        if (editing && !wasEditing.current) {
            setDraft(currentInPlan ? (current as string) : "");
            setError(null);
            selectRef.current?.focus();
        }
        if (!editing && wasEditing.current) {
            setBusy(false);
            editRef.current?.focus();
        }
        wasEditing.current = editing;
    }, [editing, current, currentInPlan]);

    async function save() {
        if (busy || !canSaveRow(draft, current, accounts)) return;
        setBusy(true);
        setError(null);
        let err: string | null = "No se pudo guardar. Probá de nuevo.";
        try {
            err = await props.onSave(draft);
        } finally {
            // Si se guardó, sigue «ocupado» hasta que la fila sale de edición (refresco en curso).
            if (err) {
                setError(err);
                setBusy(false);
            }
        }
    }

    function cancel() {
        if (busy) return;
        setError(null);
        props.onCancel();
    }

    if (!editing) {
        return (
            <div style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
                <span>{props.children}</span>
                {props.canEdit && (
                    <button ref={editRef} type="button" className="btn btn-secondary" aria-disabled={props.locked || undefined} style={props.locked ? { opacity: 0.5, cursor: "not-allowed" } : undefined} onClick={() => { if (!props.locked) props.onStart(); }} aria-label={`Editar la cuenta de ${props.rowName}`}>
                        Editar
                    </button>
                )}
            </div>
        );
    }

    return (
        <div onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } }}>
            <div style={{ display: "flex", gap: "var(--spacing-sm)", alignItems: "center", flexWrap: "wrap" }}>
                <select
                    ref={selectRef}
                    value={draft}
                    disabled={busy}
                    onChange={(e) => { setDraft(e.target.value); setError(null); }}
                    aria-label={`Cuenta para ${props.rowName}`}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? errorId : undefined}
                    style={{ flex: "1 1 240px", minWidth: 0 }}
                >
                    <option value="">{current !== null && !currentInPlan ? "La cuenta actual no está disponible: elegí otra" : "Elegí una cuenta"}</option>
                    {accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                </select>
                <button type="button" className="btn btn-primary" disabled={busy || !canSaveRow(draft, current, accounts)} onClick={save}>
                    {busy ? "Guardando…" : "Guardar"}
                </button>
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={cancel}>
                    Cancelar
                </button>
            </div>
            {error && <p id={errorId} role="alert" className="text-sm" style={{ color: "var(--danger, #dc2626)", margin: "var(--spacing-xs) 0 0" }}>{error}</p>}
        </div>
    );
}
