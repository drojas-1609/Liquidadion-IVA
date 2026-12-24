"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney, parseAmountInput } from "@/lib/format";
import type { IncomeTaxSummary } from "@/lib/income-tax/summary";
import { ADJUSTMENT_LABEL, CATEGORIES, CATEGORY_LABEL, isCashBasis, NONE, type AdjustmentReason, type Category, type YearData } from "@/lib/income-tax/types";

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const pesos = (v: string) => `$ ${formatMoney(v)}`;
const monthList = (ms: number[]) => ms.map((m) => MONTHS[m - 1]).join(", ");

function CategorySelect({ value, onChange, label, disabled, empty, notDeductible }: { value: Category | 0 | null; onChange: (v: Category | 0 | null) => void; label: string; disabled: boolean; empty: string; notDeductible?: boolean }) {
    return (
        <select aria-label={label} disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : (Number(e.target.value) as Category | 0))}>
            <option value="">{empty}</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            {notDeductible && <option value={0}>No computable</option>}
        </select>
    );
}

type Supplier = IncomeTaxSummary["suppliers"][number];

export function IncomeTaxForm({ clientId, year, canEdit, descriptions, data, version, copiedFromPrior, summary }: {
    clientId: string; year: number; canEdit: boolean; descriptions: Record<string, string>; data: YearData; version: string | null; copiedFromPrior: boolean; summary: IncomeTaxSummary;
}) {
    const router = useRouter();
    const [initial] = useState(() => ({ ...data, adjustments: data.adjustments.map((a) => ({ ...a, amount: formatMoney(a.amount) })) }));
    const [draft, setDraft] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const change = (patch: Partial<YearData>) => setDraft((d) => ({ ...d, ...patch }));
    const setAdjustment = (i: number, patch: Partial<YearData["adjustments"][number]>) => change({ adjustments: draft.adjustments.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    const assign = <T,>(map: Record<string, T>, key: string, v: T | null) => { const next = { ...map }; if (v === null) delete next[key]; else next[key] = v; return next; };
    const target = (s: Supplier) => { const c = draft.suppliers[s.key]; return c === 0 ? "No computable" : c ? CATEGORY_LABEL[c] : "General"; };
    const f = useColumnFilters(summary.suppliers, [
        { key: "name", label: "Proveedor", text: (s) => `${s.name} ${s.key.split("|")[1] ?? ""}` },
        { key: "amount", label: "Gasto del año", kind: "amount", text: (s) => pesos(s.amount) },
        { key: "target", label: "Categoría", kind: "options", text: target },
    ]);

    async function save() {
        setBusy(true); setError(null);
        try {
            const adjustments = draft.adjustments.map((a) => ({ ...a, amount: parseAmountInput(a.amount).toFixed(2) }));
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/income-tax`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year, version, data: { ...draft, adjustments } }) });
            if (!res.ok) { setError((await res.json().catch(() => null))?.error?.message ?? "No se pudo guardar."); return; }
            router.refresh();
        } catch { setError("No hubo conexión. Lo que cargaste sigue en pantalla: probá de nuevo."); } finally { setBusy(false); }
    }

    const s = summary;
    const alerts = [
        s.monthsWithoutSales.length > 0 && `Sin ventas cargadas en ${monthList(s.monthsWithoutSales)}. Si hubo, importalas antes de usar el total.`,
        s.monthsWithoutPurchases.length > 0 && `Sin compras cargadas en ${monthList(s.monthsWithoutPurchases)}.`,
        Number(s.incomePending) !== 0 && `Falta asignar categoría a ${pesos(s.incomePending)} de ingresos.`,
        Number(s.expensePending) !== 0 && `Falta asignar categoría a ${pesos(s.expensePending)} de gastos.`,
        Number(s.capitalGoods) !== 0 && `Hay ${pesos(s.capitalGoods)} en compras de bienes de uso. No se suman como gasto: cargá la amortización del año como ajuste.`,
        Number(s.proratedVat) !== 0 && `Hay ${pesos(s.proratedVat)} de IVA de compras con prorrateo. La parte que no se computó en IVA es gasto: cargala como ajuste.`,
        s.categories.some((c) => isCashBasis(c.category)) && "La segunda y la cuarta categoría van por lo cobrado y lo pagado. La app usa la fecha de la factura: ajustá lo que se cobró o pagó en otro año.",
    ].filter((a): a is string => typeof a === "string");

    return (
        <>
            {copiedFromPrior && <p role="status">Las categorías vienen de {year - 1}. Revisalas y guardá para confirmarlas en {year}.</p>}
            <section className="card stack">
                <h2>Resultado por categoría</h2>
                {s.categories.length === 0 ? <p>Todavía no hay importes con categoría. Asignala abajo a cada actividad.</p> : (
                    <div style={{ overflowX: "auto" }}>
                        <table className="table table-cards">
                            <thead><tr><th>Categoría</th><th className="num">Ingresos</th><th className="num">Ajustes</th><th className="num">Gastos</th><th className="num">Ajustes</th><th className="num">Resultado</th></tr></thead>
                            <tbody>{s.categories.map((c) => (
                                <tr key={c.category}>
                                    <td><strong>{CATEGORY_LABEL[c.category]}</strong></td>
                                    <td className="num" data-label="Ingresos">{pesos(c.income)}</td><td className="num" data-label="Ajustes">{pesos(c.incomeAdjustments)}</td>
                                    <td className="num" data-label="Gastos">{pesos(c.expense)}</td><td className="num" data-label="Ajustes">{pesos(c.expenseAdjustments)}</td>
                                    <td className="num" data-label="Resultado"><strong>{pesos(c.net)}</strong></td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                )}
                {Number(s.notDeductible) !== 0 && <p>No computable: {pesos(s.notDeductible)}.</p>}
                {alerts.length > 0 && <ul>{alerts.map((a) => <li key={a}>{a}</li>)}</ul>}
            </section>

            <section className="card stack">
                <h2>Ingresos por actividad</h2>
                <p>Si una profesión se complementa con una explotación comercial, todo va a la tercera categoría (art. 53 de la ley).</p>
                {s.activities.length === 0 ? <p>No hay ventas de {year}.</p> : (
                    <div style={{ overflowX: "auto" }}>
                        <table className="table table-cards">
                            <thead><tr><th>Actividad</th><th className="num">Ingresos del año</th><th>Categoría</th></tr></thead>
                            <tbody>{s.activities.map((a) => {
                                const name = a.code === NONE ? "Ventas sin actividad" : `${a.code} · ${descriptions[a.code] ?? "no figura en la ficha"}`;
                                return (
                                    <tr key={a.code}>
                                        <td>{name}</td><td className="num" data-label="Ingresos">{pesos(a.amount)}</td>
                                        <td data-label="Categoría"><CategorySelect label={`Categoría de ${name}`} disabled={!canEdit} empty="Elegir" value={draft.activities[a.code] ?? null} onChange={(v) => change({ activities: assign(draft.activities, a.code, v as Category | null) })} /></td>
                                    </tr>
                                );
                            })}</tbody>
                        </table>
                    </div>
                )}
            </section>

            <section className="card stack">
                <h2>Gastos por proveedor</h2>
                <label className="field">
                    <span>Categoría general de los gastos</span>
                    <CategorySelect label="Categoría general de los gastos" disabled={!canEdit} empty={draft.defaultExpense === null && s.defaultExpense ? `Automática (${CATEGORY_LABEL[s.defaultExpense]})` : "Elegir"} value={draft.defaultExpense} onChange={(v) => change({ defaultExpense: v as Category | null })} />
                </label>
                <p>Cambiá sólo los proveedores que van a otra categoría o que son gastos personales (no computables).</p>
                {f.bar()}
                <div style={{ overflowX: "auto", maxHeight: "32rem" }}>
                    <table className="table table-cards">
                        <thead><tr><th>{f.head("name")}</th><th className="num">{f.head("amount", "right")}</th><th>{f.head("target")}</th></tr></thead>
                        <tbody>
                            {f.rows.length === 0 && <tr><td colSpan={3}>{s.suppliers.length === 0 ? `No hay compras de ${year}.` : "Ninguna fila cumple los filtros."}</td></tr>}
                            {f.rows.map((p) => (
                                <tr key={p.key}>
                                    <td>{p.name || p.key.split("|")[1]}</td><td className="num" data-label="Gasto">{pesos(p.amount)}</td>
                                    <td data-label="Categoría"><CategorySelect label={`Categoría de ${p.name || p.key}`} disabled={!canEdit} empty="General" notDeductible value={draft.suppliers[p.key] ?? null} onChange={(v) => change({ suppliers: assign(draft.suppliers, p.key, v) })} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            <section className="card stack">
                <h2>Ajustes</h2>
                {draft.adjustments.length === 0 && <p>Sin ajustes.</p>}
                {draft.adjustments.map((a, i) => (
                    <fieldset key={i} disabled={!canEdit} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                        <legend>Ajuste {i + 1}</legend>
                        <label className="field"><span>Sobre</span><select value={a.side} onChange={(e) => setAdjustment(i, { side: e.target.value as "INCOME" | "EXPENSE", ...(a.reason === "AMORTIZATION" ? { reason: "UNBILLED" } : {}) })}><option value="INCOME">Ingresos</option><option value="EXPENSE">Gastos</option></select></label>
                        <label className="field"><span>Categoría</span><select value={a.category} onChange={(e) => setAdjustment(i, { category: Number(e.target.value) as Category })}>{CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</select></label>
                        <label className="field"><span>Motivo</span><select value={a.reason} onChange={(e) => setAdjustment(i, { reason: e.target.value as AdjustmentReason })}>{Object.entries(ADJUSTMENT_LABEL).filter(([k]) => k !== "AMORTIZATION" || a.side === "EXPENSE").map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                        <label className="field"><span>Importe</span><input inputMode="decimal" value={a.amount} onChange={(e) => setAdjustment(i, { amount: e.target.value })} /></label>
                        <label className="field"><span>Nota</span><input maxLength={300} value={a.note} onChange={(e) => setAdjustment(i, { note: e.target.value })} /></label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: draft.adjustments.filter((_, j) => j !== i) })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: [...draft.adjustments, { side: "INCOME", category: s.categories[0]?.category ?? 4, reason: "PRIOR_YEAR", amount: "", note: "" }] })}>Agregar ajuste</button></div>}
            </section>

            {canEdit && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center" }}>
                    <button type="button" className="btn btn-primary" disabled={busy || (!dirty && !copiedFromPrior)} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar y recalcular"}</button>
                    {dirty && <span role="status">Hay cambios sin guardar: el resultado se actualiza al guardar.</span>}
                </div>
            )}
            {error && <p role="alert">{error}</p>}
        </>
    );
}
