"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Opt = { code: string; label: string };
type Rule = { id: string; category: string; activityPrefix: string; field: string; accountCode: string; accountLabel: string };

const CATEGORY = { PURCHASES: "Proveedores", SALES: "Clientes" } as const;
const FIELD = { IMPUTATION: "Cuenta de compras", COUNTERPART: "Contrapartida" } as const;

/** Alta, reemplazo y baja de reglas del cliente. No es optimista: recarga al terminar. */
export function AccountRulesEditor(props: { clientId: string; canEdit: boolean; accounts: Opt[]; rules: Rule[] }) {
    const { clientId, canEdit } = props;
    const router = useRouter();
    const [f, setF] = useState({ category: "PURCHASES", field: "IMPUTATION", activityPrefix: "", accountCode: "" });
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    const inFlight = useRef(false);
    const url = `/api/clients/${encodeURIComponent(clientId)}/account-rules`;

    async function run(fn: () => Promise<Response>, ok: string) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setMsg(null);
        try {
            const res = await fn();
            if (!res.ok) {
                const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
                setMsg(res.status < 500 && j?.error?.message ? j.error.message : "No se pudo guardar. Probá de nuevo.");
                return;
            }
            setMsg(ok);
            router.refresh();
        } catch {
            setMsg("No se pudo conectar con el servidor. Probá de nuevo.");
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const save = () => run(() => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f) }), "Regla guardada.");
    const remove = (ruleId: string) => run(() => fetch(`${url}?ruleId=${encodeURIComponent(ruleId)}`, { method: "DELETE" }), "Regla borrada.");

    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Reglas del cliente</h2>
            {props.rules.length === 0 ? <p className="muted">Todavía no hay reglas propias: se usa la tabla predeterminada.</p> : (
                <table className="table">
                    <thead><tr><th>Libro</th><th>Prefijo de actividad</th><th>Campo</th><th>Cuenta</th>{canEdit && <th></th>}</tr></thead>
                    <tbody>
                        {props.rules.map((r) => (
                            <tr key={r.id}>
                                <td>{CATEGORY[r.category as keyof typeof CATEGORY] ?? r.category}</td>
                                <td>{r.activityPrefix}</td>
                                <td>{FIELD[r.field as keyof typeof FIELD] ?? r.field}</td>
                                <td>{r.accountLabel}</td>
                                {canEdit && <td><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => remove(r.id)}>Borrar</button></td>}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {canEdit && (
                <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end", marginTop: "var(--spacing-md)" }}>
                    <label>Libro<br />
                        <select value={f.category} disabled={busy} onChange={(e) => setF({ ...f, category: e.target.value, field: e.target.value === "SALES" ? "COUNTERPART" : f.field })}>
                            <option value="PURCHASES">Proveedores</option><option value="SALES">Clientes</option>
                        </select>
                    </label>
                    <label>Campo<br />
                        <select value={f.field} disabled={busy} onChange={(e) => setF({ ...f, field: e.target.value })}>
                            {f.category === "PURCHASES" && <option value="IMPUTATION">Cuenta de compras</option>}
                            <option value="COUNTERPART">Contrapartida</option>
                        </select>
                    </label>
                    <label>Prefijo de actividad (2 a 6 dígitos)<br />
                        <input inputMode="numeric" maxLength={6} value={f.activityPrefix} disabled={busy} onChange={(e) => setF({ ...f, activityPrefix: e.target.value.replace(/\D/g, "") })} placeholder="Por ejemplo: 64 o 473000" style={{ width: 180 }} />
                    </label>
                    <label style={{ flex: "1 1 280px" }}>Cuenta<br />
                        <select value={f.accountCode} disabled={busy} onChange={(e) => setF({ ...f, accountCode: e.target.value })} style={{ width: "100%" }}>
                            <option value="">Elegí una cuenta</option>
                            {props.accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                        </select>
                    </label>
                    <button type="button" className="btn btn-primary" disabled={busy || f.activityPrefix.length < 2 || f.accountCode === ""} onClick={save}>Guardar regla</button>
                </div>
            )}
            {msg && <p role="status" className="text-sm">{msg}</p>}
        </section>
    );
}
