"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatMoney } from "@/lib/format";

type Target = "COUNTERPARTY" | "ACCOUNT" | "OWN_TRANSFER";
export interface GroupView { key: string; direction: "IN" | "OUT"; count: number; total: string; sample: string; suggestionLabel: string | null; suggestionCount: number }

/**
 * Revisar en lote: los movimientos sin confirmar agrupados por texto y
 * dirección; cada grupo se confirma con su sugerencia o se imputa entero.
 */
export function BulkGroups(props: { clientId: string; financialAccountId: string; ym: string; groups: GroupView[]; counterparties: { id: string; label: string }[]; accounts: { code: string; label: string }[] }) {
    const router = useRouter();
    const [openKey, setOpenKey] = useState<string | null>(null);
    const [target, setTarget] = useState<Target>("ACCOUNT");
    const [counterpartyId, setCounterpartyId] = useState("");
    const [accountCode, setAccountCode] = useState("");
    const [remember, setRemember] = useState(true);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
    const inFlight = useRef(false);

    async function send(body: Record<string, unknown>) {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/bank-movements/bulk`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ financialAccountId: props.financialAccountId, ym: props.ym, ...body }) });
            const j = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ kind: "error", text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo aplicar." }); return; }
            setMsg({ kind: "ok", text: `${j.updated} movimientos confirmados${j.rematched ? ` · ${j.rematched} más reimputados por la regla` : ""}.` });
            setOpenKey(null);
            router.refresh();
        } catch {
            setMsg({ kind: "error", text: "No se pudo conectar con el servidor." });
        } finally { inFlight.current = false; setBusy(false); }
    }
    const ready = target === "OWN_TRANSFER" || (target === "COUNTERPARTY" ? counterpartyId !== "" : accountCode !== "");
    if (props.groups.length === 0) return null;
    return (
        <section className="card" style={{ margin: "var(--spacing-md) 0" }} aria-label="Revisar en lote">
            <h2 style={{ marginTop: 0 }}>Revisar en lote</h2>
            <p className="text-sm muted">Movimientos sin confirmar agrupados por texto. «Recordar» crea la regla para que el mes que viene se imputen solos.</p>
            {msg && <p role={msg.kind === "error" ? "alert" : "status"} className="text-sm" style={msg.kind === "error" ? { color: "var(--danger, #dc2626)" } : undefined}>{msg.text}</p>}
            <table className="table">
                <thead><tr><th>Texto</th><th>Mov.</th><th style={{ textAlign: "right" }}>Total</th><th>Sugerencia</th><th>Acciones</th></tr></thead>
                <tbody>
                    {props.groups.map((g) => (
                        <tr key={g.key}>
                            <td className="text-sm">{g.direction === "IN" ? "Entrada" : "Salida"} · {g.sample}</td>
                            <td>{g.count}</td>
                            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{formatMoney(g.total)}</td>
                            <td className="text-sm">{g.suggestionLabel ? `${g.suggestionLabel}${g.suggestionCount < g.count ? ` (${g.suggestionCount} de ${g.count})` : ""}` : <span className="muted">sin sugerencia</span>}</td>
                            <td style={{ minWidth: 320 }}>
                                {openKey !== g.key ? (
                                    <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap" }}>
                                        {g.suggestionLabel && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => send({ action: "CONFIRM", key: g.key })}>Confirmar sugerencia</button>}
                                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setOpenKey(g.key); setMsg(null); }}>Imputar todos a…</button>
                                    </div>
                                ) : (
                                    <div style={{ display: "flex", gap: "var(--spacing-sm)", flexWrap: "wrap", alignItems: "center" }}>
                                        <select value={target} disabled={busy} onChange={(e) => setTarget(e.target.value as Target)} aria-label="Tipo de imputación">
                                            <option value="ACCOUNT">Cuenta del plan</option>
                                            <option value="COUNTERPARTY">Ficha (proveedor o cliente)</option>
                                            <option value="OWN_TRANSFER">Transferencia entre cuentas propias</option>
                                        </select>
                                        {target === "COUNTERPARTY" && <select value={counterpartyId} disabled={busy} onChange={(e) => setCounterpartyId(e.target.value)} aria-label="Ficha" style={{ maxWidth: 260 }}><option value="">Elegí una ficha</option>{props.counterparties.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>}
                                        {target === "ACCOUNT" && <select value={accountCode} disabled={busy} onChange={(e) => setAccountCode(e.target.value)} aria-label="Cuenta del plan" style={{ maxWidth: 260 }}><option value="">Elegí una cuenta</option>{props.accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}</select>}
                                        <label className="text-sm"><input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.target.checked)} /> Recordar</label>
                                        <button type="button" className="btn btn-primary" disabled={busy || !ready} onClick={() => send({ action: "ASSIGN", key: g.key, target, counterpartyId: target === "COUNTERPARTY" ? counterpartyId : null, accountCode: target === "ACCOUNT" ? accountCode : null, remember })}>{busy ? "Aplicando…" : `Aplicar a ${g.count}`}</button>
                                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpenKey(null)}>Cancelar</button>
                                    </div>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}
