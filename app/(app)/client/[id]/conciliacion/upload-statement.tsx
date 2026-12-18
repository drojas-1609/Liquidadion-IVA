"use client";

import { SettlementControl } from "./settlement-control";
import type { MPControl } from "@/lib/bank-statements/mp-settlement";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatMoney } from "@/lib/format";

type Opt = { code: string; label: string };
interface Preview {
    format: string;
    institution: string;
    kind: "BANK" | "WALLET" | "CARD";
    /** Sólo tarjetas. */
    dueDate?: string | null;
    usdOpening?: string;
    usdClosing?: string;
    usdItems?: number;
    installments?: number;
    exchangeRate?: string | null;
    accountRefLast4: string | null;
    holderMatches: boolean | null;
    dateFrom: string | null;
    dateTo: string | null;
    opening: string;
    closing: string;
    inflows: string;
    outflows: string;
    movementCount: number;
    newMovements: number;
    statusCounts: { PENDING: number; SUGGESTED: number; CONFIRMED: number };
    errors: string[];
    warnings: string[];
    account: { id: string; label: string; chartAccountCode: string } | null;
    alreadyLoaded: boolean;
}

const fmt = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "—");

async function toBase64(file: File): Promise<string> {
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
}

/** Carga de un extracto: vista previa (no escribe) → confirmar. */
export function UploadStatement(props: { clientId: string; accounts: Opt[]; defaults: { BANK: string; WALLET: string; CARD: string } }) {
    const router = useRouter();
    const [mp,setMp]=useState<MPControl|null>(null);
    const [cardPeriod,setCardPeriod]=useState("");
    const [opening, setOpening] = useState("");
    const [file, setFile] = useState<File | null>(null);
    const [preview, setPreview] = useState<Preview | null>(null);
    const [label, setLabel] = useState("");
    const [chartCode, setChartCode] = useState("");
    const [rate, setRate] = useState("");
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
    const inFlight = useRef(false);
    const url = `/api/clients/${encodeURIComponent(props.clientId)}/bank-statements`;

    async function send(mode: "preview" | "confirm") {
        if (!file || inFlight.current) return;
        if(mode==="preview")setMp(null);
        inFlight.current = true;
        setBusy(true);
        setMsg(null);
        try {
            const body: Record<string, unknown> = { file: await toBase64(file), mode };
            if (cardPeriod) body.cardPeriod=cardPeriod;
            if (opening) body.opening = opening;
            if (mode === "confirm" && preview && !preview.account) body.newAccount = { label, chartAccountCode: chartCode };
            if (mode === "confirm" && preview?.kind === "CARD" && rate.trim() !== "") body.exchangeRate = rate.trim();
            const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok) {
                setMsg({ kind: "error", text: res.status < 500 && j?.error?.message ? j.error.message : "No se pudo procesar el extracto. Probá de nuevo." });
                return;
            }
            if(j.mp){setPreview(null);setMp(j.mp);return;}
            if(j.mpBackup){setMsg({kind:"ok",text:j.mpBackup});return;}
            if (mode === "preview") {
                const p = j as Preview;
                setPreview(p);
                setLabel(`${p.institution}${p.accountRefLast4 ? ` ·${p.accountRefLast4}` : ""}`);
                setChartCode(props.defaults[p.kind] || "");
                setRate(p.exchangeRate ? p.exchangeRate.replace(/\.?0+$/, "").replace(".", ",") : "");
            } else {
                const what = preview?.kind === "CARD" ? "Resumen" : "Extracto";
                const stale = Array.isArray(j.staleMonths) && j.staleMonths.length > 0 ? ` Hay cuotas de este resumen en asientos ya generados: regenerá el asiento de ${j.staleMonths.map((ym: string) => ym.split("-").reverse().join("/")).join(", ")}.` : "";
                setMsg({ kind: "ok", text: j.replayed ? `Ese ${what.toLowerCase()} ya estaba cargado.` : `${what} cargado: ${j.inserted} movimientos nuevos${j.skipped ? `, ${j.skipped} ya estaban` : ""}.${stale}`+(j.warning??"") });
                setPreview(null);
                setFile(null);
                router.refresh();
            }
        } catch {
            setMsg({ kind: "error", text: "No se pudo conectar con el servidor. Probá de nuevo." });
        } finally {
            inFlight.current = false;
            setBusy(false);
        }
    }

    const needsRate = preview?.kind === "CARD" && (preview.usdItems ?? 0) > 0;
    const canConfirm = preview && preview.errors.length === 0 && !preview.alreadyLoaded && (preview.account || (label.trim() !== "" && chartCode !== "")) && (!needsRate || /^\d{1,7}(,\d{1,4})?$/.test(rate.trim().replace(/\./g, "")));

    return (
        <section className="card">
            <h2 style={{ marginTop: 0 }}>Cargar extracto o resumen de tarjeta</h2>
            <p className="muted">Mercado Pago · Para la tarjeta de crédito cargá el PDF del resumen y verificá el mes de cierre. Para la billetera cargá el extracto y luego el Excel de liquidaciones para controlar IIBB.</p>
            <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "center" }}>
                <input type="file" accept="application/pdf,.pdf,.xls,.xlsx" disabled={busy} aria-label="Extracto o resumen de tarjeta en PDF o Excel" onChange={(e) => { setMp(null); setOpening(""); setCardPeriod(e.target.files?.[0]?.name.match(/resumen-tarjeta-mercado-pago-(20\d{2}-\d{2})/i)?.[1]??""); setFile(e.target.files?.[0] ?? null); setPreview(null); setMsg(null); }} />
                {file && /\.xls$/i.test(file.name) && <label>Saldo inicial verificado de Santa Cruz (sin miles)
                    <input disabled={busy} value={opening} placeholder="Ej. 1250,50" onChange={e => { setOpening(e.target.value); setPreview(null); setMsg(null); }} />
                </label>}
                {file && (preview?.format==="CARD_MP" || cardPeriod || /tarjeta-mercado-pago/i.test(file.name)) && <label>Mes de cierre · tarjeta Mercado Pago
                    <input type="month" disabled={busy} value={cardPeriod} onChange={e=>{ setCardPeriod(e.target.value); setPreview(null); setMsg(null); }} />
                </label>}
                <button type="button" className="btn btn-secondary" disabled={busy || !file} onClick={() => send("preview")}>{busy && !preview ? "Leyendo…" : "Ver vista previa"}</button>
            </div>

            {mp&&<SettlementControl clientId={props.clientId} report={mp} busy={busy} backup={()=>send("confirm")} />}
            {preview && (
                <div style={{ marginTop: "var(--spacing-md)" }}>
                    <p>
                        <strong>{preview.institution}</strong>{preview.accountRefLast4 && <> · terminada en {preview.accountRefLast4}</>} · {preview.kind==="CARD" ? "Cierre "+fmt(preview.dateTo) : fmt(preview.dateFrom)+" al "+fmt(preview.dateTo)}
                        {preview.account ? <> · cuenta «{preview.account.label}»</> : <> · <em>cuenta nueva</em></>}
                    </p>
                    {preview.kind === "CARD" ? (
                        <table className="table" style={{ maxWidth: 720 }}>
                            <tbody>
                                <tr><td>Saldo anterior</td><td>{formatMoney(preview.opening)}{preview.usdOpening && preview.usdOpening !== "0.00" ? ` · U$S ${preview.usdOpening}` : ""}</td><td>Pagos</td><td>{formatMoney(preview.inflows)}</td></tr>
                                <tr><td>Total a pagar</td><td>{formatMoney(preview.closing)}{preview.usdClosing && preview.usdClosing !== "0.00" ? ` · U$S ${preview.usdClosing}` : ""}</td><td>Vencimiento</td><td>{fmt(preview.dueDate ?? null)}</td></tr>
                                <tr><td>Movimientos</td><td>{preview.movementCount}{preview.account ? ` (${preview.newMovements} nuevos)` : ""} · {preview.installments ?? 0} cuotas · {preview.usdItems ?? 0} en dólares</td><td>Imputación</td><td>{preview.account ? `${preview.statusCounts.CONFIRMED} automáticos · ${preview.statusCounts.SUGGESTED} para revisar · ${preview.statusCounts.PENDING} sin imputar` : "se calcula al confirmar"}</td></tr>
                            </tbody>
                        </table>
                    ) : (
                    <table className="table" style={{ maxWidth: 640 }}>
                        <tbody>
                            <tr><td>Saldo inicial</td><td>{formatMoney(preview.opening)}</td><td>Entradas</td><td>{formatMoney(preview.inflows)}</td></tr>
                            <tr><td>Saldo final</td><td>{formatMoney(preview.closing)}</td><td>Salidas</td><td>{formatMoney(preview.outflows)}</td></tr>
                            <tr><td>Movimientos</td><td>{preview.movementCount}{preview.account ? ` (${preview.newMovements} nuevos)` : ""}</td><td>Imputación</td><td>{preview.account ? `${preview.statusCounts.CONFIRMED} automáticos · ${preview.statusCounts.SUGGESTED} para revisar · ${preview.statusCounts.PENDING} sin imputar` : "se calcula al confirmar"}</td></tr>
                        </tbody>
                    </table>
                    )}
                    {needsRate && preview.errors.length === 0 && !preview.alreadyLoaded && (
                        <p><label>Tipo de cambio para los consumos en dólares<br />
                            <input value={rate} inputMode="decimal" maxLength={16} disabled={busy} onChange={(e) => setRate(e.target.value)} style={{ width: 160 }} aria-describedby="tc-ayuda" />
                        </label> <span id="tc-ayuda" className="text-sm muted">{preview.exchangeRate ? "Prellenado con el que informa el resumen; podés corregirlo." : "El resumen no informa un tipo de cambio: indicalo."} La diferencia con lo que se pague queda como diferencia de cambio.</span></p>
                    )}
                    {preview.holderMatches === false && <p role="alert" className="text-sm">⚠️ El CUIT del titular del extracto no es el del cliente.</p>}
                    {preview.warnings.map((w) => <p key={w} className="text-sm muted">{w}</p>)}
                    {preview.errors.length > 0 && (
                        <div role="alert">
                            <p><strong>{preview.kind === "CARD" ? "El resumen" : "El extracto"} no cierra y no se puede cargar:</strong></p>
                            <ul className="text-sm">{preview.errors.map((e) => <li key={e}>{e}</li>)}</ul>
                        </div>
                    )}
                    {preview.alreadyLoaded && <p role="status">Este archivo ya está cargado.</p>}
                    {!preview.account && preview.errors.length === 0 && !preview.alreadyLoaded && (
                        <div style={{ display: "flex", gap: "var(--spacing-md)", flexWrap: "wrap", alignItems: "flex-end" }}>
                            <label>{preview.kind === "CARD" ? "Nombre de la tarjeta" : "Nombre de la cuenta"}<br /><input value={label} maxLength={80} disabled={busy} onChange={(e) => setLabel(e.target.value)} style={{ width: 260 }} /></label>
                            <label style={{ flex: "1 1 280px" }}>Cuenta del plan<br />
                                <select value={chartCode} disabled={busy} onChange={(e) => setChartCode(e.target.value)} style={{ width: "100%" }}>
                                    <option value="">Elegí una cuenta</option>
                                    {props.accounts.map((a) => <option key={a.code} value={a.code}>{a.label}</option>)}
                                </select>
                            </label>
                        </div>
                    )}
                    <div style={{ marginTop: "var(--spacing-md)", display: "flex", gap: "var(--spacing-sm)" }}>
                        <button type="button" className="btn btn-primary" disabled={busy || !canConfirm} onClick={() => send("confirm")}>{busy ? "Cargando…" : "Confirmar y cargar"}</button>
                        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPreview(null)}>Cancelar</button>
                    </div>
                </div>
            )}
            {msg && <p role={msg.kind === "error" ? "alert" : "status"} className="text-sm" style={msg.kind === "error" ? { color: "var(--danger, #dc2626)" } : undefined}>{msg.text}</p>}
        </section>
    );
}
