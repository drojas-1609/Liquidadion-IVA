"use client";

import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

type Row = { recognition?:{detail:string;suggestion:string|null;conflict:boolean}|null; id: string; date: string; voucher: string; name: string; amount: string; code: string | null; source: string; manual: boolean; byItem?: boolean };

export function ActivityAssignmentTable({ periodId, heads, rows, activities, canEdit }: {
    heads: Record<string, ReactNode>; periodId: string; rows: Row[]; activities: { code: string; label: string }[]; canEdit: boolean;
}) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [busy, setBusy] = useState(false);
    const [sel, setSel] = useState<Set<string>>(new Set());
    const [code, setCode] = useState(activities[0]?.code ?? "");
    const [msg, setMsg] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    const pickable = rows.filter((r) => !r.byItem);
    const all = pickable.length > 0 && pickable.every((r) => sel.has(r.id));

    async function apply(value: string | null, ids=sel) {
        if (inFlight.current || ids.size === 0) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(`/api/periods/${encodeURIComponent(periodId)}/iibb-activities`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ assignments: [...ids].map((invoiceId) => ({ invoiceId, code: value })) }),
            });
            const json = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ tone: "alert", text: json?.error?.message ?? "No se pudo guardar." }); return; }
            setMsg({ tone: "status", text: value ? `${json.updated} comprobante(s) asignados a ${value}.` : `Se quitó la corrección manual de ${json.updated} comprobante(s).` });
            setSel(prev=>new Set([...prev].filter(id=>!ids.has(id))));
            router.refresh();
        } finally { inFlight.current = false; setBusy(false); }
    }

    return (
        <div className="stack">
            {rows.some(r=>r.recognition)&&<p className="muted">Las asignaciones manuales de conceptos de Dero Gestión sirven de ejemplo para futuras ventas de este cliente. Las sugerencias requieren confirmación.</p>}
            {canEdit && (
                <div style={{ display: "flex", gap: "0.5rem", alignItems: "end", flexWrap: "wrap" }}>
                    <label className="field" style={{ minWidth: "18rem" }}>
                        <span>Asignar seleccionados a</span>
                        <select value={code} onChange={(e) => setCode(e.target.value)}>
                            {activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                        </select>
                    </label>
                    <button type="button" className="btn btn-primary" disabled={busy || sel.size === 0} onClick={() => void apply(code)}>Asignar ({sel.size})</button>
                    <button type="button" className="btn btn-secondary" disabled={busy || sel.size === 0} onClick={() => void apply(null)}>Quitar corrección</button>
                </div>
            )}
            {msg && <p role={msg.tone}>{msg.text}</p>}
            <table className="table" style={{ width: "100%" }}>
                <thead>
                    <tr>
                        {canEdit && <th><input type="checkbox" aria-label="Seleccionar todos" checked={all} onChange={() => setSel(all ? new Set() : new Set(pickable.map((r) => r.id)))} /></th>}
                        <th>{heads.fecha}</th><th>{heads.comprobante}</th><th>{heads.cliente}</th><th className="num">{heads.base}</th><th>{heads.actividad}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.id}>
                            {canEdit && <td><input type="checkbox" aria-label={`Seleccionar ${r.voucher}`} disabled={r.byItem} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>}
                            <td>{r.date}</td>
                            <td>{r.voucher}</td>
                            <td>{r.name}{r.recognition&&<div>
                                <small>{r.recognition.detail}</small>
                                {!r.manual&&(r.recognition.conflict?<p>Antecedentes distintos · Revisar</p>:r.recognition.suggestion&&
                                    <p>Sugerencia por concepto · {activities.find(a=>a.code===r.recognition?.suggestion)?.label}
                                    {canEdit&&<button className="btn btn-secondary" type="button" disabled={busy}
                                        onClick={()=>void apply(r.recognition!.suggestion,new Set([r.id]))}>Confirmar actividad</button>}</p>)}
                            </div>}</td>
                            <td style={{ textAlign: "right" }}>{r.amount}</td>
                            <td>{r.code ?? "—"} <small style={{ color: r.manual ? "var(--primary)" : "var(--secondary)" }}>({r.source})</small></td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
