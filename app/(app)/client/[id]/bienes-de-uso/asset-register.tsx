"use client";

import Link from "next/link";
import { Fragment, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ColumnFilters, useColumnFilters } from "@/app/(app)/_components/column-filters";
import type { AssetInvoice } from "@/lib/eecc/asset-invoices";
import { formatIsoDate, formatMoney } from "@/lib/format";
import type { AssetRegister } from "@/lib/eecc/fixed-assets-service";
import { AssetForm, newAsset, toForm, type AssetFormValues } from "./asset-form";

const pesos = (v: string) => `$ ${formatMoney(v)}`;
type Asset = AssetRegister["assets"][number];
const status = (a: Asset) => (!a.disposalDate ? "En uso" : a.disposalPrice ? "Vendido" : "Dado de baja");

export function AssetRegisterView({ clientId, register, canEdit }: { clientId: string; register: AssetRegister; canEdit: boolean }) {
    const router = useRouter();
    const url = `/api/clients/${encodeURIComponent(clientId)}/fixed-assets`;
    const [form, setForm] = useState<{ id: string | null; values: AssetFormValues; key: number } | null>(null);
    const [detail, setDetail] = useState<string | null>(null);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const [sending, setSending] = useState(false), [refreshing, startTransition] = useTransition(), inFlight = useRef(false);
    const busy = sending || refreshing;
    const { purchases, sales } = register.pending;
    const open = (id: string | null, values: AssetFormValues) => { setMessage(null); setForm({ id, values, key: Date.now() }); };
    async function send(target: string, method: string, body: unknown, done: string) {
        if (inFlight.current) return;
        inFlight.current = true; setSending(true); setMessage(null);
        try {
            const res = await fetch(target, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            if (!res.ok) { setMessage({ ok: false, text: (await res.json().catch(() => null))?.error?.message ?? "No se pudo guardar." }); return; }
            setMessage({ ok: true, text: done }); setForm(null);
            startTransition(() => router.refresh());
        } catch { setMessage({ ok: false, text: "No hubo conexión. Lo que cargaste sigue en pantalla: probá de nuevo." }); } finally { inFlight.current = false; setSending(false); }
    }
    const f = useColumnFilters(register.assets, [
        { key: "description", label: "Bien", text: (a) => a.description },
        { key: "category", label: "Rubro", kind: "options", text: (a) => a.category },
        { key: "acquired", label: "Compra", kind: "date", text: (a) => formatIsoDate(a.acquisitionDate), sort: (a) => a.acquisitionDate },
        { key: "cost", label: "Costo", kind: "amount", text: (a) => pesos(a.cost) },
        { key: "years", label: "Vida útil", kind: "options", text: (a) => (a.usefulLifeYears === 0 ? "No se amortiza" : `${a.usefulLifeYears} años`) },
        { key: "residual", label: "Valor residual", kind: "amount", text: (a) => pesos(residual(a)) },
        { key: "status", label: "Estado", kind: "options", text: status },
    ]);
    return (
        <>
            {message && <p role="status" style={{ color: message.ok ? "var(--success)" : "var(--danger)" }}>{message.text}</p>}
            {purchases.length > 0 && (
                <section className="card stack">
                    <h2>Compras para dar de alta</h2>
                    <p>Facturas marcadas como bienes de uso que todavía no están en ningún bien. Si una trae varios, dá de alta uno por vez con su parte del importe.</p>
                    <PendingTable rows={purchases} action={canEdit ? (i) => <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Dar de alta ${i.label} de ${i.name}`} onClick={() => open(null, newAsset(register, i))}>Dar de alta</button> : null} />
                </section>
            )}
            {sales.length > 0 && (
                <section className="card stack">
                    <h2>Ventas sin la baja registrada</h2>
                    <p>Facturas de venta de bienes de uso. Buscá el bien en la lista, tocá «Registrar la baja» y elegí la factura.</p>
                    <PendingTable rows={sales} action={null} />
                </section>
            )}
            {form && <AssetForm key={form.key} clientId={clientId} register={register} editing={form.id} initial={form.values} busy={busy} onCancel={() => setForm(null)} onSave={(body) => send(form.id ? `${url}/${form.id}` : url, form.id ? "PATCH" : "POST", body, form.id ? "Bien guardado." : "Bien dado de alta.")} />}
            <section className="card stack">
                <h2>Registro de bienes</h2>
                {register.lockedUntil && <p>Hay ejercicios cerrados hasta el {formatIsoDate(register.lockedUntil)}: en los bienes anteriores sólo se cambian el rubro, la descripción, las facturas, el tope de los autos o una baja posterior.</p>}
                {canEdit && !form && <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => open(null, newAsset(register))}>Agregar un bien sin factura</button></div>}
                {register.assets.length === 0 ? <p>Todavía no hay bienes cargados.</p> : (
                    <>
                        {f.bar()}
                        <div style={{ overflowX: "auto" }}>
                            <table className="table table-cards">
                                <thead><tr><th>{f.head("description")}</th><th>{f.head("category")}</th><th>{f.head("acquired")}</th><th className="num">{f.head("cost", "right")}</th><th>{f.head("years")}</th><th className="num">{f.head("residual", "right")}</th><th>{f.head("status")}</th>{canEdit && <th>Acciones</th>}</tr></thead>
                                <tbody>
                                    {f.rows.length === 0 && <tr><td colSpan={canEdit ? 8 : 7}>Ninguna fila cumple los filtros.</td></tr>}
                                    {f.rows.map((a) => (
                                        <Fragment key={a.id}><tr>
                                            <td>{a.description}<br /><button type="button" className="btn btn-secondary btn-sm" aria-expanded={detail === a.id} aria-label={`Amortización y facturas de ${a.description}`} onClick={() => setDetail(detail === a.id ? null : a.id)}>{detail === a.id ? "Ocultar" : "Amortización y facturas"}</button></td>
                                            <td data-label="Rubro">{a.category}</td>
                                            <td data-label="Compra">{formatIsoDate(a.acquisitionDate)}</td>
                                            <td className="num" data-label="Costo">{pesos(a.cost)}</td>
                                            <td data-label="Vida útil">{a.usefulLifeYears === 0 ? "No se amortiza" : `${a.usefulLifeYears} años`}</td>
                                            <td className="num" data-label="Valor residual">{pesos(residual(a))}</td>
                                            <td data-label="Estado">{status(a)}{a.disposalDate && <><br /><small>{formatIsoDate(a.disposalDate)}{a.disposalPrice && `, ${pesos(a.disposalPrice)}`}</small></>}</td>
                                            {canEdit && <td><div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                                                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Editar ${a.description}`} onClick={() => open(a.id, toForm(a))}>Editar</button>
                                                {!a.disposalDate && <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Registrar la baja de ${a.description}`} onClick={() => open(a.id, { ...toForm(a), disposing: true })}>Registrar la baja</button>}
                                                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Eliminar ${a.description}`} onClick={() => { if (window.confirm(`¿Eliminar «${a.description}»? Si se vendió o se descartó, registrá la baja.`)) send(`${url}/${a.id}`, "DELETE", undefined, "Bien eliminado."); }}>Eliminar</button>
                                            </div></td>}
                                        </tr>
                                        {detail === a.id && <tr><td colSpan={canEdit ? 8 : 7}><AssetDetail asset={a} register={register} /></td></tr>}</Fragment>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
                <p><Link href={`/client/${clientId}/ganancias`}>Ver Ganancias</Link></p>
            </section>
        </>
    );
}

/** El del último ejercicio del cuadro; sin cuadro (terrenos, o comprado después), el costo. */
const residual = (a: Asset) => a.schedule.at(-1)?.residual ?? (a.disposalDate ? "0.00" : a.cost);

function PendingTable({ rows, action }: { rows: readonly AssetInvoice[]; action: ((i: AssetInvoice) => React.ReactNode) | null }) {
    return (
        <ColumnFilters rows={rows} columns={[
            { key: "date", label: "Fecha", kind: "date", text: (i) => formatIsoDate(i.date), sort: (i) => i.date }, { key: "label", label: "Comprobante", text: (i) => i.label },
            { key: "name", label: "Nombre", text: (i) => i.name }, { key: "available", label: "Sin asociar", kind: "amount", text: (i) => pesos(i.available) },
        ]}>{(f) => <>
            {f.bar()}
            <div style={{ overflowX: "auto", maxHeight: "24rem" }}>
                <table className="table table-cards">
                    <thead><tr><th>{f.head("date")}</th><th>{f.head("label")}</th><th>{f.head("name")}</th><th className="num">{f.head("available", "right")}</th>{action && <th>Acción</th>}</tr></thead>
                    <tbody>{f.rows.map((i) => <tr key={i.id}><td>{formatIsoDate(i.date)}</td><td data-label="Comprobante">{i.label}</td><td data-label="Nombre">{i.name}</td><td className="num" data-label="Sin asociar">{pesos(i.available)}</td>{action && <td>{action(i)}</td>}</tr>)}</tbody>
                </table>
            </div>
        </>}</ColumnFilters>
    );
}

/** Facturas del bien y su amortización ejercicio por ejercicio. */
function AssetDetail({ asset, register }: { asset: Asset; register: AssetRegister }) {
    const nameOf = (id: string) => { const i = register.invoices.find((x) => x.id === id); return i ? `${i.label} de ${i.name || "sin nombre"}, del ${formatIsoDate(i.date)}` : "Factura"; };
    return (
            <div className="stack">
                {asset.invoices.length > 0 ? <ul>{asset.invoices.map((i) => <li key={`${i.kind}${i.invoiceId}`}>{i.kind === "SALE" ? "Venta" : "Compra"}: {nameOf(i.invoiceId)}, {pesos(i.amount)}</li>)}</ul> : <p>Sin facturas asociadas.</p>}
                {asset.saleResult && <p>Resultado contable de la venta: {Number(asset.saleResult) < 0 ? "pérdida" : "ganancia"} de {pesos(asset.saleResult.replace("-", ""))}. El impositivo está en Ganancias.</p>}
                {asset.carCap !== null && <p>{asset.carCap ? "En Ganancias lleva el tope de los automóviles." : "En Ganancias no lleva el tope de los automóviles."}</p>}
                {asset.schedule.length > 0 && (
                    <div style={{ overflowX: "auto" }}>
                        <table className="table table-cards" aria-label={`Amortización de ${asset.description}`}>
                            <thead><tr><th>Ejercicio</th><th className="num">Amortización</th><th className="num">Acumulada</th><th className="num">Valor residual</th><th className="num">Amortización ajustada</th><th className="num">Residual ajustado</th><th className="num">En Ganancias</th></tr></thead>
                            <tbody>{asset.schedule.map((r) => <tr key={r.close}><td>Cierre {formatIsoDate(r.close)}</td><td className="num" data-label="Amortización">{pesos(r.depreciation)}</td><td className="num" data-label="Acumulada">{pesos(r.accumulated)}</td><td className="num" data-label="Valor residual">{pesos(r.residual)}</td><td className="num" data-label="Amortización ajustada">{r.adjusted ? pesos(r.adjusted.depreciation) : "Falta índice"}</td><td className="num" data-label="Residual ajustado">{r.adjusted ? pesos(r.adjusted.residual) : "Falta índice"}</td><td className="num" data-label="En Ganancias">{r.tax ? pesos(r.tax) : "Falta índice"}</td></tr>)}</tbody>
                        </table>
                    </div>
                )}
            </div>
    );
}
