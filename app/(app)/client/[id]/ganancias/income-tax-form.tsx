"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney, parseAmountInput } from "@/lib/format";
import type { IncomeTaxSummary } from "@/lib/income-tax/summary";
import type { IncomeTax } from "@/lib/income-tax/tax";
import { ADJUSTMENT_LABEL, CATEGORIES, CATEGORY_LABEL, CREDIT_LABEL, DEDUCTION_LABEL, isCashBasis, MODALITY_LABEL, NONE, RELATIVE_LABEL, type AdjustmentReason, type Category, type Modality, type Relative, type YearData } from "@/lib/income-tax/types";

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

const MODULES = { 1: "Módulo 1 · Ingresos y egresos", 2: "Módulo 2 · Rentas", 3: "Módulo 3 · Deducciones", 4: "Módulo 4 · Determinación" } as const;
const mapAmounts = <T extends object>(map: T, fn: (v: string) => string) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, fn(v as string)])) as T;
/** Vacío o cero: sin dato. Un texto inválido se manda como 0,00 para que el servidor lo rechace y no se pierda sin aviso. */
const toNumber = <T extends object>(map: T) => mapAmounts(Object.fromEntries(Object.entries(map).filter(([, v]) => !/^[\s0.,]*$/.test(v as string))) as T, (v) => parseAmountInput(v).toFixed(2));

function AmountFields({ labels, values, disabled, onChange }: { labels: Record<string, string>; values: Record<string, string>; disabled: boolean; onChange: (key: string, v: string) => void }) {
    return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: "0.75rem", alignItems: "end" }}>
            {Object.entries(labels).map(([k, label]) => <label key={k} className="field"><span>{label}</span><input inputMode="decimal" placeholder="0,00" disabled={disabled} value={values[k] ?? ""} onChange={(e) => onChange(k, e.target.value)} /></label>)}
        </div>
    );
}

type Supplier = IncomeTaxSummary["suppliers"][number];

export function IncomeTaxForm({ clientId, year, canEdit, descriptions, data, version, copiedFromPrior, summary, tax, nationalPerceptions, yearClosed }: {
    clientId: string; year: number; canEdit: boolean; descriptions: Record<string, string>; data: YearData; version: string | null; copiedFromPrior: boolean; summary: IncomeTaxSummary; tax: IncomeTax | null; nationalPerceptions: string; yearClosed: boolean;
}) {
    const router = useRouter();
    const [initial] = useState(() => ({ ...data, adjustments: data.adjustments.map((a) => ({ ...a, amount: formatMoney(a.amount) })), deductions: mapAmounts(data.deductions, formatMoney), credits: mapAmounts(data.credits, formatMoney) }));
    const [draft, setDraft] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const change = (patch: Partial<YearData>) => setDraft((d) => ({ ...d, ...patch }));
    const setAdjustment = (i: number, patch: Partial<YearData["adjustments"][number]>) => change({ adjustments: draft.adjustments.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    const setRelative = (i: number, patch: Partial<Relative>) => change({ family: draft.family.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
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
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/income-tax`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year, version, data: { ...draft, adjustments, deductions: toNumber(draft.deductions), credits: toNumber(draft.credits) } }) });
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

    const has = (c: Category) => s.categories.some((x) => x.category === c && Number(x.net) !== 0);
    const taxAlerts = tax ? [
        (!yearClosed || s.monthsWithoutSales.length > 0 || s.monthsWithoutPurchases.length > 0 || Number(s.incomePending) !== 0 || Number(s.expensePending) !== 0) && "Es un cálculo provisorio: el año no terminó, o faltan meses o categorías.",
        data.modality === null && "Elegí abajo si presenta por el régimen general o por la declaración simplificada.",
        data.modality === "SIMPLIFIED" && "Simplificada: ARCA pide adhesión y ratificación todos los años en «Sistema Registral», y presentar y pagar en término para tener los beneficios. Los importes siguen el orden de sus cuatro módulos.",
        data.modality === "GENERAL" && "En el régimen general también se declara el patrimonio al inicio y al cierre del año y el consumo. La app todavía no lo arma.",
        has(1) && year >= 2026 && "Desde 2026 están exentos los alquileres de viviendas (casa-habitación de quien alquila). Dejá en primera categoría sólo los que siguen gravados.",
        has(2) && "En segunda categoría, los dividendos y las rentas financieras pueden tributar aparte, con otra alícuota. Este cálculo aplica la escala general.",
        has(3) && !data.special.personalWork && "Hay tercera categoría. Si trabaja personalmente en la actividad, marcalo abajo: habilita la deducción especial.",
        Number(tax.result) < 0 && "El año da pérdida. Puede trasladarse a los años siguientes: la app todavía no la arrastra.",
        Number(tax.bankTaxCarried) !== 0 && `Quedan ${pesos(tax.bankTaxCarried)} del impuesto a los débitos y créditos para usar en otros años.`,
        "No incluye sueldos, jubilaciones, rentas del exterior ni pérdidas de años anteriores.",
    ].filter((a): a is string => typeof a === "string") : [];

    return (
        <>
            {copiedFromPrior && <p role="status">Las categorías, la forma de presentación y la familia vienen de {year - 1}. Revisalas y guardá para confirmarlas en {year}.</p>}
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
                <h2>Impuesto estimado</h2>
                {!tax ? <p>La app no tiene cargados los montos de ARCA para {year}: muestra el resultado, sin el impuesto.</p> : (
                    <>
                        <p><strong>{Number(tax.balance) < 0 ? "Saldo a favor" : "Saldo a pagar"}: {pesos(tax.balance.replace("-", ""))}</strong></p>
                        <ul>{taxAlerts.map((a) => <li key={a}>{a}</li>)}</ul>
                        <div style={{ overflowX: "auto" }}>
                            <table className="table table-cards">
                                <thead><tr><th>Concepto</th><th className="num">Importe</th></tr></thead>
                                {([1, 2, 3, 4] as const).filter((m) => m > 1 || data.modality === "SIMPLIFIED").map((m) => (
                                    <tbody key={m}>
                                        {data.modality === "SIMPLIFIED" && <tr><th colSpan={2} scope="rowgroup">{MODULES[m]}</th></tr>}
                                        {tax.steps.filter((t) => t.module === m).map((t, i) => (
                                            <tr key={i}>
                                                <td>{t.total ? <strong>{t.label}</strong> : t.label}{t.note && <><br /><small>{t.note}</small></>}</td>
                                                <td className="num" data-label="Importe">{t.total ? <strong>{pesos(t.amount)}</strong> : pesos(t.amount)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                ))}
                            </table>
                        </div>
                    </>
                )}
            </section>

            <section className="card stack">
                <h2>Forma de presentación y familia</h2>
                <label className="field">
                    <span>Presenta por</span>
                    <select disabled={!canEdit} value={draft.modality ?? ""} onChange={(e) => change({ modality: (e.target.value || null) as Modality | null })}>
                        <option value="">Elegir</option>
                        {Object.entries(MODALITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                    </select>
                </label>
                <fieldset disabled={!canEdit} className="stack">
                    <legend>Deducción especial</legend>
                    {([["contributionsPaid", "Los aportes de autónomos (o de su caja) del año están pagos o en un plan vigente"], ["personalWork", "Trabaja personalmente en la actividad de tercera categoría"], ["newProfessional", "Es nuevo profesional o emprendedor (hasta 3 años de matrícula o inscripción)"]] as const).map(([k, l]) => (
                        <label key={k} style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="checkbox" style={{ flexShrink: 0 }} checked={draft.special[k]} onChange={(e) => change({ special: { ...draft.special, [k]: e.target.checked } })} /><span>{l}</span></label>
                    ))}
                </fieldset>
                <h3>Cargas de familia</h3>
                <p>Sólo residentes en el país, a cargo y con ingresos del año que no superen la ganancia no imponible. Si los dos padres tienen ganancia imponible, cada hijo va al 50 % o uno solo computa el 100 %.</p>
                {draft.family.map((r, i) => (
                    <fieldset key={i} disabled={!canEdit} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                        <legend>Familiar {i + 1}</legend>
                        <label className="field"><span>Vínculo</span><select value={r.kind} onChange={(e) => setRelative(i, { kind: e.target.value as Relative["kind"], ...(e.target.value === "SPOUSE" ? { share: 100 as const } : {}) })}>{Object.entries(RELATIVE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                        <label className="field"><span>Meses a cargo</span><select value={r.months} onChange={(e) => setRelative(i, { months: Number(e.target.value) })}>{Array.from({ length: 12 }, (_, m) => <option key={m} value={m + 1}>{m + 1}</option>)}</select></label>
                        {r.kind !== "SPOUSE" && <label className="field"><span>Computa</span><select value={r.share} onChange={(e) => setRelative(i, { share: Number(e.target.value) as 50 | 100 })}><option value={100}>100 %</option><option value={50}>50 %</option></select></label>}
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ family: draft.family.filter((_, j) => j !== i) })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ family: [...draft.family, { kind: "CHILD", months: 12, share: 100 }] })}>Agregar familiar</button></div>}
            </section>

            <section className="card stack">
                <h2>Otras deducciones</h2>
                <p>Cargá lo que pagó en el año, con comprobante. La app aplica los topes. No repitas lo que ya está como gasto de una categoría.</p>
                <AmountFields labels={DEDUCTION_LABEL} values={draft.deductions} disabled={!canEdit} onChange={(k, v) => change({ deductions: { ...draft.deductions, [k]: v } })} />
            </section>

            <section className="card stack">
                <h2>Retenciones y pagos a cuenta</h2>
                <p>Tomalos de «Mis Retenciones» (códigos 217 y 787) y de la cuenta del contribuyente en ARCA.{Number(nationalPerceptions) !== 0 && ` En las compras hay ${pesos(nationalPerceptions)} de percepciones nacionales: revisá si son de Ganancias.`}</p>
                <AmountFields labels={CREDIT_LABEL} values={draft.credits} disabled={!canEdit} onChange={(k, v) => change({ credits: { ...draft.credits, [k]: v } })} />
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
