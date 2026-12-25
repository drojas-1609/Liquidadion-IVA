"use client";

import { dmy } from "@/lib/income-tax/asset-sales-types";
import { formatMoney } from "@/lib/format";
import type { IncomeTaxSummary } from "@/lib/income-tax/summary";
import { REGIME_LABEL, type YearRegime } from "@/lib/income-tax/types";

const pesos = (v: string) => `$ ${formatMoney(v)}`;

/** Régimen del cliente en el año: general, monotributo o los dos. */
export function RegimeSection({ year, value, currentMonotributo, result, transition, disabled, onChange }: { year: number; value: YearRegime; currentMonotributo: boolean; result: { transitionFrom: string | null; suggestion: Pick<YearRegime, "kind" | "from"> | null; notes: string[] }; transition: IncomeTaxSummary["transition"]; disabled: boolean; onChange: (next: YearRegime) => void }) {
    const changed = value.kind === "TO_GENERAL" || value.kind === "TO_MONOTRIBUTO", { suggestion } = result;
    return (
        <section className="card stack">
            <h2>Régimen de {year}</h2>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Régimen del año</span>
                    <select style={{ maxWidth: "100%" }} disabled={disabled} value={value.kind} onChange={(e) => { const kind = e.target.value as YearRegime["kind"]; onChange({ kind, from: kind.startsWith("TO_") ? value.from : "", priorPurchases: kind === "TO_GENERAL" && value.priorPurchases }); }}>
                        <option value="">Como hoy ({currentMonotributo ? "monotributo" : "régimen general"})</option>
                        {Object.entries(REGIME_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                </label>
                {changed && <label className="field"><span>Primer día del régimen nuevo</span><input type="date" required disabled={disabled} min={`${year}-01-01`} max={`${year}-12-31`} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>}
            </div>
            {changed && <p>{value.kind === "TO_GENERAL" ? "Si renunció, rige desde el primer día del mes siguiente. Si lo excluyeron, desde el día de la causa." : "Lo ganado hasta el último día del mes de la opción va por el régimen general."}</p>}
            {result.notes.length > 0 && <ul>{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            {suggestion && !disabled && value.kind === "" && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => onChange({ ...value, ...suggestion })}>Usar: {REGIME_LABEL[suggestion.kind as keyof typeof REGIME_LABEL]}{suggestion.from && ` desde el ${dmy(suggestion.from)}`}</button></div>}
            {value.kind === "TO_GENERAL" && year >= 2022 && (
                <>
                    <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="checkbox" disabled={disabled} style={{ flexShrink: 0 }} checked={value.priorPurchases} onChange={(e) => onChange({ ...value, priorPurchases: e.target.checked })} /><span>Deducir las compras de los 12 meses anteriores, sin IVA. Confirmo que sus ingresos no superan la mitad del tope de microempresa y que no usó antes este beneficio.</span></label>
                    {result.transitionFrom && <p>Desde el {dmy(result.transitionFrom)} hay {pesos(transition.amount)} cargados en la app, según lo último guardado, sin bienes de uso ni proveedores no computables. En «Gastos por proveedor» marcá como no computable lo que no es de la actividad.{Number(transition.withVat) !== 0 && ` Además hay ${pesos(transition.withVat)} en facturas B, que no discriminan el IVA: no se suman. Cargá su neto como ajuste.`} Si faltan compras del año anterior, importalas.</p>}
                </>
            )}
        </section>
    );
}
