"use client";

import { formatMoney } from "@/lib/format";
import type { SettledSales } from "@/lib/income-tax/asset-sales";
import type { AssetSale, Replacement } from "@/lib/income-tax/asset-sales-types";

const row = { display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" } as const;
const check = { display: "flex", gap: "0.5rem", alignItems: "center" } as const;
const pesos = (v: string) => `$ ${formatMoney(v)}`;
export interface DisposedAsset { id: string; name: string; acquired: string; cost: string; years: number; sold: string; residual: string }

/** Venta de bienes de uso y opción de reemplazo, igual para sociedades (con balance) y personas. */
export function AssetSalesSection({ sales, settled, disabled, onChange, start, end, person = false, disposed = [] }: { sales: AssetSale[]; settled: SettledSales; disabled: boolean; onChange: (sales: AssetSale[]) => void; start: string; end: string; person?: boolean; disposed?: DisposedAsset[] }) {
    const set = (i: number, patch: Partial<AssetSale>) => onChange(sales.map((s, j) => (j === i ? { ...s, ...patch } : s)));
    const setNew = (i: number, patch: Partial<Replacement>) => set(i, { replacement: { ...sales[i].replacement!, ...patch } });
    const blank: AssetSale = { id: "", name: "", acquired: "", cost: "", years: 5, sold: "", price: "", booked: "", category: 3, from: "", replace: false, replacement: null };
    const found = disposed.filter((a) => !sales.some((s) => s.id === a.id));
    return (
        <section className="card stack">
            <h2>Venta de bienes de uso</h2>
            <p>Autos, máquinas, equipos y muebles {person ? "afectados a la actividad del régimen general" : "de la empresa"}. La ganancia es el precio sin IVA menos el costo impositivo: el de compra, actualizado por IPC si es desde 2018, menos la amortización de los años usados. Los inmuebles no van acá.</p>
            {person && <p>Si el bien se usa sólo en parte para la actividad, cargá esa parte del costo y del precio. En «Ajustes», la amortización va completa: lo que baja por un reemplazo lo calcula la app.</p>}
            {!disabled && found.length > 0 && <ul>{found.map((a) => <li key={a.id}>{a.name}: dado de baja, valor residual contable {pesos(a.residual)}{" "}<button type="button" className="btn btn-secondary btn-sm" aria-label={`Cargar la venta de ${a.name}`} onClick={() => onChange([...sales, { ...blank, id: a.id, name: a.name, acquired: a.acquired, cost: formatMoney(a.cost), years: Math.min(a.years, 50), sold: a.sold }])}>Cargar la venta</button></li>)}</ul>}
            {sales.map((s, i) => {
                const result = settled.results.find((r) => r.id === s.id), r = s.replacement, origins = settled.replacements.filter((x) => x.id !== s.id);
                return (
                    <fieldset key={s.id} disabled={disabled} className="stack">
                        <legend>Venta {i + 1}</legend>
                        <div style={row}>
                            <label className="field"><span>Bien vendido</span><input maxLength={300} value={s.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
                            <label className="field"><span>Fecha de compra</span><input type="date" value={s.acquired} onChange={(e) => set(i, { acquired: e.target.value })} /></label>
                            <label className="field"><span>Costo de compra</span><input inputMode="decimal" placeholder="0,00" value={s.cost} onChange={(e) => set(i, { cost: e.target.value })} /></label>
                            <label className="field"><span>Vida útil en años</span><input type="number" min={1} max={50} value={s.years} onChange={(e) => set(i, { years: Math.trunc(Number(e.target.value)) })} /></label>
                            <label className="field"><span>Fecha de venta</span><input type="date" min={start} max={end} value={s.sold} onChange={(e) => set(i, { sold: e.target.value })} /></label>
                            <label className="field"><span>Precio de venta sin IVA</span><input inputMode="decimal" placeholder="0,00" value={s.price} onChange={(e) => set(i, { price: e.target.value })} /></label>
                            {person && <label className="field"><span>Actividad</span><select value={s.category} onChange={(e) => set(i, { category: Number(e.target.value) as 3 | 4 })}><option value={3}>Comercio o empresa</option><option value={4}>Profesión u oficio</option></select></label>}
                            <label className="field"><span>{person ? "Neto ya sumado en las ventas de la app" : "Resultado registrado en el balance"}</span><input placeholder={person ? "0,00" : "Automático"} title={person ? "Si facturaste la venta en la app" : "Vacío: precio menos valor residual contable. Con signo menos si es pérdida"} value={s.booked} onChange={(e) => set(i, { booked: e.target.value })} /></label>
                            {(origins.length > 0 || s.from) && <label className="field"><span>¿Había reemplazado a otro?</span><select value={s.from} onChange={(e) => set(i, { from: e.target.value })}><option value="">No</option>{origins.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
                        </div>
                        <label style={check}><input type="checkbox" style={{ flexShrink: 0 }} checked={s.replace} onChange={(e) => set(i, { replace: e.target.checked, replacement: null })} /><span>Opta por venta y reemplazo: compró o va a comprar otro bien mueble en el plazo de un año</span></label>
                        {s.replace && <label style={check}><input type="checkbox" style={{ flexShrink: 0 }} checked={r !== null} onChange={(e) => set(i, { replacement: e.target.checked ? { name: "", acquired: "", cost: "", years: 5, car: false } : null })} /><span>Ya compró el reemplazo</span></label>}
                        {r && (
                            <div style={row}>
                                <label className="field"><span>Bien nuevo</span><input maxLength={300} value={r.name} onChange={(e) => setNew(i, { name: e.target.value })} /></label>
                                <label className="field"><span>Fecha de compra del nuevo</span><input type="date" value={r.acquired} onChange={(e) => setNew(i, { acquired: e.target.value })} /></label>
                                <label className="field"><span>Costo del nuevo sin IVA</span><input inputMode="decimal" placeholder="0,00" value={r.cost} onChange={(e) => setNew(i, { cost: e.target.value })} /></label>
                                <label className="field"><span>Vida útil del nuevo</span><input type="number" min={1} max={50} value={r.years} onChange={(e) => setNew(i, { years: Math.trunc(Number(e.target.value)) })} /></label>
                                <label style={check}><input type="checkbox" style={{ flexShrink: 0 }} checked={r.car} onChange={(e) => setNew(i, { car: e.target.checked })} /><span>El nuevo es un auto con tope</span></label>
                            </div>
                        )}
                        {result && <p>Según lo guardado: costo impositivo {pesos(result.computable)}, {Number(result.gain) < 0 ? "pérdida" : "ganancia"} {pesos(result.gain.replace("-", ""))}.</p>}
                        <div><button type="button" className="btn btn-secondary btn-sm" aria-label={`Quitar la venta ${i + 1}`} onClick={() => onChange(sales.filter((_, j) => j !== i))}>Quitar</button></div>
                    </fieldset>
                );
            })}
            {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange([...sales, { ...blank, id: crypto.randomUUID().replaceAll("-", "") }])}>Agregar venta</button></div>}
            {(sales.length > 0 || settled.lines.length > 0) && <p>En un auto, el tope de $ 20.000 limita la amortización de cada año, pero no el costo al venderlo: la ley lo calcula con la amortización completa (arts. 62 y 88).</p>}
            {person && settled.lines.length > 0 && <><p>Sumado en «Otras rentas» de la categoría:</p><ul>{settled.lines.map((l, i) => <li key={i}>{l.label}: {pesos(l.amount)}{l.note && <><br /><small>{l.note}</small></>}</li>)}</ul></>}
            {person && settled.notes.length > 0 && <ul>{settled.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        </section>
    );
}
