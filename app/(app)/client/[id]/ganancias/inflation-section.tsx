"use client";

import { formatMoney, parseAmountInput } from "@/lib/format";
import { MOVEMENT, type Movement, type MovementKind } from "@/lib/income-tax/company-types";
import type { PersonInflation } from "@/lib/income-tax/inflation";
import { OPENING_ASSETS, OPENING_LIABILITIES, PERSON_MOVEMENTS, type YearInflation } from "@/lib/income-tax/types";
import { AmountFields } from "./amount-fields";

const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const monthName = (m: string) => MONTHS[Number(m.slice(5)) - 1];
const pesos = (v: string) => `$ ${formatMoney(v)}`;
const signed = (v: string) => (Number(v) < 0 ? `resta ${pesos(v.replace("-", ""))}` : `suma ${pesos(v)}`);
type Suggested = Pick<Movement, "month" | "note" | "amount">;

/** Ajuste por inflación impositivo de la empresa unipersonal (arts. 105 a 108). */
export function InflationSection({ year, value, result, disabled, onChange }: { year: number; value: YearInflation; result: PersonInflation & { purchases: Suggested[] }; disabled: boolean; onChange: (next: YearInflation) => void }) {
    if (!result.loaded && (!result.business || result.applies === false)) return null;
    const change = (patch: Partial<YearInflation>) => onChange({ ...value, ...patch });
    const setMovement = (i: number, patch: Partial<Movement>) => change({ movements: value.movements.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
    const add = (m: Movement) => change({ movements: [...value.movements, m] });
    const missing = result.purchases.filter((p) => !value.movements.some((m) => m.kind === "PURCHASE" && m.month === p.month && m.note === p.note && parseAmountInput(m.amount)?.toFixed(2) === p.amount));
    const opening = (k: string, v: string) => change({ opening: { ...value.opening, [k]: v } });
    const { VAT, ...assets } = OPENING_ASSETS;
    return (
        <section className="card stack">
            <h2>Ajuste por inflación de la empresa</h2>
            {result.split ? <p>En {year} cambió de régimen: la app no calcula el ajuste, porque la norma no dice cómo hacerlo en un año partido. Si corresponde, cargalo en «Ajustes» y, para el patrimonio, en «Otros conceptos». Lo cargado acá no se computa.</p> : !result.business ? <p>Sólo alcanza a la tercera categoría. No hay ninguna actividad asignada a esa categoría: lo cargado acá no se computa.</p>
                : result.applies === null ? <p>Todavía no se puede calcular: falta un índice. Podés cargar los datos ahora.</p>
                    : !result.applies ? <p>No corresponde: el índice acumuló {result.accumulated?.replace(".", ",")} % en 36 meses y la ley pide más del 100 %. Lo cargado acá no se computa.</p>
                        : <p>Corresponde: el índice acumuló {result.accumulated?.replace(".", ",")} % en 36 meses. El estático {signed(result.fixed)} y el dinámico {signed(result.dynamic)}, según lo último guardado. No lo repitas en «Ajustes».</p>}
            {result.notes.length > 0 && result.applies && !result.split && <ul>{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            <h3>Lo que la empresa tenía al 31/12/{year - 1}</h3>
            <p>No cargues rodados, inmuebles, máquinas, acciones ni inversiones en el exterior. Tampoco anticipos, retenciones ni saldos a favor de Ganancias: la ley los deja afuera.</p>
            <AmountFields labels={assets} values={value.opening} disabled={disabled} onChange={opening} />
            <AmountFields labels={{ VAT }} values={value.opening} disabled={disabled} onChange={opening} />
            <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="checkbox" disabled={disabled} style={{ flexShrink: 0 }} checked={value.vatComputed} onChange={(e) => change({ vatComputed: e.target.checked })} /><span>Computar el saldo de IVA a favor. La ley no lo nombra: sin marcar, queda afuera.</span></label>
            {Number(result.startValue) !== 0 && <p>Se suman solos {pesos(result.startValue)}: el valor al inicio de los bienes de uso vendidos en el año.</p>}
            <h3>Lo que la empresa debía al 31/12/{year - 1}</h3>
            <AmountFields labels={OPENING_LIABILITIES} values={value.opening} disabled={disabled} onChange={opening} />
            <h3>Movimientos de {year}</h3>
            <p>Si sabés en qué mes fue cada retiro, cargalos como movimientos y dejá el total vacío, así no se cuentan dos veces.</p>
            <AmountFields labels={{ drawings: "Retiros del titular en todo el año, en 12 partes iguales" }} values={{ drawings: value.drawings }} disabled={disabled} onChange={(_, v) => change({ drawings: v })} />
            {missing.length > 0 && (
                <>
                    <p>Compras de bienes de uso cargadas en la app. Agregá las de la empresa que siguen en su poder al cierre:</p>
                    <ul>{missing.map((p) => <li key={`${p.month}${p.note}${p.amount}`}>{monthName(p.month)} · {p.note || "Sin proveedor"}: {pesos(p.amount)}{" "}{!disabled && <button type="button" className="btn btn-secondary btn-sm" onClick={() => add({ kind: "PURCHASE", ...p, amount: formatMoney(p.amount) })}>Agregar</button>}</li>)}</ul>
                </>
            )}
            {value.movements.map((m, i) => (
                <fieldset key={i} disabled={disabled} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                    <legend>Movimiento {i + 1}</legend>
                    <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Tipo</span><select style={{ maxWidth: "100%" }} value={m.kind} onChange={(e) => setMovement(i, { kind: e.target.value as MovementKind })}>{PERSON_MOVEMENTS.map((k) => <option key={k} value={k}>{MOVEMENT[k].label}</option>)}</select></label>
                    <label className="field"><span>Mes</span><select value={m.month} onChange={(e) => setMovement(i, { month: e.target.value })}>{MONTHS.map((name, n) => <option key={name} value={`${year}-${String(n + 1).padStart(2, "0")}`}>{name}</option>)}</select></label>
                    <label className="field"><span>Importe</span><input inputMode="decimal" placeholder="0,00" value={m.amount} onChange={(e) => setMovement(i, { amount: e.target.value })} /></label>
                    <label className="field"><span>Detalle</span><input maxLength={300} value={m.note} onChange={(e) => setMovement(i, { note: e.target.value })} /></label>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ movements: value.movements.filter((_, j) => j !== i) })}>Quitar</button>
                </fieldset>
            ))}
            {!disabled && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => add({ kind: "WITHDRAWAL", month: `${year}-12`, amount: "", note: "" })}>Agregar movimiento</button></div>}
        </section>
    );
}
