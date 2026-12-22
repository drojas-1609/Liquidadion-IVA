"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Activity = { code: string; description: string };
export interface ArcaChangeView { id: string; name: string; docNumber: string; previous: Activity[]; current: Activity[]; detectedAt: string | null }
export interface ArcaProblemView { id: string; name: string; docType: number; docNumber: string; category: string | null; reason: "NOT_FOUND" | "ERROR"; checkedAt: string | null }
export type Refresh = { checked: number; found: number; notFound: number; errors: number; changed: number; stopped: string | null; pending: number };

const STOP_TEXT: Record<string, string> = {
    NOT_CONFIGURED: "la consulta a ARCA no está habilitada en este entorno",
    RATE_LIMITED: "se alcanzó el cupo de consultas a ARCA del estudio; seguí más tarde",
    UNAVAILABLE: "ARCA no responde en este momento; seguí más tarde",
    BUDGET: "se completó una tanda",
};

export function refreshText(a: Refresh | null): string {
    if (!a) return "";
    const parts = [`${a.found} con actividades`];
    if (a.notFound) parts.push(`${a.notFound} no encontradas en ARCA`);
    if (a.errors) parts.push(`${a.errors} con error`);
    if (a.changed) parts.push(`${a.changed} cambiaron de actividad`);
    const stop = a.stopped ? ` (${STOP_TEXT[a.stopped] ?? a.stopped})` : "";
    return `ARCA: ${a.checked} consultadas · ${parts.join(" · ")}. Quedan ${a.pending} pendientes${stop}.`;
}

/** ¿Conviene pedir otra tanda? Sólo si la última consiguió algo y nada la frenó. */
export function hasMoreBatches(a: Refresh & { last?: number }): boolean {
    return a.pending > 0 && (a.stopped === null || a.stopped === "BUDGET") && (a.last ?? a.found + a.notFound) > 0;
}

/** Suma de tandas; `last` = fichas resueltas en la última. */
export function addRefresh(a: Refresh, b: Refresh): Refresh & { last: number } {
    return {
        checked: a.checked + b.checked, found: a.found + b.found, notFound: a.notFound + b.notFound, errors: a.errors + b.errors, changed: a.changed + b.changed,
        stopped: b.stopped, pending: b.pending, last: b.found + b.notFound,
    };
}

/**
 * Completa TODAS las fichas de un cliente, de a tandas. Corta si ARCA frena o si la tanda no avanzó.
 * El cupo por minuto se espera solo; si después de esperar sigue sin cupo (hora o día), corta.
 */
export async function completeFromArca(clientId: string, onProgress: (text: string) => void, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<{ arca: Refresh | null; error: string | null }> {
    let total: (Refresh & { last?: number }) | null = null;
    let waited = false;
    for (;;) {
        const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/counterparties/arca-sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "REFRESH" }) });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j) return { arca: total, error: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la acción." };
        const batch: Refresh = j.arca;
        total = total ? addRefresh(total, batch) : batch;
        if (batch.stopped === "RATE_LIMITED" && batch.pending > 0 && (batch.checked > 0 || !waited)) {
            onProgress(`ARCA: ${total.checked} consultadas, quedan ${total.pending}. Se llegó al tope de consultas; sigo automáticamente en un minuto. No cierres esta página.`);
            await wait(65_000);
            waited = true;
            continue;
        }
        waited = false;
        if (!hasMoreBatches(total)) return { arca: total, error: null };
        onProgress(`${refreshText(total)} Sigo con la próxima tanda; no cierres esta página.`);
    }
}

/**
 * Fichas automáticas: crear las que falten desde los comprobantes, completar
 * actividades desde ARCA de a tandas y ver / marcar los cambios de actividad.
 */
export function ArcaSyncPanel(props: { clientId: string; canEdit: boolean; pending: number; changes: ArcaChangeView[]; problems: ArcaProblemView[]; problemCount: number }) {
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);
    const [msg, setMsg] = useState<string | null>(null);
    const inFlight = useRef(false);

    async function call(action: string, extra: Record<string, unknown> = {}) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(action);
        setMsg(null);
        try {
            if (action === "REFRESH") {
                const r = await completeFromArca(props.clientId, setMsg);
                setMsg([refreshText(r.arca), r.error].filter(Boolean).join(" "));
                router.refresh();
                return;
            }
            const res = await fetch(`/api/clients/${encodeURIComponent(props.clientId)}/counterparties/arca-sync`, {
                method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }),
            });
            const j = await res.json().catch(() => null);
            if (!res.ok || !j) { setMsg(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo completar la acción."); return; }
            if (action === "CREATE_FROM_INVOICES") setMsg(`${j.created} fichas nuevas. ${refreshText(j.arca)}`);
            else setMsg(`${j.count} avisos marcados como vistos.`);
            router.refresh();
        } catch {
            setMsg("No se pudo conectar con el servidor.");
        } finally {
            inFlight.current = false;
            setBusy(null);
        }
    }

    const fmt = (acts: Activity[]) => (acts.length === 0 ? "sin actividades" : acts.map((a) => `${a.code} ${a.description}`).join(" · "));
    return (
        <section className="card" aria-label="Fichas automáticas" style={{ marginBottom: "var(--spacing-md)" }}>
            <div style={{ display: "flex", gap: "var(--spacing-md)", alignItems: "center", flexWrap: "wrap" }}>
                <span>
                    Al importar compras y ventas se crea la ficha de cada CUIT nuevo y se completan desde ARCA la condición IVA, el domicilio y las actividades, que aplican las reglas de cuentas. Lo que cargaste a mano no se cambia.
                    {props.pending > 0 && <strong> {props.pending} fichas por consultar en ARCA (faltan datos o la actividad principal).</strong>}
                </span>
                {props.canEdit && (
                    <>
                        <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => call("CREATE_FROM_INVOICES")}>{busy === "CREATE_FROM_INVOICES" ? "Creando…" : "Crear fichas desde los comprobantes"}</button>
                        {props.pending > 0 && <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => call("REFRESH")}>{busy === "REFRESH" ? "Consultando…" : "Completar datos desde ARCA"}</button>}
                    </>
                )}
            </div>
            {msg && <p role="status" className="text-sm" style={{ marginTop: "var(--spacing-sm)" }}>{msg}</p>}
            {props.problems.length > 0 && (
                <div style={{ marginTop: "var(--spacing-md)" }}>
                    <strong>Fichas sin actividades por un problema en la consulta a ARCA ({props.problemCount})</strong>
                    <p className="text-sm muted">Abrí la ficha, revisá el CUIT, consultá ARCA desde ahí y guardala: sale de esta lista cuando ARCA responde.{props.problemCount > props.problems.length && ` Se muestran las primeras ${props.problems.length}.`}</p>
                    <ul style={{ margin: "var(--spacing-xs) 0" }}>
                        {props.problems.map((p) => (
                            <li key={p.id} className="text-sm">
                                <Link href={`/client/${encodeURIComponent(props.clientId)}/contrapartes/ficha?${new URLSearchParams({ tipo: p.category === "SALES" ? "clientes" : "proveedores", docType: String(p.docType), doc: p.docNumber })}`}>{p.name} ({p.docNumber})</Link>
                                {": "}{p.reason === "NOT_FOUND" ? "ARCA no encontró ese CUIT" : "ARCA dio error al consultarlo"}
                                {p.checkedAt && ` (último intento ${new Date(p.checkedAt).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" })})`}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {props.changes.length > 0 && (
                <div role="alert" style={{ marginTop: "var(--spacing-md)" }}>
                    <strong>Cambios de actividad en ARCA ({props.changes.length})</strong>
                    <ul style={{ margin: "var(--spacing-xs) 0" }}>
                        {props.changes.map((c) => (
                            <li key={c.id} className="text-sm">
                                {c.name} ({c.docNumber}): antes {fmt(c.previous)} → ahora {fmt(c.current)}
                                {props.canEdit && <> <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => call("ACK_CHANGES", { ids: [c.id] })}>Marcar como visto</button></>}
                            </li>
                        ))}
                    </ul>
                    {props.canEdit && props.changes.length > 1 && <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => call("ACK_CHANGES")}>Marcar todos como vistos</button>}
                </div>
            )}
        </section>
    );
}
