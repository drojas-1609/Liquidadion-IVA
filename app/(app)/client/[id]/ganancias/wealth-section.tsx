"use client";

import { formatMoney } from "@/lib/format";
import type { SettledWealth } from "@/lib/income-tax/wealth";
import { ASSET_KINDS, CONCEPTS, DEBT_KINDS, isDebt, type WealthConcept, type WealthItem, type WealthKind, type YearWealth } from "@/lib/income-tax/wealth-types";

const pesos = (v: string) => `$ ${formatMoney(v)}`;
const row = { display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" } as const;

/** Bienes, deudas y monto consumido. drawings: retiros del ajuste por inflación; null si no corresponde. */
export function WealthSection({ year, simplified, value, result, disabled, dirty, drawings, onChange }: { year: number; simplified: boolean; value: YearWealth; result: SettledWealth & { carried: WealthItem[] }; disabled: boolean; dirty: boolean; drawings: { monthly: boolean; current: string; set: (v: string) => void } | null; onChange: (next: YearWealth) => void }) {
    const setItem = (i: number, patch: Partial<WealthItem>) => onChange({ ...value, items: value.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
    const setConcept = (i: number, patch: Partial<WealthConcept>) => onChange({ ...value, concepts: value.concepts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
    const addItem = (kind: WealthKind) => onChange({ ...value, items: [...value.items, { kind, name: "", opening: "", closing: "" }] });
    const total = (column: 1 | 2) => String(result.rows.filter((r) => r.column === column).reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100);
    const consumed = result.consumed, usable = drawings && consumed !== null && Number(consumed) > 0 && drawings.current !== formatMoney(consumed);
    const group = (debt: boolean) => value.items.map((item, i) => ({ item, i })).filter(({ item }) => isDebt(item.kind) === debt).map(({ item, i }, n) => (
        <fieldset key={i} disabled={disabled} style={row}>
            <legend>{debt ? "Deuda" : "Bien"} {n + 1}</legend>
            <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Tipo</span><select style={{ maxWidth: "100%" }} value={item.kind} onChange={(e) => setItem(i, { kind: e.target.value as WealthKind })}>{Object.entries(debt ? DEBT_KINDS : ASSET_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span>Detalle</span><input maxLength={300} value={item.name} onChange={(e) => setItem(i, { name: e.target.value })} /></label>
            <label className="field"><span>Al 31/12/{year - 1}</span><input inputMode="decimal" placeholder="Falta" value={item.opening} onChange={(e) => setItem(i, { opening: e.target.value })} /></label>
            <label className="field"><span>Al 31/12/{year}</span><input inputMode="decimal" placeholder="Falta" value={item.closing} onChange={(e) => setItem(i, { closing: e.target.value })} /></label>
            {item.closing === "" && item.opening !== "" && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setItem(i, { closing: item.opening })}>Cierre igual al inicio</button>}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })}>Quitar</button>
        </fieldset>
    ));
    return (
        <section className="card stack">
            <h2>Patrimonio y monto consumido</h2>
            <p>{simplified ? "La declaración simplificada no lo pide: sirve como control interno y es optativo." : "El régimen general pide el patrimonio al inicio y al cierre y el monto consumido, que sale por diferencia."}</p>
            {result.rows.length > 0 && (
                <>
                    <p><strong>Monto consumido: {pesos(consumed!)}</strong>, según lo último guardado. Incluye los impuestos pagados, los gastos personales y lo que se pagó y no se dedujo.</p>
                    <div style={{ overflowX: "auto" }}>
                        <table className="table table-cards" aria-label="Justificación patrimonial">
                            <thead><tr><th>Concepto</th><th className="num">Columna I</th><th className="num">Columna II</th></tr></thead>
                            <tbody>
                                {result.rows.map((r) => <tr key={r.label}><td>{r.label}{r.note && <><br /><small>{r.note}</small></>}</td>{([1, 2] as const).map((c) => <td key={c} className="num" data-label={c === 1 ? "Columna I" : "Columna II"}>{r.column === c ? pesos(r.amount) : "—"}</td>)}</tr>)}
                                <tr><td><strong>Totales</strong></td>{([1, 2] as const).map((c) => <td key={c} className="num" data-label={c === 1 ? "Columna I" : "Columna II"}><strong>{pesos(total(c))}</strong></td>)}</tr>
                            </tbody>
                        </table>
                    </div>
                </>
            )}
            {result.notes.length > 0 && <ul>{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            {usable && !disabled && (drawings.monthly ? <p>Para usarlo como retiros en el ajuste por inflación, quitá primero los retiros cargados mes por mes.</p> : (
                <div className="stack">
                    <p>La empresa tiene ajuste por inflación. Si vive sólo de ella, el consumo son sus retiros. Si tiene otros ingresos, después corregí el importe.</p>
                    <div><button type="button" className="btn btn-secondary btn-sm" disabled={dirty} onClick={() => drawings.set(formatMoney(consumed!))}>Usar el monto consumido como retiros</button>{dirty && <small> Guardá primero los cambios.</small>}</div>
                </div>
            ))}
            <h3>Bienes</h3>
            <p>A valor de compra, sin actualizar ni restar amortizaciones, también los de la empresa. Si lo compró este año, el inicio es 0; si ya no lo tiene, el cierre es 0.</p>
            {value.items.length === 0 && result.carried.length > 0 && !disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...value, items: result.carried.map((x) => ({ ...x, opening: x.opening === "" ? "" : formatMoney(x.opening) })) })}>Traer los bienes y deudas del cierre de {year - 1}</button></div>}
            {group(false)}
            {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => addItem("BANK")}>Agregar bien</button></div>}
            <h3>Deudas</h3>
            {group(true)}
            {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => addItem("DEBT")}>Agregar deuda</button></div>}
            <h3>Otros conceptos</h3>
            <p>Sólo lo que no está en el resto de la pantalla. Las amortizaciones cargadas en «Ajustes», el ajuste por inflación y la venta de bienes de uso ya se tienen en cuenta.</p>
            {value.concepts.map((c, i) => (
                <fieldset key={i} disabled={disabled} style={row}>
                    <legend>Concepto {i + 1}</legend>
                    <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Tipo</span><select style={{ maxWidth: "100%" }} value={c.kind} onChange={(e) => setConcept(i, { kind: e.target.value as WealthConcept["kind"] })}>{Object.entries(CONCEPTS).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></label>
                    <label className="field"><span>Importe</span><input inputMode="decimal" placeholder="0,00" value={c.amount} onChange={(e) => setConcept(i, { amount: e.target.value })} /></label>
                    <label className="field"><span>Detalle</span><input maxLength={300} value={c.note} onChange={(e) => setConcept(i, { note: e.target.value })} /></label>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...value, concepts: value.concepts.filter((_, j) => j !== i) })}>Quitar</button>
                </fieldset>
            ))}
            {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...value, concepts: [...value.concepts, { kind: "INHERITANCE", amount: "", note: "" }] })}>Agregar concepto</button></div>}
        </section>
    );
}
