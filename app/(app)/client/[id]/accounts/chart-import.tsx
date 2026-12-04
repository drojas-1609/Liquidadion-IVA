"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Row = { code: string; name: string; imputable: boolean; legacyCode: string | null; role: string | null };
type Preview = {
    mode: "REPLACE" | "ADD"; reason: string | null; renumbered: boolean; total: number; remove: number;
    create: Row[]; createCount: number;
    update: { code: string; name: string; newName: string | null; legacyCode: string | null }[];
    issues: { row: number | null; message: string }[];
};

async function toBase64(file: File): Promise<string> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
}

/**
 * Importar el plan de cuentas de otro estudio o sistema (Excel o CSV con
 * «Código» y «Cuenta»). Vista previa: códigos renumerados a la estructura de la
 * app (con el código anterior), usos automáticos sugeridos y, si el cliente ya
 * usa su plan, sólo cuentas a agregar.
 */
export function ChartImport({ clientId, hasAccounts }: { clientId: string; hasAccounts: boolean }) {
    const router = useRouter();
    const [file, setFile] = useState<{ name: string; data: string } | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [busy, setBusy] = useState(false);
    const [ack, setAck] = useState(false);
    const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
    const inFlight = useRef(false);
    const url = `/api/clients/${encodeURIComponent(clientId)}/accounts/import`;

    async function post(body: Record<string, unknown>) {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const j = await res.json().catch(() => null);
        if (!res.ok) throw new Error(j?.error ?? "No se pudo procesar la planilla.");
        return j;
    }
    async function run(fn: () => Promise<void>) {
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try { await fn(); } catch (e) { setMsg({ kind: "error", text: e instanceof Error ? e.message : "No se pudo conectar con el servidor." }); } finally { inFlight.current = false; setBusy(false); }
    }
    const read = (f: File) => run(async () => {
        if (f.size > 2 * 1024 * 1024) throw new Error("El archivo supera 2 MB.");
        const data = await toBase64(f);
        setFile({ name: f.name, data });
        setPreview(null); setAck(false);
        setPreview(await post({ file: data, name: f.name }));
    });
    const apply = () => run(async () => {
        if (!file || !preview) return;
        if (preview.mode === "REPLACE" && preview.remove > 0 && !window.confirm(`Se reemplazan las ${preview.remove} cuentas actuales por las ${preview.createCount} importadas. ¿Continuar?`)) return;
        const r = await post({ file: file.data, name: file.name, apply: preview.mode, acknowledgeIssues: ack });
        setMsg({ kind: "ok", text: `Plan importado: ${r.created} cuentas nuevas${r.updated ? `, ${r.updated} vinculadas a cuentas existentes` : ""}${r.removed ? `, ${r.removed} reemplazadas` : ""}.` });
        setPreview(null); setFile(null);
        router.refresh();
    });

    return (
        <details className="card">
            <summary><strong>Importar plan de cuentas de otro estudio o sistema</strong></summary>
            <div className="stack">
                <p className="text-sm muted">
                    Excel o CSV con las columnas «Código» y «Cuenta» (opcional «Imputable»); en Excel, la columna «Código» con formato Texto (así «1.10» o «0101» no se convierten en números). Los códigos se renumeran a la estructura de la app
                    (capítulo · rubro · cuenta) y cada cuenta guarda su código anterior, que también sirve para importar los saldos de apertura.
                    {hasAccounts ? " Si el cliente no tiene asientos ni cuentas en uso, el plan actual se reemplaza; si no, sólo se agregan las cuentas que falten." : ""}
                </p>
                <input type="file" accept=".xlsx,.xls,.csv" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ""; }} />
                {msg && <p role={msg.kind === "error" ? "alert" : "status"} className="text-sm" style={msg.kind === "error" ? { color: "var(--danger, #dc2626)" } : undefined}>{msg.text}</p>}
                {preview && (
                    <div className="stack">
                        <p>
                            <strong>{preview.mode === "REPLACE" ? (preview.remove > 0 ? `Reemplaza el plan actual (${preview.remove} cuentas)` : "Plan nuevo") : "Agrega al plan actual"}</strong>
                            {" · "}{preview.total} cuentas leídas · {preview.createCount} a crear{preview.update.length ? ` · ${preview.update.length} vinculadas a cuentas existentes` : ""}
                            {preview.renumbered ? " · códigos renumerados" : " · códigos conservados"}
                        </p>
                        {preview.reason && <p className="text-sm">{preview.reason}</p>}
                        {preview.issues.length > 0 && (
                            <ul className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>
                                {preview.issues.map((i, k) => <li key={k}>{i.row ? `Fila ${i.row}: ` : ""}{i.message}</li>)}
                            </ul>
                        )}
                        {preview.issues.length > 0 && (
                            <label className="text-sm"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Revisé los avisos: las filas con avisos no se importan.</label>
                        )}
                        <div style={{ maxHeight: 420, overflow: "auto" }}>
                            <table className="table">
                                <thead><tr><th>Código</th><th>Cuenta</th><th>Código anterior</th><th>Uso automático sugerido</th></tr></thead>
                                <tbody>
                                    {preview.create.map((a) => (
                                        <tr key={a.code}>
                                            <td><code>{a.code}</code></td>
                                            <td style={{ fontWeight: a.imputable ? 400 : 600 }}>{a.name}</td>
                                            <td>{a.legacyCode ?? ""}</td>
                                            <td>{a.role ?? ""}</td>
                                        </tr>
                                    ))}
                                    {preview.update.map((u) => (
                                        <tr key={`u-${u.code}`}>
                                            <td><code>{u.code}</code></td>
                                            <td>{u.newName ? `${u.name} → ${u.newName}` : u.name} <small className="muted">(existente)</small></td>
                                            <td>{u.legacyCode ?? ""}</td>
                                            <td />
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-sm muted">Los usos automáticos se pueden cambiar después desde el plan.</p>
                        <div><button type="button" className="btn btn-primary" disabled={busy || (preview.createCount === 0 && preview.update.length === 0) || (preview.issues.length > 0 && !ack)} onClick={() => void apply()}>Importar plan</button></div>
                    </div>
                )}
            </div>
        </details>
    );
}
