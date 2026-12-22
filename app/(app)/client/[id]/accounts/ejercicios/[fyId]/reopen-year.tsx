"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

const NOTICE_LABEL: Record<string, string> = {
    SENT: "Aviso enviado",
    PENDING: "Aviso pendiente",
    NOT_CONFIGURED: "Aviso no enviado: falta configurar el correo del sistema",
    BLOCKED_RECIPIENT: "Aviso no enviado: el correo del contador no está habilitado",
    FAILED: "Aviso no enviado: falló el envío",
};

async function post(clientId: string, fiscalYearId: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/fiscal-years/${encodeURIComponent(fiscalYearId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => null);
    if (!res.ok) throw new Error(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la operación.");
    return j as { reopeningId: string; noticeStatus: string };
}

/** Reabrir un ejercicio cerrado: pide el motivo y avisa al contador firmante. */
export function ReopenYearButton({ clientId, fiscalYearId, name, auditor }: { clientId: string; fiscalYearId: string; name: string; auditor: { name: string; hasEmail: boolean } | null }) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    if (!auditor || !auditor.hasEmail) {
        return <p className="hint">Para reabrirlo, primero asigná el contador firmante del ejercicio (Datos para EECC) y cargá su correo (Configuración → Contadores que firman): recibe el aviso de la reapertura.</p>;
    }
    async function reopen(e: React.FormEvent) {
        e.preventDefault();
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const r = await post(clientId, fiscalYearId, { action: "reopen", reason });
            setMsg({ ok: r.noticeStatus === "SENT", text: r.noticeStatus === "SENT" ? `Ejercicio reabierto. Se avisó a ${auditor!.name}.` : `Ejercicio reabierto. ${NOTICE_LABEL[r.noticeStatus] ?? r.noticeStatus}; podés reintentarlo desde el historial.` });
            setOpen(false); setReason("");
            router.refresh();
        } catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "No se pudo reabrir." }); } finally { inFlight.current = false; setBusy(false); }
    }
    return (
        <div>
            {!open ? (
                <button type="button" className="btn btn-secondary" onClick={() => setOpen(true)}>Reabrir el ejercicio</button>
            ) : (
                <form onSubmit={reopen} className="stack" aria-label={`Reabrir ${name}`}>
                    <p>Al reabrir «{name}», sus fechas vuelven a admitir asientos, cambios y bajas hasta que lo cierres de nuevo. Se le manda un aviso a <strong>{auditor.name}</strong>, contador firmante, con el motivo.</p>
                    <label>Motivo de la reapertura
                        <textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} minLength={10} maxLength={1000} required style={{ width: "100%" }} />
                    </label>
                    <span style={{ display: "flex", gap: "0.5rem" }}>
                        <button type="submit" className="btn btn-primary" disabled={busy || reason.trim().length < 10}>{busy ? "Reabriendo…" : "Reabrir y avisar"}</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
                    </span>
                </form>
            )}
            {msg && <p role={msg.ok ? "status" : "alert"} style={{ color: msg.ok ? undefined : "var(--danger, #b00)" }}>{msg.text}</p>}
        </div>
    );
}

export interface ReopeningRow { id: string; reason: string; reopenedAt: string; reopenedBy: string; auditor: string; noticeStatus: string; noticeAttempts: number; noticeSentAt: string | null }

/** Historial de reaperturas del ejercicio, con el estado del aviso y el reintento. */
export function ReopeningHistory({ clientId, fiscalYearId, rows, canRetry }: { clientId: string; fiscalYearId: string; rows: ReopeningRow[]; canRetry: boolean }) {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const [err, setErr] = useState<string | null>(null);
    if (rows.length === 0) return null;
    const fmt = (s: string) => new Date(s).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" });
    async function retry(id: string) {
        if (busy) return;
        setBusy(id); setErr(null);
        try { await post(clientId, fiscalYearId, { action: "notify", reopeningId: id }); router.refresh(); }
        catch (e) { setErr(e instanceof Error ? e.message : "No se pudo reintentar."); } finally { setBusy(null); }
    }
    return (
        <section className="card" aria-labelledby="reopen-title">
            <h2 id="reopen-title" style={{ fontSize: "1.1rem", fontWeight: "bold" }}>Reaperturas</h2>
            <table className="table" style={{ width: "100%" }}>
                <thead><tr><th>Fecha</th><th>Por</th><th>Motivo</th><th>Aviso a</th><th>Estado del aviso</th><th></th></tr></thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.id}>
                            <td>{fmt(r.reopenedAt)}</td>
                            <td>{r.reopenedBy}</td>
                            <td style={{ whiteSpace: "pre-wrap" }}>{r.reason}</td>
                            <td>{r.auditor}</td>
                            <td>{NOTICE_LABEL[r.noticeStatus] ?? r.noticeStatus}{r.noticeSentAt ? ` (${fmt(r.noticeSentAt)})` : ""}</td>
                            <td>{canRetry && r.noticeStatus !== "SENT" && <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => void retry(r.id)}>{busy === r.id ? "Enviando…" : "Reintentar aviso"}</button>}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {err && <p role="alert" style={{ color: "var(--danger, #b00)" }}>{err}</p>}
        </section>
    );
}
