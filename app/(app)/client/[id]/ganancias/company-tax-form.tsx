"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney, parseAmountInput } from "@/lib/format";
import { ADVANCE_KIND, addMonths, COMPANY_ADJUSTMENT_LABEL, isBankTax, MOVEMENT, type AdvanceKind, type Car, type CompanyAdjustmentKind, type CompanyData, type ForeignIncome, type MovementKind, SPECIFIC_KIND, type SpecificKind, type SpecificResult } from "@/lib/income-tax/company-types";
import { mapSales } from "@/lib/income-tax/asset-sales-types";
import type { CompanyTaxView } from "@/lib/income-tax/company-store";
import { CREDIT_LABEL } from "@/lib/income-tax/types";
import { CAP_NOTE } from "@/lib/income-tax/monotributo-cap-types";
import { MonotributoCapSection } from "./monotributo-cap-section";
import { CountryField } from "./country-field";
import { AssetSalesSection } from "./asset-sales-section";

const MODULES = { 1: "Módulo 1 · Balance", 3: "Módulo 3 · Atribución del resultado contable", 4: "Módulo 4 · Ajustes al resultado contable", 5: "Módulo 5 · Determinación del impuesto", 6: "Módulo 6 · Determinación del saldo" } as const;
const pesos = (v: string) => `$ ${formatMoney(v)}`;
const blank = (v: string) => /^[\s0.,]*$/.test(v);
/** Vacío: cero. Un texto inválido viaja tal cual para que el servidor lo rechace. */
const amount = (v: string) => { const n = blank(v) ? null : parseAmountInput(v); return blank(v) ? "0.00" : n ? n.toFixed(2) : v; };
const shown = (v: string) => (Number(v) === 0 ? "" : formatMoney(v));
const mapValues = <T extends object>(map: T, fn: (v: string) => string) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, fn(v as string)])) as T;
const filled = <T extends object>(map: T) => mapValues(Object.fromEntries(Object.entries(map).filter(([, v]) => !blank(v as string))) as T, amount);
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 17rem), 1fr))", gap: "0.75rem", alignItems: "end" } as const;
const row = { display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" } as const;

export function CompanyTaxForm({ clientId, canEdit, view }: { clientId: string; canEdit: boolean; view: CompanyTaxView }) {
    const { data, tax, fiscalYear, suggested } = view;
    const router = useRouter();
    const [initial] = useState<CompanyData>(() => ({ ...data, adjustments: data.adjustments.map((a) => ({ ...a, amount: formatMoney(a.amount) })), movements: data.movements.map((m) => ({ ...m, amount: formatMoney(m.amount) })), directors: { ...data.directors, amount: shown(data.directors.amount) }, cars: data.cars.map((c) => ({ ...c, depreciation: shown(c.depreciation), expenses: shown(c.expenses) })), sales: mapSales(data.sales, formatMoney), foreign: { items: data.foreign.items.map((f) => ({ ...f, income: shown(f.income), expenses: shown(f.expenses), tax: shown(f.tax), booked: shown(f.booked) })), losses: mapValues(data.foreign.losses, formatMoney), securitiesLosses: mapValues(data.foreign.securitiesLosses, formatMoney), credits: mapValues(data.foreign.credits, formatMoney) }, specific: { items: data.specific.items.map((x) => ({ ...x, result: formatMoney(x.result), booked: formatMoney(x.booked) })), losses: { SECURITIES: mapValues(data.specific.losses.SECURITIES, formatMoney), DERIVATIVES: mapValues(data.specific.losses.DERIVATIVES, formatMoney) } }, representation: mapValues(data.representation, shown), donations: shown(data.donations), soldAssets: shown(data.soldAssets), losses: mapValues(data.losses, formatMoney), credits: mapValues(data.credits, formatMoney), advances: { base: data.advances.base && formatMoney(data.advances.base), paid: Object.fromEntries(Object.entries(data.advances.paid).map(([n, p]) => [n, mapValues(p, formatMoney)])) }, withdrawals: mapValues(data.withdrawals, formatMoney) }));
    const [draft, setDraft] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const change = (patch: Partial<CompanyData>) => setDraft((d) => ({ ...d, ...patch }));
    const setAdjustment = (i: number, patch: Partial<CompanyData["adjustments"][number]>) => change({ adjustments: draft.adjustments.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    const setMovement = (i: number, patch: Partial<CompanyData["movements"][number]>) => change({ movements: draft.movements.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
    const isExposed = (a: CompanyTaxView["tax"]["inflation"]["accounts"][number]) => draft.exposed[a.id] ?? a.exposed;
    const f = useColumnFilters(tax.inflation.accounts, [
        { key: "account", label: "Cuenta", text: (a) => `${a.code} ${a.name}` },
        { key: "amount", label: "Saldo al inicio", kind: "amount", text: (a) => pesos(a.amount) },
        { key: "exposed", label: "Se computa", kind: "options", text: (a) => (isExposed(a) ? "Sí" : "No") },
        { key: "review", label: "Revisar", kind: "options", text: (a) => (a.review ? "Revisar" : "—") },
    ]);
    const close = fiscalYear.endDate.slice(0, 7), months: string[] = [];
    for (let m = fiscalYear.startDate.slice(0, 7); m <= close; m = addMonths(m, 1)) months.push(m);
    const monthName = (m: string) => `${m.slice(5)}/${m.slice(0, 4)}`;
    const simpleForm = view.legalForm === "SECTION_IV";
    const lossMonths = [...new Set([...[5, 4, 3, 2, 1].map((n) => addMonths(close, -12 * n)), ...Object.keys(data.losses), ...Object.keys(data.foreign.losses), ...Object.keys(data.foreign.securitiesLosses), ...Object.keys(data.foreign.credits), ...Object.values(data.specific.losses).flatMap((m) => Object.keys(m))])].sort();
    const missing = suggested.movements.filter((s) => !draft.movements.some((m) => m.month === s.month && m.note === s.note.trim() && amount(m.amount) === s.amount));
    const setCar = (i: number, patch: Partial<Car>) => change({ cars: draft.cars.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
    const setForeign = (i: number, patch: Partial<ForeignIncome>) => change({ foreign: { ...draft.foreign, items: draft.foreign.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) } });
    const setSpecific = (i: number, patch: Partial<SpecificResult>) => change({ specific: { ...draft.specific, items: draft.specific.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) } });
    const addSpecific = (x: SpecificResult) => change({ specific: { ...draft.specific, items: [...draft.specific.items, x] } });
    const securities = suggested.securities.filter((x) => !draft.specific.items.some((y) => y.note.trim() === x.note));
    const isCar = (id: string) => draft.cars.some((c) => c.assetId === id);
    const possibleCars = suggested.assets.filter((a) => a.car && !isCar(a.id));
    // Los autos no llevan la actualización por IPC: su amortización va con el tope.
    const updateOf = (assets: typeof suggested.assets) => assets.reduce((s, a) => s + Number(a.update), 0).toFixed(2);
    const depreciationUpdate = updateOf(suggested.assets.filter((a) => !isCar(a.id)));
    const depreciationWithCars = depreciationUpdate !== updateOf(suggested.assets) && draft.adjustments.some((a) => a.kind === "DEPRECIATION" && amount(a.amount) === updateOf(suggested.assets).replace("-", ""));
    const hasDepreciation = draft.adjustments.some((a) => a.kind === "DEPRECIATION");

    // Lo que falta sumar, según lo que ya está cargado en pantalla.
    const bankTaxLeft = Number(tax.bankTaxTwice) - draft.adjustments.filter((a) => a.sign === "ADD" && isBankTax(a.note)).reduce((s, a) => s + Number(amount(a.amount)), 0);
    const bankTaxMissing = bankTaxLeft >= 0.01 ? bankTaxLeft.toFixed(2) : null;

    const capAdded = draft.adjustments.filter((a) => a.sign === "ADD" && a.note.startsWith(CAP_NOTE)).reduce((s, a) => s + Number(amount(a.amount)), 0);
    const capLeft = Number(view.cap.excess) - capAdded, capMissing = capLeft >= 0.01 ? capLeft.toFixed(2) : null;

    const cancelled = (n: number) => Object.values(draft.advances.paid[n] ?? {}).reduce((s, v) => s + (Number(amount(v)) || 0), 0);
    const advancesPaid = Object.keys(draft.advances.paid).reduce((s, n) => s + cancelled(Number(n)), 0);
    const setPaid = (n: number, k: AdvanceKind, v: string) => change({ advances: { ...draft.advances, paid: { ...draft.advances.paid, [n]: { ...draft.advances.paid[n], [k]: v } } } });
    type Advance = NonNullable<NonNullable<CompanyTaxView["advances"]>["rows"]>[number];
    const due = (r: Advance) => (r.dueDate ? r.dueDate.split("-").reverse().join("/") : "—");
    const left = (r: Advance) => (r.amount === null ? null : Math.max(Number(r.amount) - cancelled(r.number), 0).toFixed(2));
    const advances = useColumnFilters(view.advances?.rows ?? [], [
        { key: "number", label: "Anticipo", kind: "options", text: (r) => String(r.number) },
        { key: "due", label: "Vence", text: due },
        { key: "amount", label: "Corresponde", kind: "amount", text: (r) => (r.amount === null ? "" : pesos(r.amount)) },
        ...(Object.keys(ADVANCE_KIND) as AdvanceKind[]).map((k) => ({ key: k, label: ADVANCE_KIND[k], kind: "amount" as const, text: (r: Advance) => pesos(amount(draft.advances.paid[r.number]?.[k] ?? "")) })),
        { key: "left", label: "Falta", kind: "amount", text: (r) => { const l = left(r); return l === null ? "" : pesos(l); } },
    ]);

    async function save() {
        setBusy(true); setError(null);
        try {
            const body = { ...draft, adjustments: draft.adjustments.map((a) => ({ ...a, amount: amount(a.amount) })), movements: draft.movements.map((m) => ({ ...m, amount: amount(m.amount) })), directors: { ...draft.directors, amount: amount(draft.directors.amount) }, cars: draft.cars.map((c) => ({ ...c, depreciation: amount(c.depreciation), expenses: amount(c.expenses) })), sales: mapSales(draft.sales, amount), foreign: { items: draft.foreign.items.map((f) => ({ ...f, income: amount(f.income), expenses: amount(f.expenses), tax: amount(f.tax), booked: amount(f.booked) })), losses: filled(draft.foreign.losses), securitiesLosses: filled(draft.foreign.securitiesLosses), credits: filled(draft.foreign.credits) }, specific: { items: draft.specific.items.map((x) => ({ ...x, result: amount(x.result), booked: amount(x.booked) })), losses: { SECURITIES: filled(draft.specific.losses.SECURITIES), DERIVATIVES: filled(draft.specific.losses.DERIVATIVES) } }, representation: mapValues(draft.representation, amount), donations: amount(draft.donations), soldAssets: amount(draft.soldAssets), losses: filled(draft.losses), credits: filled(draft.credits), advances: { base: draft.advances.base.trim() && amount(draft.advances.base), paid: Object.fromEntries(Object.entries(draft.advances.paid).map(([n, p]) => [n, filled(p)] as const).filter(([, p]) => Object.keys(p).length > 0)) }, withdrawals: filled(draft.withdrawals) };
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/income-tax`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fiscalYearId: fiscalYear.id, version: view.version, data: body }) });
            if (!res.ok) { setError((await res.json().catch(() => null))?.error?.message ?? "No se pudo guardar."); return; }
            router.refresh();
        } catch { setError("No hubo conexión. Lo que cargaste sigue en pantalla: probá de nuevo."); } finally { setBusy(false); }
    }

    const alerts = [
        !fiscalYear.closed && "El ejercicio no está cerrado: el cálculo es provisorio.",
        !view.saved && "Todavía no guardaste este papel de trabajo. Revisá los ajustes y guardalo.",
        !view.legalForm && "Falta el tipo de sociedad en los datos de la entidad: se calcula como sociedad de capital.",
        !view.axiPosted && "El ajuste por inflación contable no está registrado: se parte del resultado histórico.",
        simpleForm && !data.opted && "Es una sociedad simple: no paga el impuesto. El resultado se reparte entre los socios, y cada uno lo declara.",
        possibleCars.length > 0 && draft.cars.length === 0 && "Hay rodados entre los bienes de uso: si alguno es un auto, agregalo en «Autos y gastos de representación».",
        suggested.disposed.some((a) => !draft.sales.some((s) => s.id === a.id)) && "Hay bienes de uso dados de baja en el ejercicio: si se vendieron, cargalos en «Venta de bienes de uso».",
        depreciationWithCars && `El ajuste de amortización incluye los autos, que van con tope: sin ellos sería ${pesos(depreciationUpdate.replace("-", ""))}.`,
        (draft.cars.length > 0 || !blank(draft.representation.amount)) && draft.adjustments.some((a) => a.kind === "LIMIT") && "Hay un ajuste «Gasto con tope» cargado a mano: revisá que no repita los autos ni la representación.",
        Number(depreciationUpdate) !== 0 && !hasDepreciation && "Falta revisar la amortización impositiva: abajo hay un importe propuesto.",
        missing.length > 0 && tax.inflation.applies && `Hay ${missing.length} ${missing.length === 1 ? "movimiento" : "movimientos"} de los libros para revisar en el ajuste dinámico.`,
        capMissing && `Hay compras a monotributistas por encima del tope: faltaría sumar ${pesos(capMissing)} a la ganancia.`,
        capLeft <= -0.01 && `El ajuste por compras a monotributistas supera en ${pesos((-capLeft).toFixed(2))} lo que da el tope: corregilo.`,
        bankTaxMissing && `El impuesto a los débitos y créditos está como gasto y también como pago a cuenta. Lo que se toma como crédito no se deduce: faltaría sumar ${pesos(bankTaxMissing)} a la ganancia.`,
        securities.length > 0 && "Hay cuentas de acciones, títulos o derivados en los resultados: si hubo ventas o rescates, cargalos en «Acciones, títulos y derivados».",
        draft.specific.items.some((x) => !blank(x.result) && blank(x.booked)) && "Hay una venta de acciones o títulos sin importe registrado en el balance: se suma entera. Si ya está en los libros, completalo para no contarla dos veces.",
        draft.foreign.items.some((x) => !blank(x.income) && blank(x.booked)) && "Hay una renta del exterior sin importe registrado en el balance: se suma entera. Si ya está en los libros, completalo para no contarla dos veces.",
        draft.foreign.items.some((x) => !x.securities && /acci[oó]n|cuotaparte|fondo|t[ií]tulo|bono|cripto|bitcoin|moneda digital|\betf\b/i.test(x.note) && !/dividendo|inter[eé]s|renta/i.test(x.note)) && "Hay una renta del exterior que parece una venta de acciones, títulos o fondos y no está marcada: si lo es, marcala, porque su pérdida no baja otras ganancias.",
        draft.foreign.items.some((x) => !x.country) && "Elegí el país de cada renta del exterior: un convenio puede cambiar cómo se paga.",
        tax.simple && draft.foreign.items.some((x) => x.securities) && "La ganancia por vender acciones y títulos del exterior pasa a los socios aparte, al 15 % (art. 94). La ley no aclara el caso de las sociedades simples: es la lectura del texto, sin respuesta de ARCA.",
        tax.simple ? "No incluye regímenes de promoción ni sucursales en el exterior. Las ventas de inmuebles del exterior no las cargues acá: van en la Ganancias de cada socio." : "No incluye regímenes de promoción ni sucursales en el exterior.",
        ...tax.notes,
        ...(view.advances?.notes ?? []),
    ].filter((a): a is string => typeof a === "string");

    const extras = ([["foreign", "Resultado del exterior"], ["foreignSales", "Acciones y títulos del exterior"], ["foreignTax", "Impuesto pagado afuera"], ["withholding", "Retenciones"], ["perception", "Percepciones"], ["bankTax", "Débitos y créditos"], ["donations", "Donaciones"]] as const).filter(([k]) => tax.shares?.some((s) => Number(s[k]) !== 0));

    return (
        <>
            <section className="card stack">
                <h2>{tax.simple ? "Resultado para los socios" : "Impuesto estimado"}</h2>
                {view.unclassified.length > 0 ? (
                    <div role="alert"><p>Hay cuentas con saldo sin rubro del balance. Clasificalas en el plan de cuentas para calcular:</p><ul>{view.unclassified.map((a) => <li key={a}>{a}</li>)}</ul></div>
                ) : (
                    <>
                        {tax.balance !== null && <p><strong>{Number(tax.balance) < 0 ? "Saldo a favor" : "Saldo a pagar"}: {pesos(tax.balance.replace("-", ""))}</strong></p>}
                        <ul>{alerts.map((a) => <li key={a}>{a}</li>)}</ul>
                        <div style={{ overflowX: "auto" }}>
                            <table className="table table-cards">
                                <thead><tr><th>Concepto</th><th className="num">Importe</th></tr></thead>
                                {([1, 3, 4, 5, 6] as const).filter((m) => tax.steps.some((s) => s.module === m)).map((m) => (
                                    <tbody key={m}>
                                        <tr><th colSpan={2} scope="rowgroup">{MODULES[m]}</th></tr>
                                        {tax.steps.filter((s) => s.module === m).map((s, i) => (
                                            <tr key={i}>
                                                <td>{s.total ? <strong>{s.label}</strong> : s.label}{s.note && <><br /><small>{s.note}</small></>}</td>
                                                <td className="num" data-label="Importe">{s.total ? <strong>{pesos(s.amount)}</strong> : pesos(s.amount)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                ))}
                            </table>
                        </div>
                        {tax.shares && (
                            <div style={{ overflowX: "auto" }}>
                                <table className="table table-cards">
                                    <thead><tr><th>Socio</th><th className="num">Parte</th><th className="num">Resultado</th><th className="num">Retiros tomados como gasto</th><th className="num">Total a declarar</th></tr></thead>
                                    <tbody>{tax.shares.map((s) => <tr key={s.cuit}><td><strong>{s.name}</strong><br /><small>{s.cuit}</small></td><td className="num" data-label="Parte">{Number(s.percent).toLocaleString("es-AR")} %</td><td className="num" data-label="Resultado">{pesos(s.amount)}</td><td className="num" data-label="Retiros">{pesos(s.withdrawals)}</td><td className="num" data-label="Total a declarar"><strong>{pesos(s.total)}</strong></td></tr>)}</tbody>
                                </table>
                                {extras.length > 0 && (
                                    <table className="table table-cards">
                                        <thead><tr><th>También le toca a cada socio</th>{extras.map(([k, l]) => <th key={k} className="num">{l}</th>)}</tr></thead>
                                        <tbody>{tax.shares.map((s) => <tr key={s.cuit}><td><strong>{s.name}</strong></td>{extras.map(([k, l]) => <td key={k} className="num" data-label={l}>{pesos(s[k])}</td>)}</tr>)}</tbody>
                                    </table>
                                )}
                                <p>Si el socio es cliente del estudio, todo esto pasa solo a su Ganancias cuando guardás este papel.</p>
                            </div>
                        )}
                    </>
                )}
                <p><Link href={`/client/${clientId}/eecc`}>Datos de la entidad y balance</Link></p>
            </section>

            <MonotributoCapSection cap={view.cap} choices={draft.monotributistas} disabled={!canEdit} onChange={(next) => change({ monotributistas: next })}>
                {canEdit && capMissing && (
                    <p>Se calcula con las compras cargadas en la app, y el gasto sale de los libros: si parte quedó en existencias o es de otro ejercicio, corregí el importe.{" "}
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: [...draft.adjustments, { kind: "NOT_DEDUCTIBLE", sign: "ADD", amount: formatMoney(capMissing), note: CAP_NOTE }] })}>Agregar ajuste de {pesos(capMissing)}</button></p>
                )}
            </MonotributoCapSection>

            <section className="card stack">
                <h2>Ajustes al resultado contable</h2>
                <p>El impuesto registrado y el ajuste por inflación contable se sacan solos. Cargá el resto: gastos no deducibles y diferencias de valuación. Los topes de autos y de representación van en la sección que sigue.</p>
                {simpleForm && <label style={{ display: "flex", gap: "0.5rem" }}><input type="checkbox" disabled={!canEdit} checked={draft.opted} onChange={(e) => change({ opted: e.target.checked })} /><span>Optó por tributar como sociedad de capital (la opción dura cinco ejercicios)</span></label>}
                {canEdit && Number(depreciationUpdate) !== 0 && !hasDepreciation && (
                    <p>Amortización de bienes comprados desde 2018, actualizada por IPC: {Number(depreciationUpdate) > 0 ? "resta" : "suma"} {pesos(depreciationUpdate.replace("-", ""))} más que la histórica. Agregá antes los autos, que llevan tope y quedan afuera de este importe.{" "}
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: [...draft.adjustments, { kind: "DEPRECIATION", sign: Number(depreciationUpdate) > 0 ? "SUBTRACT" : "ADD", amount: formatMoney(depreciationUpdate.replace("-", "")), note: "Actualización por IPC" }] })}>Agregar</button></p>
                )}
                {canEdit && bankTaxMissing && (
                    <p>Impuesto a los débitos y créditos tomado como pago a cuenta, que sigue como gasto: suma {pesos(bankTaxMissing)}. Si parte del crédito viene de otro ejercicio, corregí el importe.{" "}
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: [...draft.adjustments, { kind: "NOT_DEDUCTIBLE", sign: "ADD", amount: formatMoney(bankTaxMissing), note: "Impuesto a los débitos y créditos tomado como pago a cuenta" }] })}>Agregar</button></p>
                )}
                {draft.adjustments.map((a, i) => (
                    <fieldset key={i} disabled={!canEdit} style={row}>
                        <legend>Ajuste {i + 1}</legend>
                        <label className="field"><span>Tipo</span><select value={a.kind} onChange={(e) => setAdjustment(i, { kind: e.target.value as CompanyAdjustmentKind })}>{Object.entries(COMPANY_ADJUSTMENT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
                        <label className="field"><span>Efecto en la ganancia</span><select value={a.sign} onChange={(e) => setAdjustment(i, { sign: e.target.value as "ADD" | "SUBTRACT" })}><option value="ADD">Suma</option><option value="SUBTRACT">Resta</option></select></label>
                        <label className="field"><span>Importe</span><input inputMode="decimal" placeholder="0,00" value={a.amount} onChange={(e) => setAdjustment(i, { amount: e.target.value })} /></label>
                        <label className="field"><span>Detalle</span><input maxLength={300} value={a.note} onChange={(e) => setAdjustment(i, { note: e.target.value })} /></label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: draft.adjustments.filter((_, j) => j !== i) })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ adjustments: [...draft.adjustments, { kind: "NOT_DEDUCTIBLE", sign: "ADD", amount: "", note: "" }] })}>Agregar ajuste</button></div>}
                <div style={grid}>
                    <label className="field"><span>Donaciones a entidades reconocidas, registradas como gasto</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.donations} onChange={(e) => change({ donations: e.target.value })} /></label>
                    {!tax.simple && <>
                        <label className="field"><span>Honorarios de directores o socios administradores</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.directors.amount} onChange={(e) => change({ directors: { ...draft.directors, amount: e.target.value } })} /></label>
                        <label className="field"><span>Cuántas personas los cobran</span><input type="number" min={0} max={100} disabled={!canEdit} value={draft.directors.people} onChange={(e) => change({ directors: { ...draft.directors, people: Math.trunc(Number(e.target.value)) } })} /></label>
                    </>}
                </div>
                {!tax.simple && <label style={{ display: "flex", gap: "0.5rem" }}><input type="checkbox" disabled={!canEdit} checked={draft.directors.booked} onChange={(e) => change({ directors: { ...draft.directors, booked: e.target.checked } })} /><span>Los honorarios ya están como gasto en el balance</span></label>}
                {!tax.simple && <p>Cargá sólo los honorarios asignados antes del vencimiento de la declaración. Los de síndicos no tienen este tope.</p>}
            </section>

            <section className="card stack">
                <h2>Autos y gastos de representación</h2>
                <p>De cada auto se deduce la amortización, el alquiler o el leasing que corresponde a uno de $ 20.000, y hasta $ 7.200 por año de combustible, patente, seguro y mantenimiento. El resto se suma solo a la ganancia.</p>
                <p>No cargues camionetas de carga ni camiones, ni los autos cuando la actividad principal es alquilarlos, el taxi, el remis o los viajantes de comercio.</p>
                {canEdit && possibleCars.length > 0 && <ul>{possibleCars.map((a) => <li key={a.id}>{a.name}: amortización {pesos(a.depreciation)}{" "}<button type="button" className="btn btn-secondary btn-sm" aria-label={`Es un auto: ${a.name}`} onClick={() => change({ cars: [...draft.cars, { assetId: a.id, name: a.name.slice(0, 300), depreciation: formatMoney(a.depreciation), years: a.years, expenses: "" }] })}>Es un auto</button></li>)}</ul>}
                {draft.cars.map((c, i) => (
                    <fieldset key={i} disabled={!canEdit} style={row}>
                        <legend>Auto {i + 1}</legend>
                        <label className="field"><span>Auto o patente</span><input maxLength={300} value={c.name} onChange={(e) => setCar(i, { name: e.target.value })} /></label>
                        <label className="field"><span>Amortización o alquiler registrado</span><input inputMode="decimal" placeholder="0,00" value={c.depreciation} onChange={(e) => setCar(i, { depreciation: e.target.value })} /></label>
                        <label className="field"><span>Vida útil en años</span><input type="number" min={1} max={50} value={c.years} onChange={(e) => setCar(i, { years: Math.trunc(Number(e.target.value)) })} /></label>
                        <label className="field"><span>Gastos del ejercicio</span><input inputMode="decimal" placeholder="0,00" value={c.expenses} onChange={(e) => setCar(i, { expenses: e.target.value })} /></label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ cars: draft.cars.filter((_, j) => j !== i) })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ cars: [...draft.cars, { assetId: "", name: "", depreciation: "", years: 5, expenses: "" }] })}>Agregar auto</button></div>}
                <h3>Representación</h3>
                <p>Viajes, agasajos y obsequios para representar a la empresa. Se deducen hasta el 1,5 % de los sueldos pagados en el ejercicio, sin gratificaciones extraordinarias. La publicidad y los viáticos del personal no van acá.</p>
                <div style={grid}>{([["amount", "Gastos de representación registrados", suggested.representation], ["wages", "Sueldos pagados en el ejercicio", suggested.wages]] as const).map(([k, label, found]) => (
                    <div key={k} className="stack">
                        <label className="field"><span>{label}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.representation[k]} onChange={(e) => change({ representation: { ...draft.representation, [k]: e.target.value } })} /></label>
                        {canEdit && Number(found) > 0 && amount(draft.representation[k]) !== found && <p>Según los libros: {pesos(found)}{" "}<button type="button" className="btn btn-secondary btn-sm" aria-label={`Usar: ${label}`} onClick={() => change({ representation: { ...draft.representation, [k]: formatMoney(found) } })}>Usar</button></p>}
                    </div>
                ))}</div>
            </section>

            <AssetSalesSection sales={draft.sales} settled={tax.sales} disposed={suggested.disposed} disabled={!canEdit} start={fiscalYear.startDate} end={fiscalYear.endDate} onChange={(sales) => change({ sales })} />

            <section className="card stack">
                <h2>Acciones, títulos y derivados</h2>
                <p>Ventas y rescates del país. Si una clase da pérdida, no baja las demás ganancias: queda cinco años para ganancias de la misma clase{tax.simple ? ", y no pasa a los socios" : ""}. Los derivados de cobertura no van acá.</p>
                {canEdit && securities.length > 0 && <ul>{securities.map((x) => <li key={x.note}>{x.note}: {pesos(x.booked)} en los libros{" "}<button type="button" className="btn btn-secondary btn-sm" aria-label={`Cargar ${x.note}`} onClick={() => addSpecific({ kind: /derivad|futuro/i.test(x.note) ? "DERIVATIVES" : "SECURITIES", note: x.note, result: formatMoney(x.booked), booked: formatMoney(x.booked) })}>Cargar</button></li>)}</ul>}
                {draft.specific.items.map((x, i) => (
                    <fieldset key={i} disabled={!canEdit} style={row}>
                        <legend>Resultado {i + 1}</legend>
                        <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Clase</span><select style={{ maxWidth: "100%" }} value={x.kind} onChange={(e) => setSpecific(i, { kind: e.target.value as SpecificKind })}>{Object.entries(SPECIFIC_KIND).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
                        <label className="field"><span>Detalle</span><input maxLength={300} value={x.note} onChange={(e) => setSpecific(i, { note: e.target.value })} /></label>
                        <label className="field"><span>Ganancia o pérdida impositiva</span><input placeholder="0,00" title="Con signo menos si es pérdida" value={x.result} onChange={(e) => setSpecific(i, { result: e.target.value })} /></label>
                        <label className="field"><span>Registrado en el balance</span><input placeholder="0,00" title="Con signo menos si es pérdida" value={x.booked} onChange={(e) => setSpecific(i, { booked: e.target.value })} /></label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ specific: { ...draft.specific, items: draft.specific.items.filter((_, j) => j !== i) } })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => addSpecific({ kind: "SECURITIES", note: "", result: "", booked: "" })}>Agregar resultado</button></div>}
                {draft.specific.items.length > 0 && <p>La ganancia impositiva es el precio menos el costo de lo comprado primero. Acciones, cuotas y fondos: el de compra, actualizado por IPC si es desde 2018 (art. 65). Títulos, bonos y monedas digitales: el valor impositivo al inicio, o el de compra si es del ejercicio (art. 67). Con signo menos si es pérdida.</p>}
                <details open={Object.values(data.specific.losses).some((m) => Object.keys(m).length > 0)}>
                    <summary>Pérdidas de estas clases de ejercicios anteriores</summary>
                    <p>Lo que quedó sin usar de cada cierre, en pesos de ese cierre. No las repitas en «Pérdidas de ejercicios anteriores».</p>
                    {(Object.keys(SPECIFIC_KIND) as SpecificKind[]).map((k) => (
                        <fieldset key={k} disabled={!canEdit}>
                            <legend>{SPECIFIC_KIND[k]}</legend>
                            <div style={grid}>{lossMonths.map((m) => <label key={m} className="field"><span>Cierre {monthName(m)}</span><input inputMode="decimal" placeholder="0,00" value={draft.specific.losses[k][m] ?? ""} onChange={(e) => change({ specific: { ...draft.specific, losses: { ...draft.specific.losses, [k]: { ...draft.specific.losses[k], [m]: e.target.value } } } })} /></label>)}</div>
                        </fieldset>
                    ))}
                </details>
            </section>

            <section className="card stack">
                <h2>Rentas del exterior</h2>
                <p>Dividendos, intereses, alquileres y ventas de bienes que están afuera. Exportar bienes o servicios desde el país es ganancia argentina: no va acá.</p>
                <p>Cargá todo en pesos, al tipo de cambio del Banco Nación del día de cada operación: comprador para ingresos e impuestos, vendedor para gastos.</p>
                {draft.foreign.items.map((x, i) => (
                    <fieldset key={i} disabled={!canEdit} style={row}>
                        <legend>Renta del exterior {i + 1}</legend>
                        <label className="field"><span>Concepto</span><input maxLength={300} value={x.note} onChange={(e) => setForeign(i, { note: e.target.value })} /></label>
                        <CountryField value={x.country} onChange={(country) => setForeign(i, { country })} />
                        <label className="field"><span>Ganancia antes del impuesto de allá</span><input inputMode="decimal" placeholder="0,00" value={x.income} onChange={(e) => setForeign(i, { income: e.target.value })} /></label>
                        <label className="field"><span>Gastos deducibles, sin ese impuesto</span><input inputMode="decimal" placeholder="0,00" value={x.expenses} onChange={(e) => setForeign(i, { expenses: e.target.value })} /></label>
                        <label className="field"><span>Impuesto a la renta pagado allá</span><input inputMode="decimal" placeholder="0,00" value={x.tax} onChange={(e) => setForeign(i, { tax: e.target.value })} /></label>
                        <label className="field"><span>Resultado registrado en el balance</span><input placeholder="0,00" title="Con signo menos si es pérdida" value={x.booked} onChange={(e) => setForeign(i, { booked: e.target.value })} /></label>
                        <label style={{ flexBasis: "100%" }}><input type="checkbox" checked={x.securities} onChange={(e) => setForeign(i, { securities: e.target.checked })} /> Es venta o rescate de acciones, cuotas, fondos, títulos o monedas digitales</label>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ foreign: { ...draft.foreign, items: draft.foreign.items.filter((_, j) => j !== i) } })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ foreign: { ...draft.foreign, items: [...draft.foreign.items, { note: "", income: "", expenses: "", tax: "", booked: "", securities: false }] } })}>Agregar renta del exterior</button></div>}
                {draft.foreign.items.length > 0 && <p>«Resultado registrado en el balance» es lo neto que ya está en los libros por esa renta, sin el ajuste por inflación contable y con signo menos si es pérdida. La app lo saca de la ganancia argentina. Las inversiones en el exterior tampoco entran en el ajuste estático: revisá esas cuentas abajo.</p>}
                <details open={Object.keys(data.foreign.securitiesLosses).length > 0}>
                    <summary>Pérdidas anteriores por acciones y títulos del exterior</summary>
                    <p>Lo que quedó sin usar de cada cierre, en pesos de ese cierre. Vale cinco años y sólo baja ganancias por ventas del mismo tipo en el exterior{tax.simple ? "; no pasa a los socios" : ". No las repitas en las demás pérdidas del exterior"}.</p>
                    <div style={grid}>{lossMonths.map((m) => <label key={m} className="field"><span>Acciones y títulos del exterior, cierre {monthName(m)}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.foreign.securitiesLosses[m] ?? ""} onChange={(e) => change({ foreign: { ...draft.foreign, securitiesLosses: { ...draft.foreign.securitiesLosses, [m]: e.target.value } } })} /></label>)}</div>
                </details>
                {!tax.simple && (
                    <details open={Object.keys({ ...data.foreign.losses, ...data.foreign.credits }).length > 0}>
                        <summary>Pérdidas e impuestos del exterior de años anteriores</summary>
                        <p>Lo que quedó sin usar de cada cierre. Vale cinco años. Las pérdidas se actualizan por IPC igual que las argentinas; el impuesto, no.</p>
                        <div style={grid}>{(["losses", "credits"] as const).flatMap((k) => lossMonths.map((m) => <label key={k + m} className="field"><span>{k === "losses" ? "Pérdida del exterior" : "Impuesto pagado afuera"}, cierre {monthName(m)}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.foreign[k][m] ?? ""} onChange={(e) => change({ foreign: { ...draft.foreign, [k]: { ...draft.foreign[k], [m]: e.target.value } } })} /></label>))}</div>
                    </details>
                )}
            </section>

            {tax.shares && (
                <section className="card stack">
                    <h2>Retiros de los socios</h2>
                    <p>Sueldos, intereses o retiros que el balance tomó como gasto. No son deducibles: se suman a la parte de cada socio.</p>
                    <div style={grid}>{tax.shares.map((s) => <label key={s.cuit} className="field"><span>{s.name}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.withdrawals[s.cuit] ?? ""} onChange={(e) => change({ withdrawals: { ...draft.withdrawals, [s.cuit]: e.target.value } })} /></label>)}</div>
                </section>
            )}

            <section className="card stack">
                <h2>Ajuste por inflación impositivo</h2>
                {tax.inflation.applies === null ? <p>Faltan índices para saber si corresponde.</p> : !tax.inflation.applies ? <p>No corresponde: el índice acumuló {tax.inflation.accumulated?.replace(".", ",")} % en 36 meses y la ley pide más del 100 %.</p> : (
                    <>
                        <p>Corresponde: el índice acumuló {tax.inflation.accumulated?.replace(".", ",")} % en 36 meses.</p>
                        <h3>Estático: saldos al inicio</h3>
                        <p>Marcá qué cuentas se computan. Las que dicen «Revisar» dependen del caso: acciones y cuotas, anticipos de Ganancias, previsiones y saldos con socios.</p>
                        {tax.inflation.accounts.length === 0 ? <p>El ejercicio no tiene saldos de apertura.</p> : (
                            <>
                                {f.bar()}
                                <div style={{ overflowX: "auto" }}>
                                    <table className="table table-cards">
                                        <thead><tr><th>{f.head("account")}</th><th className="num">{f.head("amount", "right")}</th><th>{f.head("exposed")}</th><th>{f.head("review")}</th></tr></thead>
                                        <tbody>{f.rows.map((a) => <tr key={a.id}><td>{a.code} {a.name}</td><td className="num" data-label="Saldo al inicio">{pesos(a.amount)}</td><td data-label="Se computa"><input type="checkbox" aria-label={`Computar ${a.name}`} disabled={!canEdit} checked={isExposed(a)} onChange={(e) => change({ exposed: { ...draft.exposed, [a.id]: e.target.checked } })} /></td><td data-label="Revisar">{a.review ? "Revisar" : "—"}</td></tr>)}</tbody>
                                    </table>
                                </div>
                            </>
                        )}
                        <label className="field"><span>Valor al inicio de los bienes no computados que se vendieron en el ejercicio</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.soldAssets} onChange={(e) => change({ soldAssets: e.target.value })} /></label>
                        <h3>Dinámico: movimientos del ejercicio</h3>
                        {missing.length > 0 && (
                            <>
                                <p>De los libros. Revisá el tipo antes de agregarlos:</p>
                                <ul>{missing.map((m, i) => <li key={i}>{monthName(m.month)} · {MOVEMENT[m.kind].label}: {pesos(m.amount)} ({m.note}){" "}{canEdit && <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ movements: [...draft.movements, { ...m, note: m.note.trim(), amount: formatMoney(m.amount) }] })}>Agregar</button>}</li>)}</ul>
                            </>
                        )}
                        {draft.movements.map((m, i) => (
                            <fieldset key={i} disabled={!canEdit} style={row}>
                                <legend>Movimiento {i + 1}</legend>
                                <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Tipo</span><select style={{ maxWidth: "100%" }} value={m.kind} onChange={(e) => setMovement(i, { kind: e.target.value as MovementKind })}>{Object.entries(MOVEMENT).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></label>
                                <label className="field"><span>Mes</span><select value={m.month} onChange={(e) => setMovement(i, { month: e.target.value })}>{months.map((x) => <option key={x} value={x}>{monthName(x)}</option>)}</select></label>
                                <label className="field"><span>Importe</span><input inputMode="decimal" placeholder="0,00" value={m.amount} onChange={(e) => setMovement(i, { amount: e.target.value })} /></label>
                                <label className="field"><span>Detalle</span><input maxLength={300} value={m.note} onChange={(e) => setMovement(i, { note: e.target.value })} /></label>
                                <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ movements: draft.movements.filter((_, j) => j !== i) })}>Quitar</button>
                            </fieldset>
                        ))}
                        {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ movements: [...draft.movements, { kind: "WITHDRAWAL", month: close, amount: "", note: "" }] })}>Agregar movimiento</button></div>}
                    </>
                )}
            </section>

            {!tax.simple && (
                <>
                    <section className="card stack">
                        <h2>Pérdidas de ejercicios anteriores</h2>
                        <p>Cargá lo que queda de cada una, en pesos de su cierre. Las de ejercicios iniciados desde 2025 se actualizan por IPC.</p>
                        <div style={grid}>{lossMonths.map((m) => <label key={m} className="field"><span>Cierre {monthName(m)}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit} value={draft.losses[m] ?? ""} onChange={(e) => change({ losses: { ...draft.losses, [m]: e.target.value } })} /></label>)}</div>
                    </section>
                    {view.advances && (
                        <section className="card stack">
                            <h2>Anticipos de este ejercicio</h2>
                            {!view.advances.rows ? <p>La app calcula los anticipos de ejercicios de doce meses que cierran desde 12/2025. Para este, tomá los importes de «Cuentas Tributarias» y cargá el total más abajo, en «Anticipos pagados».</p> : (
                                <>
                                    <p>Son 9, del 11,11 % de la base cada uno. {view.advances.prior ? `La base sale de «${view.advances.prior.name}»: impuesto menos retenciones, percepciones y lo pagado en el exterior.${view.advances.prior.closed ? "" : " Ese ejercicio no está cerrado: es provisoria."}` : "No hay un papel guardado del ejercicio anterior, de doce meses: cargá la base, que es el impuesto de esa declaración menos retenciones, percepciones y lo pagado en el exterior."}</p>
                                    <label className="field"><span>{view.advances.prior ? "Otra base, si la declaración presentada fue distinta o pediste la reducción de anticipos" : "Base de cálculo"}</span><input inputMode="decimal" placeholder={view.advances.prior ? formatMoney(view.advances.prior.base) : "0,00"} disabled={!canEdit} value={draft.advances.base} onChange={(e) => change({ advances: { ...draft.advances, base: e.target.value } })} /></label>
                                    {view.advances.rows[0].amount === "0.00" && <p>Con esta base no hay que ingresar anticipos: cada uno quedaría por debajo de $ 2.500.</p>}
                                    {advances.bar()}
                                    <div style={{ overflowX: "auto" }}>
                                        <table className="table table-cards">
                                            <thead><tr><th>{advances.head("number")}</th><th>{advances.head("due")}</th><th className="num">{advances.head("amount", "right")}</th>{Object.keys(ADVANCE_KIND).map((k) => <th key={k} className="num">{advances.head(k, "right")}</th>)}<th className="num">{advances.head("left", "right")}</th></tr></thead>
                                            <tbody>{advances.rows.map((r) => {
                                                const l = left(r);
                                                return (
                                                    <tr key={r.number}>
                                                        <td><strong>Anticipo {r.number}</strong></td>
                                                        <td data-label="Vence">{due(r)}{r.estimated && " (estimada)"}</td>
                                                        <td className="num" data-label="Corresponde">{r.amount === null ? "—" : pesos(r.amount)}</td>
                                                        {(Object.entries(ADVANCE_KIND) as [AdvanceKind, string][]).map(([k, label]) => <td key={k} className="num" data-label={label}><input inputMode="decimal" placeholder="0,00" aria-label={`${label}, anticipo ${r.number}`} style={{ width: "8.5rem", maxWidth: "100%", textAlign: "right" }} disabled={!canEdit} value={draft.advances.paid[r.number]?.[k] ?? ""} onChange={(e) => setPaid(r.number, k, e.target.value)} /></td>)}
                                                        <td className="num" data-label="Falta">{l === null ? "—" : pesos(l)}</td>
                                                    </tr>
                                                );
                                            })}</tbody>
                                        </table>
                                    </div>
                                    <p>Cancelado: <strong>{pesos(advancesPaid.toFixed(2))}</strong>. Pasa solo a «Anticipos pagados». «Saldo a favor» es el del año anterior y «Déb. y créd.», el impuesto a los débitos y créditos: lo que uses acá no lo repitas abajo. Las fechas son calculadas: manda el calendario de ARCA.</p>
                                </>
                            )}
                            {view.advances.next && <p>{view.advances.next.amount === "0.00" ? "Con este resultado, el ejercicio siguiente no tendría anticipos." : `Con este resultado, el ejercicio siguiente tendría ${view.advances.next.count} anticipos de ${pesos(view.advances.next.amount)}, desde ${monthName(view.advances.next.from)}.`}</p>}
                        </section>
                    )}
                </>
            )}

            <section className="card stack">
                <h2>Retenciones y pagos a cuenta</h2>
                <p>Tomalos de «Mis Retenciones» y del sistema de cuentas tributarias de ARCA.{tax.simple && " La sociedad no los usa: se reparten entre los socios según su parte."}</p>
                <div style={grid}>{Object.entries(CREDIT_LABEL).filter(([k]) => !tax.simple || !["ADVANCE", "PRIOR_BALANCE"].includes(k)).map(([k, label]) => <label key={k} className="field"><span>{label}</span><input inputMode="decimal" placeholder="0,00" disabled={!canEdit || (k === "ADVANCE" && advancesPaid > 0)} value={k === "ADVANCE" && advancesPaid > 0 ? formatMoney(advancesPaid.toFixed(2)) : (draft.credits as Record<string, string>)[k] ?? ""} onChange={(e) => change({ credits: { ...draft.credits, [k]: e.target.value } })} /></label>)}</div>
            </section>

            {error && <p role="alert">{error}</p>}
            {canEdit && <div style={row}><button type="button" className="btn btn-primary" disabled={busy || (!dirty && view.saved)} onClick={save}>{busy ? "Guardando…" : "Guardar y recalcular"}</button>{dirty && <span role="status">Hay cambios sin guardar: el cálculo de arriba todavía no los incluye.</span>}</div>}
        </>
    );
}
