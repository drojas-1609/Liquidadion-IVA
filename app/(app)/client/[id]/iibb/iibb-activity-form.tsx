"use client";

import { PROVIDER_MODES, RATE_MAP_KEYS, RATE_MAP_LABELS, type ProviderMode, type RateMap } from "@/lib/iibb/provider-modes";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Row = { pointOfSale: string; activityCode: string };
type Provider = { cuit: string; name: string; activityCode: string; mode: ProviderMode; rateMap: RateMap | null };
const MODE_LABEL: Record<ProviderMode, string> = { SINGLE: "Una sola actividad", BY_VAT_RATE: "Por alícuota de IVA", MANUAL: "Reparto manual por factura" };

export function IibbActivityForm({ clientId, activities, principalCode, pos, seenPos, providers, suppliers, baseModes }: {
    clientId: string;
    activities: { code: string; label: string }[];
    principalCode: string | null;
    pos: { pointOfSale: number; activityCode: string }[];
    seenPos: number[];
    /** Prestadores marcados (base por diferencia). */
    providers: Provider[];
    /** Proveedores con compras del año, para agregarlos con un clic. */
    suppliers: { cuit: string; name: string }[];
    /** Actividades con base «sólo gravado» (TAXED_ONLY) y su fundamento. */
    baseModes: { activityCode: string; basis: string }[];
}) {
    const router = useRouter();
    const inFlight = useRef(false);
    const [busy, setBusy] = useState(false);
    const [principal, setPrincipal] = useState(principalCode ?? "");
    const [rows, setRows] = useState<Row[]>(pos.map((p) => ({ pointOfSale: String(p.pointOfSale), activityCode: p.activityCode })));
    const [msg, setMsg] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
    const [provs, setProvs] = useState<Provider[]>(providers);
    // Actividad → fundamento; presente = base sólo con lo gravado.
    const [taxedOnly, setTaxedOnly] = useState<Record<string, string>>(Object.fromEntries(baseModes.map((b) => [b.activityCode, b.basis])));
    const setProv = (i: number, patch: Partial<Provider>) => setProvs((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
    const addProv = (p: { cuit?: string; name?: string } = {}) => setProvs((ps) => [...ps, { cuit: p.cuit ?? "", name: p.name ?? "", activityCode: principal || activities[0]?.code || "", mode: "SINGLE", rateMap: null }]);
    const notMarked = suppliers.filter((s) => !provs.some((p) => p.cuit.replace(/\D/g, "") === s.cuit));
    const unassigned = seenPos.filter((p) => !rows.some((r) => r.pointOfSale === String(p)));

    const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    const add = (p = "") => setRows((rs) => [...rs, { pointOfSale: p, activityCode: principal || activities[0]?.code || "" }]);

    async function save(e: React.FormEvent) {
        e.preventDefault();
        if (inFlight.current) return;
        inFlight.current = true; setBusy(true); setMsg(null);
        try {
            const body = {
                principalCode: principal || null,
                pos: rows.filter((r) => r.pointOfSale.trim() !== "").map((r) => ({ pointOfSale: Number(r.pointOfSale), activityCode: r.activityCode })),
                providers: provs
                    .filter((p) => p.cuit.trim() !== "" || p.name.trim() !== "")
                    .map((p) => ({ cuit: p.cuit.trim(), name: p.name.trim(), activityCode: p.activityCode, mode: p.mode, ...(p.mode === "BY_VAT_RATE" ? { rateMap: p.rateMap ?? {} } : {}) })),
                baseModes: Object.entries(taxedOnly).map(([activityCode, basis]) => ({ activityCode, mode: "TAXED_ONLY", basis: basis.trim() })),
            };
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/iibb-activities`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const json = await res.json().catch(() => null);
            if (!res.ok) { setMsg({ tone: "alert", text: json?.error?.message ?? "No se pudo guardar." }); return; }
            setMsg({ tone: "status", text: "Configuración guardada. Las liquidaciones abiertas se recalculan al abrirlas." });
            router.refresh();
        } finally { inFlight.current = false; setBusy(false); }
    }

    return (
        <form className="card stack" onSubmit={save} aria-labelledby="cfg-title">
            <h2 id="cfg-title" style={{ fontSize: "1.25rem", fontWeight: "bold" }}>Asignación por defecto</h2>
            <label className="field">
                <span>Actividad principal (se aplica a todas las ventas sin otra asignación)</span>
                <select value={principal} onChange={(e) => setPrincipal(e.target.value)}>
                    <option value="">— Sin definir —</option>
                    {activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                </select>
            </label>
            <fieldset className="stack">
                <legend>Puntos de venta vinculados a una actividad (opcional)</legend>
                {rows.length === 0 && <p style={{ color: "var(--secondary)" }}>Ningún punto de venta asignado: todas las ventas van a la actividad principal.</p>}
                {rows.map((r, i) => (
                    <div key={i} style={{ display: "flex", gap: "0.5rem", alignItems: "end", flexWrap: "wrap" }}>
                        <label className="field" style={{ width: "8rem" }}>
                            <span>Punto de venta</span>
                            <input inputMode="numeric" value={r.pointOfSale} onChange={(e) => set(i, { pointOfSale: e.target.value.replace(/\D/g, "").slice(0, 5) })} aria-label={`Punto de venta, fila ${i + 1}`} />
                        </label>
                        <label className="field" style={{ flex: 1, minWidth: "16rem" }}>
                            <span>Actividad</span>
                            <select value={r.activityCode} onChange={(e) => set(i, { activityCode: e.target.value })} aria-label={`Actividad, fila ${i + 1}`}>
                                {activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                            </select>
                        </label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>Quitar</button>
                    </div>
                ))}
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => add()}>Agregar punto de venta</button>
                    {unassigned.map((p) => <button key={p} type="button" className="btn btn-secondary btn-sm" onClick={() => add(String(p))}>+ PDV {p} (con ventas)</button>)}
                </div>
            </fieldset>
            <fieldset className="stack">
                <legend>Prestadores: base por diferencia (opcional)</legend>
                <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
                    Criterio del estudio, sólo para la intermediación turística (p. ej. 791100, 791200, 960999): el cálculo usa compras del período netas de IVA (facturas C por el total) y descuenta las notas de crédito del costo. Verificá los pagos y el carácter de la operación antes de usar esa diferencia. Si un prestador factura varias cosas en la misma factura, repartilo por alícuota de IVA (p. ej. 10,5 % → no resta, transporte propio) o a mano por factura. En cada período podés ajustar el costo.
                </p>
                {provs.length === 0 && <p style={{ color: "var(--secondary)" }}>Sin prestadores: la base es el total de las ventas de cada actividad.</p>}
                {provs.map((p, i) => (
                    <div key={i} style={{ display: "flex", gap: "0.5rem", alignItems: "end", flexWrap: "wrap" }}>
                        <label className="field" style={{ width: "10rem" }}>
                            <span>CUIT</span>
                            <input inputMode="numeric" value={p.cuit} onChange={(e) => setProv(i, { cuit: e.target.value.replace(/[^\d-]/g, "").slice(0, 13) })} aria-label={`CUIT del prestador, fila ${i + 1}`} />
                        </label>
                        <label className="field" style={{ flex: 1, minWidth: "12rem" }}>
                            <span>Nombre</span>
                            <input value={p.name} maxLength={200} onChange={(e) => setProv(i, { name: e.target.value })} aria-label={`Nombre del prestador, fila ${i + 1}`} />
                        </label>
                        <label className="field" style={{ width: "13rem" }}>
                            <span>Cómo se reparte</span>
                            <select
                                value={p.mode}
                                onChange={(e) => {
                                    const mode = e.target.value as ProviderMode;
                                    setProv(i, { mode, rateMap: mode === "BY_VAT_RATE" ? (p.rateMap ?? {}) : null, activityCode: mode === "SINGLE" && p.activityCode === "" ? principal || activities[0]?.code || "" : p.activityCode });
                                }}
                                aria-label={`Modo de reparto del prestador, fila ${i + 1}`}
                            >
                                {PROVIDER_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                            </select>
                        </label>
                        <label className="field" style={{ flex: 1, minWidth: "14rem" }}>
                            <span>{p.mode === "SINGLE" ? "Actividad a la que resta" : p.mode === "BY_VAT_RATE" ? "Actividad por defecto (lo no mapeado)" : "Actividad sugerida"}</span>
                            <select value={p.activityCode} onChange={(e) => setProv(i, { activityCode: e.target.value })} aria-label={`Actividad del prestador, fila ${i + 1}`}>
                                {p.mode !== "SINGLE" && <option value="">— no resta —</option>}
                                {activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                            </select>
                        </label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setProvs((ps) => ps.filter((_, j) => j !== i))}>Quitar</button>
                        {p.mode === "BY_VAT_RATE" && (
                            <div style={{ flexBasis: "100%", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(15rem, 1fr))", gap: "0.5rem" }}>
                                {RATE_MAP_KEYS.map((k) => (
                                    <label key={k} className="field">
                                        <span>{RATE_MAP_LABELS[k]}</span>
                                        <select
                                            value={p.rateMap?.[k] ?? "__default"}
                                            onChange={(e) => {
                                                const next: RateMap = { ...(p.rateMap ?? {}) };
                                                if (e.target.value === "__default") delete next[k];
                                                else next[k] = e.target.value;
                                                setProv(i, { rateMap: next });
                                            }}
                                            aria-label={`${RATE_MAP_LABELS[k]} del prestador, fila ${i + 1}`}
                                        >
                                            <option value="__default">Por defecto</option>
                                            <option value="">— no resta —</option>
                                            {activities.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                                        </select>
                                    </label>
                                ))}
                            </div>
                        )}
                        {p.mode === "MANUAL" && (
                            <small style={{ flexBasis: "100%", color: "var(--secondary)" }}>Cada factura se reparte en «Ventas por actividad de IIBB» del período; mientras no se reparta, no resta.</small>
                        )}
                    </div>
                ))}
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => addProv()}>Agregar prestador</button>
                </div>
                {notMarked.length > 0 && (
                    <details>
                        <summary>Proveedores con compras este año ({notMarked.length})</summary>
                        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.5rem" }}>
                            {notMarked.map((s) => <button key={s.cuit} type="button" className="btn btn-secondary btn-sm" onClick={() => addProv(s)}>+ {s.name || s.cuit}</button>)}
                        </div>
                    </details>
                )}
            </fieldset>
            <fieldset className="stack">
                <legend>Base sólo con lo gravado (opcional)</legend>
                <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
                    Para actividades cuya factura discrimina lo propio (gravado) de lo que no integra la base: p. ej. una agencia que factura su comisión como gravada y lo de los prestadores como no gravado (Santa Cruz, Código Fiscal arts. 181 y 186 inc. 3). La base excluye el no gravado y el exento de esa actividad y no resta prestadores. Indicá la norma o el criterio: se muestra en cada liquidación.
                </p>
                {activities.map((a) => {
                    const on = a.code in taxedOnly;
                    return (
                        <div key={a.code} style={{ display: "flex", gap: "0.5rem", alignItems: "end", flexWrap: "wrap" }}>
                            <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", minWidth: "16rem", flex: 1 }}>
                                <input
                                    type="checkbox"
                                    checked={on}
                                    onChange={(e) => setTaxedOnly((m) => {
                                        const next = { ...m };
                                        if (e.target.checked) next[a.code] = next[a.code] ?? "";
                                        else delete next[a.code];
                                        return next;
                                    })}
                                />
                                <span>{a.label}</span>
                            </label>
                            {on && (
                                <label className="field" style={{ flex: 2, minWidth: "18rem" }}>
                                    <span>Fundamento (norma o criterio del estudio)</span>
                                    <input required maxLength={300} value={taxedOnly[a.code]} onChange={(e) => setTaxedOnly((m) => ({ ...m, [a.code]: e.target.value }))} aria-label={`Fundamento de la base sólo gravada, actividad ${a.code}`} />
                                </label>
                            )}
                        </div>
                    );
                })}
            </fieldset>
            <div><button className="btn btn-primary" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button></div>
            {msg && <p role={msg.tone}>{msg.text}</p>}
        </form>
    );
}
