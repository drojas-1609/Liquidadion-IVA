"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import type { FilterColumn } from "@/lib/table-filter";
import { finishInvoicePerceptions } from "@/lib/invoice-perceptions-client";
import {
    BUYER_TYPES,
    BUYER_TYPE_LABELS,
    CLASSIFIABLE_OPERATION_CODES,
    CLASSIFICATION_BATCH_MAX,
    PURCHASE_CREDIT_CONCEPTS,
    PURCHASE_CREDIT_CONCEPT_LABELS,
    SALE_OPERATION_TYPES,
    SALE_OPERATION_TYPE_LABELS,
} from "@/lib/vat-export/classification-input";

/**
 * Clasificación por lote de los comprobantes pendientes. Sólo se envían los
 * campos que la persona elige cambiar ("sin cambios" no toca nada); nada se
 * completa solo. La API vuelve a validar rol, alcance, período abierto,
 * categoría y que la actividad esté en la ficha del cliente. Se envía en tandas
 * de hasta 500 comprobantes.
 */

export interface ClassificationRow {
    id: string;
    category: "SALES" | "PURCHASES";
    label: string;
    counterparty: string;
    /** Tipo y número de documento: agrupa los comprobantes de la misma contraparte. */
    counterpartyKey: string;
    total: string;
    missing: string[];
    activityCode: string | null;
    saleOperationType: string | null;
    buyerType: string | null;
    derivedBuyerType: string | null;
    purchaseCreditConcept: string | null;
    operationCode: string | null;
    dationInPayment: boolean;
}

const OPERATION_CODE_LABELS: Record<string, string> = {
    A: "A · No alcanzado", C: "C · Operación de canje", D: "D · Devol. IVA turistas extranjeros", E: "E · Exenta",
    N: "N · No gravada", T: "T · Reintegro Decreto 1043/2016", X: "X · Exterior (exportación / importación)", Z: "Z · Zona franca",
};

/** Clasificación actual, como se lee en la tabla. */
const currentClass = (r: ClassificationRow) => (r.category === "SALES"
    ? [r.activityCode ?? "sin actividad", r.saleOperationType ? SALE_OPERATION_TYPE_LABELS[r.saleOperationType as keyof typeof SALE_OPERATION_TYPE_LABELS] : "sin tipo", r.buyerType ? BUYER_TYPE_LABELS[r.buyerType as keyof typeof BUYER_TYPE_LABELS] : r.derivedBuyerType ? `${BUYER_TYPE_LABELS[r.derivedBuyerType as keyof typeof BUYER_TYPE_LABELS]} (por su condición frente al IVA)` : "sin sujeto", r.dationInPayment ? "dación en pago" : null].filter(Boolean).join(" · ")
    : r.purchaseCreditConcept ? PURCHASE_CREDIT_CONCEPT_LABELS[r.purchaseCreditConcept as keyof typeof PURCHASE_CREDIT_CONCEPT_LABELS] : "sin concepto") + (r.operationCode ? ` · operación ${r.operationCode}` : "");
const COLUMNS: FilterColumn<ClassificationRow>[] = [
    { key: "comprobante", label: "Comprobante", text: (r) => r.label }, { key: "contraparte", label: "Contraparte", text: (r) => r.counterparty }, { key: "total", label: "Total", kind: "amount", text: (r) => r.total },
    { key: "pendiente", label: "Pendiente", kind: "options", text: (r) => r.missing.join(" · ") }, { key: "actual", label: "Clasificación actual", kind: "options", text: currentClass },
];

const KEEP = "__keep__";
const CLEAR = "__clear__";
const GENERIC_ERROR = "No se pudo aplicar la clasificación. Probá de nuevo.";

export function ClassificationBatch({ periodId, canEdit, rows, activities }: { periodId: string; canEdit: boolean; rows: ClassificationRow[]; activities: { code: string; description: string }[] }) {
    const router = useRouter();
    const [tab, setTab] = useState<"SALES" | "PURCHASES">(rows.some((r) => r.category === "SALES") ? "SALES" : "PURCHASES");
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [activity, setActivity] = useState(KEEP);
    const [opType, setOpType] = useState(KEEP);
    const [buyer, setBuyer] = useState(KEEP);
    const [concept, setConcept] = useState(KEEP);
    const [opCode, setOpCode] = useState(KEEP);
    const [dation, setDation] = useState(KEEP);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const inFlight = useRef(false);

    const inTab = useMemo(() => rows.filter((r) => r.category === tab), [rows, tab]);
    // Se clasifica sólo lo seleccionado que está a la vista.
    const f = useColumnFilters(inTab, COLUMNS);
    const visible = f.rows;
    const selectedVisible = visible.filter((r) => selected.has(r.id));
    const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    // Proveedores o clientes con pendientes, de mayor a menor: se clasifica por contraparte y no de a un comprobante.
    const parties = useMemo(() => {
        const m = new Map<string, { name: string; ids: string[] }>();
        for (const r of inTab) { const g = m.get(r.counterpartyKey) ?? { name: r.counterparty, ids: [] }; g.ids.push(r.id); m.set(r.counterpartyKey, g); }
        return [...m.entries()].sort(([, a], [, b]) => b.ids.length - a.ids.length || a.name.localeCompare(b.name, "es"));
    }, [inTab]);
    const selectAll = (on: boolean) => setSelected((s) => { const n = new Set(s); for (const r of visible) { if (on) n.add(r.id); else n.delete(r.id); } return n; });

    function changes(): Record<string, unknown> {
        const c: Record<string, unknown> = {};
        const put = (key: string, v: string) => { if (v === KEEP) return; c[key] = v === CLEAR ? null : v; };
        if (tab === "SALES") {
            put("activityCode", activity);
            put("saleOperationType", opType);
            put("buyerType", buyer);
            if (dation !== KEEP) c.dationInPayment = dation === "yes";
        } else put("purchaseCreditConcept", concept);
        put("operationCode", opCode);
        return c;
    }

    async function apply() {
        if (inFlight.current) return;
        const ids = selectedVisible.map((r) => r.id);
        const c = changes();
        if (ids.length === 0 || Object.keys(c).length === 0) {
            setMessage({ tone: "alert", text: "Elegí comprobantes y al menos un dato para clasificar." });
            return;
        }
        inFlight.current = true;
        setBusy(true);
        setMessage(null);
        let done = 0;
        try {
            for (let i = 0; i < ids.length; i += CLASSIFICATION_BATCH_MAX) {
                const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/invoice-classification`, {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ invoiceIds: ids.slice(i, i + CLASSIFICATION_BATCH_MAX), changes: c }),
                });
                const json: unknown = await res.json().catch(() => null);
                if (!res.ok) {
                    const err = (json as { error?: { message?: unknown } } | null)?.error?.message;
                    setMessage({ tone: "alert", text: `${done > 0 ? `Se clasificaron ${done}. ` : ""}${typeof err === "string" && err.length < 300 ? err : GENERIC_ERROR}` });
                    return;
                }
                done += (json as { updated?: number } | null)?.updated ?? 0;
            }
            setMessage({ tone: "status", text: `Clasificados ${done} comprobantes.` });
            setSelected(new Set());
            router.refresh();
        } catch {
            setMessage({ tone: "alert", text: `${done > 0 ? `Se clasificaron ${done}. ` : ""}${GENERIC_ERROR}` });
        } finally {
            inFlight.current = false;
            setBusy(false);
            if (done > 0) router.refresh();
        }
    }

    async function autoComplete() {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setMessage(null);
        try {
            const perceptions = await finishInvoicePerceptions(periodId, { changes: 0, pending: true });
            const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/invoice-classification`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ auto: true }),
            });
            const json: unknown = await res.json().catch(() => null);
            if (!res.ok) {
                const err = (json as { error?: { message?: unknown } } | null)?.error?.message;
                setMessage({ tone: "alert", text: typeof err === "string" && err.length < 300 ? err : GENERIC_ERROR });
                return;
            }
            const n = perceptions + ((json as { updated?: number } | null)?.updated ?? 0);
            setMessage({ tone: "status", text: n > 0 ? `Se completaron ${n} datos. Revisá los que siguen pendientes.` : "No hay comprobantes que se puedan completar con los datos del cliente y de clasificaciones anteriores." });
            if (n > 0) router.refresh();
        } catch {
            setMessage({ tone: "alert", text: GENERIC_ERROR });
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const sel = (label: string, value: string, set: (v: string) => void, options: [string, string][]) => (
        <label style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-xs)", minWidth: "220px", flex: "1 1 220px" }}>
            <span style={{ fontSize: "0.875rem" }}>{label}</span>
            <select value={value} onChange={(e) => set(e.target.value)} disabled={!canEdit || busy}>
                <option value={KEEP}>Sin cambios</option>
                {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                <option value={CLEAR}>Quitar (dejar pendiente)</option>
            </select>
        </label>
    );

    const counts = { SALES: rows.filter((r) => r.category === "SALES").length, PURCHASES: rows.filter((r) => r.category === "PURCHASES").length };
    return (
        <div>
            <div role="tablist" style={{ display: "flex", gap: "var(--spacing-sm)", marginBottom: "var(--spacing-md)" }}>
                {(["SALES", "PURCHASES"] as const).map((t) => (
                    <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "btn btn-primary" : "btn btn-secondary"} onClick={() => setTab(t)}>
                        {t === "SALES" ? "Ventas" : "Compras"} ({counts[t]})
                    </button>
                ))}
            </div>

            {canEdit ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--spacing-md)", alignItems: "flex-end", marginBottom: "var(--spacing-md)" }}>
                    {tab === "SALES" && (
                        <>
                            <p role="note" style={{ flex: "1 1 100%", display: "flex", gap: "var(--spacing-sm)", alignItems: "center", flexWrap: "wrap" }}>
                                <button type="button" className="btn btn-secondary" disabled={busy} onClick={autoComplete}>Completar automáticamente</button>
                                <span style={{ fontSize: "0.875rem", color: "var(--secondary)" }}>Completa sólo lo vacío: la actividad (única de la ficha, del punto de venta o de la contraparte), el tipo de operación y el sujeto según clasificaciones anteriores, la ficha de la contraparte o el DNI. Al importar se aplica solo.</span>
                            </p>
                            {activities.length === 0 ? (
                                <p role="note" style={{ flex: "1 1 100%", color: "var(--error)" }}>La ficha del cliente no tiene actividades con nomenclador ARCA: cargalas en la ficha para poder asignarlas.</p>
                            ) : sel("Actividad (ARCA)", activity, setActivity, activities.map((a) => [a.code, `${a.code} · ${a.description}`]))}
                            {sel("Tipo de operación (parte gravada)", opType, setOpType, SALE_OPERATION_TYPES.map((v) => [v, SALE_OPERATION_TYPE_LABELS[v]]))}
                            {sel("Tipo de sujeto comprador", buyer, setBuyer, BUYER_TYPES.map((v) => [v, BUYER_TYPE_LABELS[v]]))}
                            <label style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-xs)", minWidth: "220px", flex: "1 1 220px" }}>
                                <span style={{ fontSize: "0.875rem" }}>Dación en pago (Decreto 1145/09)</span>
                                <select value={dation} onChange={(e) => setDation(e.target.value)} disabled={busy}>
                                    <option value={KEEP}>Sin cambios</option>
                                    <option value="no">No</option>
                                    <option value="yes">Sí (beneficiarios del régimen)</option>
                                </select>
                            </label>
                        </>
                    )}
                    {tab === "PURCHASES" && (
                        <p role="note" style={{ flex: "1 1 100%", display: "flex", gap: "var(--spacing-sm)", alignItems: "center", flexWrap: "wrap" }}>
                            <button type="button" className="btn btn-secondary" disabled={busy} onClick={autoComplete}>Completar automáticamente</button>
                            <span style={{ fontSize: "0.875rem", color: "var(--secondary)" }}>Completa sólo lo vacío: el concepto que tuvo el proveedor en compras anteriores o, si no hay, el de la cuenta imputada (bienes de uso, bienes de cambio o la naturaleza del gasto en el plan de cuentas) o el de la actividad principal de ARCA del proveedor. También registra y computa las percepciones que traen los comprobantes, y su régimen si el agente siempre usó el mismo. Al importar se aplica solo.</span>
                        </p>
                    )}
                    <label style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-xs)", minWidth: "220px", flex: "1 1 220px" }}>
                        <span style={{ fontSize: "0.875rem" }}>Seleccionar todo lo de un {tab === "PURCHASES" ? "proveedor" : "cliente"}</span>
                        <select value="" disabled={busy} onChange={(e) => { const g = parties.find(([k]) => k === e.target.value); if (g) setSelected(new Set(g[1].ids)); }}>
                            <option value="">Elegir… ({parties.length})</option>
                            {parties.map(([k, g]) => <option key={k} value={k}>{g.name || "Sin nombre"} ({g.ids.length})</option>)}
                        </select>
                    </label>
                    {tab === "PURCHASES" && sel("Concepto del crédito fiscal", concept, setConcept, PURCHASE_CREDIT_CONCEPTS.map((v) => [v, PURCHASE_CREDIT_CONCEPT_LABELS[v]]))}
                    {sel("Código de operación (sólo al 0 % o sin IVA)", opCode, setOpCode, CLASSIFIABLE_OPERATION_CODES.map((v) => [v, OPERATION_CODE_LABELS[v]]))}
                    <button type="button" className="btn btn-primary" disabled={busy || selectedVisible.length === 0} aria-busy={busy} onClick={apply}>
                        {busy ? "Aplicando…" : `Aplicar a ${selectedVisible.length} seleccionados`}
                    </button>
                </div>
            ) : (
                <p role="note" style={{ marginBottom: "var(--spacing-md)", color: "var(--secondary)" }}>Sólo lectura: el período está cerrado o tu rol no permite editar.</p>
            )}

            {message && (
                <div role={message.tone} style={{ marginBottom: "var(--spacing-sm)", color: message.tone === "alert" ? "var(--error)" : "var(--success)" }}>{message.text}</div>
            )}

            {f.bar("Se clasifican sólo los seleccionados que se ven.")}
            <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.875rem" }}>
                    <thead>
                        <tr>
                            <th style={{ textAlign: "left" }}>
                                {canEdit && <input type="checkbox" aria-label="Seleccionar todos los visibles" checked={visible.length > 0 && selectedVisible.length === visible.length} onChange={(e) => selectAll(e.target.checked)} />}
                            </th>
                            {COLUMNS.map((c) => <th key={c.key} style={{ textAlign: c.kind === "amount" ? "right" : "left" }}>{f.head(c.key, c.kind === "amount" ? "right" : "left")}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {visible.map((r) => (
                            <tr key={r.id} style={{ borderTop: "1px solid var(--border)" }}>
                                <td>{canEdit && <input type="checkbox" aria-label={`Seleccionar ${r.label}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                                <td style={{ whiteSpace: "nowrap" }}>{r.label}</td>
                                <td>{r.counterparty}</td>
                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>${r.total}</td>
                                <td style={{ color: "var(--error)" }}>{r.missing.join(" · ")}</td>
                                <td style={{ color: "var(--secondary)" }}>
                                    {currentClass(r)}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
