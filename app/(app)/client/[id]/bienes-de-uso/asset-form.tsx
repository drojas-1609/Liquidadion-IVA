"use client";

import { useState } from "react";
import type { AssetInvoice } from "@/lib/eecc/asset-invoices";
import { ASSET_CATEGORIES, suggestAccounts } from "@/lib/eecc/asset-categories";
import type { AssetRegister } from "@/lib/eecc/fixed-assets-service";
import { formatIsoDate, formatMoney, parseAmountInput } from "@/lib/format";
import { looksLikeCar } from "@/lib/income-tax/company-types";

type Kind = "PURCHASE" | "SALE";
interface Linked { invoiceId: string; kind: Kind; amount: string }
export interface AssetFormValues {
    annex: "I" | "II"; category: string; description: string; acquisitionDate: string; cost: string; usefulLifeYears: string;
    assetAccountId: string; accumulatedAccountId: string; expenseAccountId: string;
    disposing: boolean; disposalDate: string; disposalAccountId: string; disposalPrice: string; carCap: boolean | null; invoices: Linked[];
}
type Asset = AssetRegister["assets"][number];
const shown = (v: string | null) => (v ? formatMoney(v) : "");
/** Un texto inválido viaja tal cual para que el servidor lo rechace. */
const amount = (v: string) => (v.trim() === "" ? "" : parseAmountInput(v) ? parseAmountInput(v).toFixed(2) : /^[\s0.,]+$/.test(v) ? "0.00" : v);
/** Suma o resta en centavos, para no arrastrar decimales. */
const plus = (a: string, b: number) => formatMoney(((Math.round(parseAmountInput(a) * 100) + Math.round(b * 100)) / 100).toFixed(2));

export const newAsset = (register: AssetRegister, invoice?: AssetInvoice): AssetFormValues => ({
    annex: "I", category: "", description: "", acquisitionDate: invoice?.date ?? "", cost: shown(invoice?.available ?? null), usefulLifeYears: "",
    ...suggestAccounts("", register.accounts), disposing: false, disposalDate: "", disposalPrice: "", carCap: null,
    invoices: invoice ? [{ invoiceId: invoice.id, kind: "PURCHASE", amount: shown(invoice.available) }] : [],
});
export const toForm = (a: Asset): AssetFormValues => ({
    annex: a.annex, category: a.category, description: a.description, acquisitionDate: a.acquisitionDate, cost: shown(a.cost), usefulLifeYears: String(a.usefulLifeYears),
    assetAccountId: a.assetAccountId, accumulatedAccountId: a.accumulatedAccountId ?? "", expenseAccountId: a.expenseAccountId ?? "",
    disposing: a.disposalDate !== null, disposalDate: a.disposalDate ?? "", disposalAccountId: a.disposalAccountId ?? "", disposalPrice: shown(a.disposalPrice), carCap: a.carCap,
    invoices: a.invoices.map((i) => ({ ...i, amount: shown(i.amount) })),
});
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))", gap: "0.75rem", alignItems: "end" } as const;

export function AssetForm({ clientId, register, editing, initial, busy, onCancel, onSave }: { clientId: string; register: AssetRegister; editing: string | null; initial: AssetFormValues; busy: boolean; onCancel: () => void; onSave: (body: unknown) => void }) {
    const [v, setV] = useState(initial);
    const [known, setKnown] = useState<AssetInvoice[]>([...register.invoices, ...register.pending.purchases, ...register.pending.sales]);
    const set = (patch: Partial<AssetFormValues>) => setV((p) => ({ ...p, ...patch }));
    const setCategory = (category: string) => {
        const life = ASSET_CATEGORIES[category], found = suggestAccounts(category, register.accounts);
        // Un rubro conocido propone la vida útil y las cuentas; en un bien ya guardado no se pisan.
        set({ category, ...(!editing && life !== undefined && { usefulLifeYears: String(life), assetAccountId: found.assetAccountId, accumulatedAccountId: found.accumulatedAccountId }) });
    };
    // El costo y el precio acompañan a sus facturas; lo que no tiene factura se escribe encima.
    const field = (kind: Kind) => (kind === "PURCHASE" ? "cost" : "disposalPrice");
    const link = (i: AssetInvoice, kind: Kind) => setV((p) => ({ ...p, [field(kind)]: plus(p[field(kind)], Number(i.available)), invoices: [...p.invoices, { invoiceId: i.id, kind, amount: shown(i.available) }],
        ...(kind === "SALE" ? !p.disposalDate && { disposalDate: i.date } : !p.acquisitionDate && { acquisitionDate: i.date }) }));
    const change = (l: Linked, next: string | null) => setV((p) => ({ ...p, [field(l.kind)]: plus(p[field(l.kind)], (next === null ? 0 : parseAmountInput(next)) - parseAmountInput(l.amount)), invoices: p.invoices.flatMap((x) => (x !== l ? [x] : next === null ? [] : [{ ...x, amount: next }])) }));
    const accounts = (k: "assetAccountId" | "accumulatedAccountId" | "expenseAccountId" | "disposalAccountId", label: string, empty = "Elegí una cuenta") => (
        <label className="field"><span>{label}</span><select value={v[k]} disabled={busy} onChange={(e) => set({ [k]: e.target.value })}><option value="">{empty}</option>{register.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
    );
    const invoices = (kind: Kind) => (
        <Invoices kind={kind} clientId={clientId} busy={busy} linked={v.invoices.filter((l) => l.kind === kind)} known={known} first={kind === "SALE" ? register.pending.sales : []}
            onFound={(found) => setKnown((k) => [...k, ...found.filter((i) => !k.some((x) => x.id === i.id))])} onLink={(i) => link(i, kind)} onChange={change} />
    );
    const amortized = v.usefulLifeYears !== "0", car = v.annex === "I" && (v.carCap !== null || looksLikeCar(`${v.category} ${v.description}`));
    return (
        <section className="card" ref={(el) => { if (el && !el.dataset.seen) { el.dataset.seen = "1"; el.scrollIntoView({ block: "start" }); } }}>
            <form className="stack" onSubmit={(e) => { e.preventDefault(); const sold = v.disposing && v.disposalDate !== ""; onSave({ ...v, cost: amount(v.cost), disposalDate: sold ? v.disposalDate : "", disposalAccountId: sold ? v.disposalAccountId : "", disposalPrice: sold ? amount(v.disposalPrice) : "", carCap: car ? v.carCap : null, invoices: v.invoices.filter((l) => sold || l.kind === "PURCHASE").map((l) => ({ ...l, amount: amount(l.amount) })) }); }}>
                <h2>{editing ? `Editar: ${initial.description}` : "Dar de alta un bien"}</h2>
                <div style={grid}>
                    <label className="field"><span>Descripción</span><input required maxLength={200} value={v.description} disabled={busy} onChange={(e) => set({ description: e.target.value })} /></label>
                    <label className="field"><span>Rubro</span><input required maxLength={80} list="rubros-bienes" placeholder="Elegí uno o escribí otro" value={v.category} disabled={busy} onChange={(e) => setCategory(e.target.value)} /><datalist id="rubros-bienes">{Object.keys(ASSET_CATEGORIES).map((c) => <option key={c} value={c} />)}</datalist></label>
                    <label className="field"><span>Fecha de compra</span><input required type="date" value={v.acquisitionDate} disabled={busy} onChange={(e) => set({ acquisitionDate: e.target.value })} /></label>
                    <label className="field"><span>Vida útil en años (0: no se amortiza)</span><input required type="number" min={0} max={100} value={v.usefulLifeYears} disabled={busy} onChange={(e) => set({ usefulLifeYears: e.target.value })} /></label>
                    {car && <label className="field"><span>¿Lleva el tope de los autos en Ganancias?</span><select value={v.carCap === null ? "" : v.carCap ? "si" : "no"} disabled={busy} onChange={(e) => set({ carCap: e.target.value === "" ? null : e.target.value === "si" })}><option value="">Sin indicar</option><option value="si">Sí, es un auto</option><option value="no">No: carga, taxi, remis o alquiler</option></select></label>}
                </div>
                <h3>Facturas de la compra</h3>
                <p>Sumá también las del flete, el patentamiento o la instalación: son parte del costo y no van como gasto del año.</p>
                {invoices("PURCHASE")}
                <div style={grid}><label className="field"><span>Costo total sin IVA computable</span><input required inputMode="decimal" placeholder="0,00" value={v.cost} disabled={busy} onChange={(e) => set({ cost: e.target.value })} /></label></div>
                <h3>Cuentas contables</h3>
                <div style={grid}>
                    <label className="field"><span>Anexo</span><select value={v.annex} disabled={busy} onChange={(e) => set({ annex: e.target.value as "I" | "II" })}><option value="I">I. Bienes de uso</option><option value="II">II. Activos intangibles</option></select></label>
                    {accounts("assetAccountId", "Cuenta del bien")}
                    {amortized && accounts("accumulatedAccountId", "Amortización acumulada")}
                    {amortized && accounts("expenseAccountId", "Amortización del ejercicio")}
                </div>
                <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="checkbox" style={{ flexShrink: 0 }} checked={v.disposing} disabled={busy} onChange={(e) => set({ disposing: e.target.checked })} /><span>Se vendió o se dio de baja</span></label>
                {v.disposing && (
                    <>
                        <p>Si se rompió, se perdió o lo robaron, cargá sólo la fecha.</p>
                        {invoices("SALE")}
                        <div style={grid}>
                            <label className="field"><span>Fecha de baja</span><input required type="date" value={v.disposalDate} disabled={busy} onChange={(e) => set({ disposalDate: e.target.value })} /></label>
                            <label className="field"><span>Precio de venta sin IVA</span><input inputMode="decimal" placeholder="Vacío si no se vendió" value={v.disposalPrice} disabled={busy} onChange={(e) => set({ disposalPrice: e.target.value })} /></label>
                            {accounts("disposalAccountId", "Cuenta del resultado de la baja", "Ya está contabilizada")}
                        </div>
                    </>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                    <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Guardando…" : editing ? "Guardar" : "Dar de alta"}</button>
                    <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>Cancelar</button>
                </div>
            </form>
        </section>
    );
}

/** Facturas asociadas y buscador. first: las que se ofrecen sin buscar. */
function Invoices({ kind, clientId, busy, linked, known, first, onFound, onLink, onChange }: { kind: Kind; clientId: string; busy: boolean; linked: Linked[]; known: readonly AssetInvoice[]; first: readonly AssetInvoice[]; onFound: (found: AssetInvoice[]) => void; onLink: (i: AssetInvoice) => void; onChange: (l: Linked, next: string | null) => void }) {
    const [q, setQ] = useState(""), [results, setResults] = useState<AssetInvoice[] | null>(null), [note, setNote] = useState("");
    const search = async () => {
        setNote("Buscando…");
        try {
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/fixed-assets/invoices?${new URLSearchParams({ kind, q })}`);
            if (!res.ok) throw new Error();
            const { invoices } = (await res.json()) as { invoices: AssetInvoice[] };
            onFound(invoices); setResults(invoices); setNote(invoices.length === 0 ? "No hay facturas con importe libre que coincidan." : "");
        } catch { setNote("No se pudo buscar. Probá de nuevo."); }
    };
    const options = (results ?? first).filter((i) => !linked.some((l) => l.invoiceId === i.id));
    const text = (i: AssetInvoice | undefined) => (i ? `${i.label}, ${i.name || "sin nombre"}, ${formatIsoDate(i.date)}` : "Factura");
    const what = kind === "SALE" ? "venta" : "compra";
    return (
        <>
            {linked.map((l) => { const i = known.find((x) => x.id === l.invoiceId); return (
                <div key={l.invoiceId} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                    <label className="field" style={{ flex: "1 1 16rem" }}><span>{text(i)}</span><input inputMode="decimal" value={l.amount} disabled={busy} aria-label={`Importe de ${text(i)}`} onChange={(e) => onChange(l, e.target.value)} /></label>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Quitar ${text(i)}`} onClick={() => onChange(l, null)}>Quitar</button>
                </div>
            ); })}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                <label className="field" style={{ flex: "1 1 16rem" }}><span>Buscar una factura de {what}</span><input type="search" placeholder="Nombre o número" value={q} disabled={busy} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }} /></label>
                <button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Buscar factura de ${what}`} onClick={() => void search()}>Buscar</button>
            </div>
            {note && <p role="status">{note}</p>}
            {options.length > 0 && <ul style={{ maxHeight: "14rem", overflowY: "auto" }}>{options.map((i) => <li key={i.id} style={{ marginBottom: "0.5rem" }}>{text(i)}: $ {formatMoney(i.available)}{" "}<button type="button" className="btn btn-secondary btn-sm" disabled={busy} aria-label={`Asociar ${text(i)}`} onClick={() => onLink(i)}>Asociar</button></li>)}</ul>}
        </>
    );
}
