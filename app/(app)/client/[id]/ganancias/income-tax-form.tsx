"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useColumnFilters } from "@/app/(app)/_components/column-filters";
import { formatMoney, parseAmountInput } from "@/lib/format";
import type { DisposedAsset } from "@/lib/income-tax/asset-sales-auto";
import type { SettledSales } from "@/lib/income-tax/asset-sales";
import { mapSales } from "@/lib/income-tax/asset-sales-types";
import type { BooksView } from "@/lib/income-tax/books";
import type { IncomeTaxSummary } from "@/lib/income-tax/summary";
import type { PartnerShare } from "@/lib/income-tax/shares";
import type { IncomeTax } from "@/lib/income-tax/tax";
import { ADJUSTMENT_LABEL, CATEGORIES, CATEGORY_LABEL, DEDUCTION_LABEL, FOREIGN_DEDUCTION_LABEL, INCOME_KINDS, isCashBasis, isForeignKind, MARKET, MODALITY_LABEL, NONE, PERSON_CREDIT_LABEL, RELATIVE_LABEL, WAGES, type AdjustmentReason, type Category, type IncomeKind, type Modality, type Relative, type YearData, type YearRegime } from "@/lib/income-tax/types";
import { onlyTaxedAbroad } from "@/lib/income-tax/treaties";
import type { SettledWealth } from "@/lib/income-tax/wealth";
import { mapWealth, type WealthItem } from "@/lib/income-tax/wealth-types";
import { AmountFields } from "./amount-fields";
import { WithholdingsSection } from "./withholdings-section";
import { AssetSalesSection } from "./asset-sales-section";
import { BooksSection } from "./books-section";
import { CountryField } from "./country-field";
import { InflationSection, type InflationView } from "./inflation-section";
import { MonotributoCapSection } from "./monotributo-cap-section";
import { RegimeSection } from "./regime-section";
import { WealthSection } from "./wealth-section";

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
/** En los campos automáticos, un cero escrito descarta lo de la contabilidad; vacío lo toma. */
const zero = (key: string, values: Record<string, string>) => (/^[\s0.,]*0[\s0.,]*$/.test(values[key] ?? "") ? { [key]: "0.00" } : {});
const mapAmounts = <T extends object>(map: T, fn: (v: string) => string) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, fn(v as string)])) as T;
/** Vacío o cero: sin dato. Un texto inválido se manda como 0,00 para que el servidor lo rechace y no se pierda sin aviso. */
const toNumber = <T extends object>(map: T) => mapAmounts(Object.fromEntries(Object.entries(map).filter(([, v]) => !/^[\s0.,]*$/.test(v as string))) as T, (v) => parseAmountInput(v).toFixed(2));

/** Vacío: cero. Un texto inválido viaja tal cual para que el servidor lo rechace. */
const incomeAmount = (v: string) => /^[\s0.,]*$/.test(v) ? "0.00" : parseAmountInput(v) ? parseAmountInput(v).toFixed(2) : v;

/** En bienes y deudas, vacío es «falta el dato» y cero es cero. */
const balance = (v: string) => (v.trim() === "" ? "" : incomeAmount(v)), showBalance = (v: string) => (v === "" ? "" : formatMoney(v));

/** Lo que baja de una sociedad simple además del resultado. */
const SHARE_EXTRA = { foreignTax: "impuesto pagado en el exterior", withholding: "retenciones", perception: "percepciones", bankTax: "impuesto a los débitos y créditos", donations: "donaciones" } as const;
const signed = (v: string) => (Number(v) < 0 ? `pérdida de ${pesos(v.replace("-", ""))}` : pesos(v));
const shareText = (s: PartnerShare) => [`${s.note}: ${signed(s.amount)}`, Number(s.foreign) !== 0 && `exterior, ${signed(s.foreign)}`, ...(Object.keys(SHARE_EXTRA) as (keyof typeof SHARE_EXTRA)[]).map((k) => Number(s[k]) !== 0 && `${SHARE_EXTRA[k]}, ${pesos(s[k])}`)].filter(Boolean).join("; ");

const mapBooks = (books: YearData["books"], fn: (v: string) => string) => Object.fromEntries(Object.entries(books).map(([k, c]) => [k, c.amount === undefined ? c : { ...c, amount: fn(c.amount) }]));

type Supplier = IncomeTaxSummary["suppliers"][number];

export function IncomeTaxForm({ clientId, year, canEdit, descriptions, data, version, copiedFromPrior, summary, tax, yearClosed, currentMonotributo, monotributo, regime, shares, shareBankTax, sales, inflation, wealth, books, disposed }: {
    disposed: DisposedAsset[];
    books: BooksView;
    clientId: string; year: number; canEdit: boolean; descriptions: Record<string, string>; data: YearData; version: string | null; copiedFromPrior: boolean; summary: IncomeTaxSummary; tax: IncomeTax | null; yearClosed: boolean; currentMonotributo: boolean; monotributo: boolean; regime: { split: boolean; transitionFrom: string | null; suggestion: Pick<YearRegime, "kind" | "from"> | null; notes: string[] }; shares: { shares: PartnerShare[]; alerts: string[] }; shareBankTax: { note: string; used: string; excess: string }[]; sales: SettledSales; inflation: InflationView; wealth: SettledWealth & { carried: WealthItem[] };
}) {
    const router = useRouter();
    const [initial] = useState(() => ({ ...data, books: mapBooks(data.books, formatMoney), adjustments: data.adjustments.map((a) => ({ ...a, amount: formatMoney(a.amount) })), sales: mapSales(data.sales, formatMoney), wealth: mapWealth(data.wealth, showBalance, formatMoney), inflation: { ...data.inflation, opening: mapAmounts(data.inflation.opening, formatMoney), drawings: Number(data.inflation.drawings) === 0 ? "" : formatMoney(data.inflation.drawings), movements: data.inflation.movements.map((m) => ({ ...m, amount: formatMoney(m.amount) })), auto: mapAmounts(data.inflation.auto, formatMoney) }, deductions: mapAmounts(data.deductions, formatMoney), credits: mapAmounts(data.credits, formatMoney), losses: mapAmounts(data.losses, formatMoney), investmentLosses: mapAmounts(data.investmentLosses, formatMoney), derivativeLosses: mapAmounts(data.derivativeLosses, formatMoney), foreignSalesLosses: mapAmounts(data.foreignSalesLosses, formatMoney), foreignPropertyLosses: mapAmounts(data.foreignPropertyLosses, formatMoney), foreignDeductions: mapAmounts(data.foreignDeductions, formatMoney), foreign: { losses: mapAmounts(data.foreign.losses, formatMoney), credits: mapAmounts(data.foreign.credits, formatMoney) }, incomes: data.incomes.map((r) => ({ ...r, amount: formatMoney(r.amount), expenses: formatMoney(r.expenses) })) }));
    const [draft, setDraft] = useState(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
    const change = (patch: Partial<YearData>) => setDraft((d) => ({ ...d, ...patch }));
    const setAdjustment = (i: number, patch: Partial<YearData["adjustments"][number]>) => change({ adjustments: draft.adjustments.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
    const setIncome = (i: number, patch: Partial<YearData["incomes"][number]>) => change({ incomes: draft.incomes.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
    const setRelative = (i: number, patch: Partial<Relative>) => change({ family: draft.family.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
    const assign = <T,>(map: Record<string, T>, key: string, v: T | null) => { const next = { ...map }; if (v === null) delete next[key]; else next[key] = v; return next; };
    const general = monotributo && draft.defaultExpense === null ? "Del monotributo" : "General";
    const target = (s: Supplier) => { const c = draft.suppliers[s.key]; return c === 0 ? "No computable" : c ? CATEGORY_LABEL[c] : general; };
    const f = useColumnFilters(summary.suppliers, [
        { key: "name", label: "Proveedor", text: (s) => `${s.name} ${s.key.split("|")[1] ?? ""}` },
        { key: "amount", label: "Gasto del año", kind: "amount", text: (s) => pesos(s.amount) },
        { key: "target", label: "Categoría", kind: "options", text: target },
    ]);

    async function save() {
        setBusy(true); setError(null);
        try {
            const adjustments = draft.adjustments.map((a) => ({ ...a, amount: parseAmountInput(a.amount).toFixed(2) }));
            const incomes = draft.incomes.map((r) => ({ ...r, amount: incomeAmount(r.amount), expenses: incomeAmount(r.expenses) }));
            const res = await fetch(`/api/clients/${encodeURIComponent(clientId)}/income-tax`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year, version, data: { ...draft, books: mapBooks(draft.books, incomeAmount), adjustments, incomes, sales: mapSales(draft.sales, incomeAmount), wealth: mapWealth(draft.wealth, balance, incomeAmount), inflation: { ...draft.inflation, auto: mapAmounts(draft.inflation.auto, incomeAmount), opening: Object.keys(draft.inflation.opening).reduce((o, k) => ({ ...o, ...zero(k, draft.inflation.opening) }), toNumber(draft.inflation.opening)), drawings: incomeAmount(draft.inflation.drawings), movements: draft.inflation.movements.map((m) => ({ ...m, amount: incomeAmount(m.amount) })) }, losses: toNumber(draft.losses), investmentLosses: toNumber(draft.investmentLosses), derivativeLosses: toNumber(draft.derivativeLosses), foreignSalesLosses: toNumber(draft.foreignSalesLosses), foreignPropertyLosses: toNumber(draft.foreignPropertyLosses), foreignDeductions: toNumber(draft.foreignDeductions), foreign: { losses: toNumber(draft.foreign.losses), credits: toNumber(draft.foreign.credits) }, deductions: { ...toNumber(draft.deductions), ...zero("SELF_EMPLOYED", draft.deductions) }, credits: { ...toNumber(draft.credits), ...["BANK_TAX", "WITHHOLDING", "PERCEPTION", "ADVANCE"].map((k) => zero(k, draft.credits)).reduce((a, b) => ({ ...a, ...b })) } } }) });
            if (!res.ok) { setError((await res.json().catch(() => null))?.error?.message ?? "No se pudo guardar."); return; }
            router.refresh();
        } catch { setError("No hubo conexión. Lo que cargaste sigue en pantalla: probá de nuevo."); } finally { setBusy(false); }
    }

    const s = summary;
    /** Sólo tiene rentas cargadas a mano: los avisos sobre facturas no le sirven. */
    const onlyOther = data.incomes.length + data.sales.length + shares.shares.length > 0 && s.activities.length === 0 && s.suppliers.length === 0;
    const missingMonths = !onlyOther && s.monthsWithoutSales.length + s.monthsWithoutPurchases.length > 0;
    const alerts = [
        monotributo && `Es monotributista: lo facturado en el régimen (${pesos(s.monotributoIncome)}) es renta exenta y sólo se informa; sus gastos (${pesos(s.monotributoExpenses)}) no se deducen. Los honorarios de director o socio administrador y la participación en una sociedad simple van aparte, en «Otras rentas».`,
        regime.split && `Año con cambio de régimen: lo facturado en el monotributo (${pesos(s.regimeIncome)}) es renta exenta y no está en las categorías; sus gastos (${pesos(s.monotributoExpenses)}) no se deducen.`,
        !onlyOther && s.monthsWithoutSales.length > 0 && `Sin ventas cargadas en ${monthList(s.monthsWithoutSales)}. Si hubo, importalas antes de usar el total.`,
        !onlyOther && s.monthsWithoutPurchases.length > 0 && `Sin compras cargadas en ${monthList(s.monthsWithoutPurchases)}.`,
        Number(s.incomePending) !== 0 && `Falta asignar categoría a ${pesos(s.incomePending)} de ingresos.`,
        Number(s.expensePending) !== 0 && `Falta asignar categoría a ${pesos(s.expensePending)} de gastos.`,
        Number(s.capitalGoods) !== 0 && `Hay ${pesos(s.capitalGoods)} en compras de bienes de uso. No se suman como gasto: la app calcula la amortización de los que están dados de alta en «Bienes de uso», en Contabilidad. Si vendió alguno, cargalo en «Venta de bienes de uso».`,
        inflation.business && inflation.applies && !inflation.split && !inflation.loaded && "Corresponde el ajuste por inflación de la empresa y no hay datos cargados: el resultado puede cambiar mucho. Cargalos en «Ajuste por inflación de la empresa».",
        inflation.business && !inflation.split && inflation.applies === null && yearClosed && `Falta el índice de diciembre de ${year}: no se sabe si corresponde el ajuste por inflación de la empresa.`,
        Number(s.cap.applied) !== 0 && `Las compras a monotributistas tienen tope: ${pesos(s.cap.applied)} no se deducen y ya están restados, como ajuste. El detalle está en «Compras a monotributistas».`,
        Number(s.proratedVat) !== 0 && `Hay ${pesos(s.proratedVat)} de IVA de compras con prorrateo. La parte que no se computó en IVA es gasto: cargala como ajuste.`,
        !onlyOther && s.categories.some((c) => isCashBasis(c.category)) && "La segunda y la cuarta categoría van por lo cobrado y lo pagado. La app usa la fecha de la factura: ajustá lo que se cobró o pagó en otro año.",
    ].filter((a): a is string => typeof a === "string");

    const has = (c: Category) => s.categories.some((x) => x.category === c && Number(x.net) !== 0);
    const taxAlerts = tax ? [
        (!yearClosed || missingMonths || Number(s.incomePending) !== 0 || Number(s.expensePending) !== 0) && "Es un cálculo provisorio: el año no terminó, o faltan meses o categorías.",
        data.modality === null && "Elegí abajo si presenta por el régimen general o por la declaración simplificada.",
        data.modality === "SIMPLIFIED" && "Simplificada: ARCA pide adhesión y ratificación todos los años en «Sistema Registral», y presentar y pagar en término para tener los beneficios. Los importes siguen el orden de sus cuatro módulos.",
        data.modality === "GENERAL" && data.wealth.items.length === 0 && "En el régimen general también se declara el patrimonio al inicio y al cierre del año y el consumo. Cargalo en «Patrimonio y monto consumido».",
        has(1) && year >= 2026 && "Desde 2026 están exentos los alquileres de viviendas (casa-habitación de quien alquila). Dejá en primera categoría sólo los que siguen gravados.",
        data.incomes.some((r) => onlyTaxedAbroad(r.country)) && "Hay rentas del exterior que por convenio sólo pagan en el otro país: están como exentas. No cargues ese impuesto en «Retenciones y pagos a cuenta».",
        data.incomes.some((r) => isForeignKind(r.kind) && !r.country) && "Elegí el país de cada renta del exterior: un convenio puede cambiar cómo se paga.",
        data.incomes.some((r) => r.kind === "DIVIDENDS") && "Dividendos: cargá el importe bruto, con lo retenido en «Retenciones de Ganancias». El 7 % vale para utilidades de ejercicios iniciados desde 2018.",
        Number(tax.investmentLoss) !== 0 && `Las inversiones dan pérdida de ${pesos(tax.investmentLoss)}: no baja las demás ganancias. Cargala en ${year + 1} como pérdida de inversiones de ${year}: vale cinco años.`,
        Number(tax.derivativeLoss) !== 0 && `Los derivados dan pérdida de ${pesos(tax.derivativeLoss)}: no baja las demás ganancias. Cargala en ${year + 1} como pérdida de derivados de ${year}: vale cinco años.`,
        Number(tax.foreignSalesLoss) !== 0 && `Las ventas del exterior dan pérdida de ${pesos(tax.foreignSalesLoss)}: no baja las demás ganancias, ni argentinas ni del exterior. Cargala en ${year + 1} como pérdida de ventas del exterior de ${year}: vale cinco años.`,
        Number(tax.foreignPropertyLoss) !== 0 && `Las ventas de inmuebles del exterior dan pérdida de ${pesos(tax.foreignPropertyLoss)}: sólo baja ganancias por ventas de inmuebles del exterior. Cargala en ${year + 1} como pérdida de inmuebles del exterior de ${year}: vale cinco años.`,
        data.incomes.some((r) => MARKET.includes(r.kind) && Number(r.expenses) > Number(r.amount)) && "Una inversión dio pérdida. No la cargues si la venta estaba exenta, ni si compró lo mismo, o algo muy parecido, dentro de las 72 horas anteriores o posteriores: en ese caso la pérdida se suma al costo de lo comprado.",
        year < 2026 && data.incomes.some((r) => r.kind === "PROPERTY" && Number(r.expenses) > Number(r.amount)) && "La venta de un inmueble dio pérdida: no baja las demás ganancias, y desde 2026 esas ventas están exentas.",
        data.incomes.some((r) => r.kind === "DIRECTOR" || r.kind === "MANAGING_PARTNER") && "Honorarios de director o socio administrador: van en el año en que la asamblea o la reunión de socios los aprobó. La parte que la sociedad no pudo deducir puede ser no computable: cargala como exenta.",
        !data.special.contributionsPaid && s.categories.some((c) => c.category >= 3) && "Si trabaja por su cuenta, dirige una sociedad o es socio, confirmá abajo los aportes de autónomos: sin ellos no hay deducción especial por esas rentas.",
        data.pensioner && !data.incomes.some((r) => r.kind === "PENSION") && "Marcaste que cumple las condiciones de jubilado, pero no hay una jubilación cargada en «Otras rentas».",
        tax.lossesNotIndexed.length > 0 && `La pérdida de ${tax.lossesNotIndexed.join(" y ")} va sin actualizar: falta el índice de diciembre de ${year} o el del año de origen.`,
        Object.entries(tax.lossesLeft).some(([y]) => Number(y) > year - 5) && `Quedan pérdidas para ${year + 1}, en pesos de su año: ${Object.entries(tax.lossesLeft).filter(([y]) => Number(y) > year - 5).map(([y, a]) => `${y}, ${pesos(a)}`).join("; ")}.`,
        has(3) && !data.special.personalWork && "Hay tercera categoría. Si trabaja personalmente en la actividad, marcalo abajo: habilita la deducción especial.",
        Number(tax.yearLoss) !== 0 && `El año da pérdida de ${pesos(tax.yearLoss)}. Cargala en ${year + 1} como pérdida de ${year}: se puede usar durante cinco años.`,
        Number(tax.bankTaxCarried) !== 0 && `Quedan ${pesos(tax.bankTaxCarried)} del impuesto a los débitos y créditos para usar en otros años.`,
        Number(tax.foreignLoss) !== 0 && `El exterior da pérdida de ${pesos(tax.foreignLoss)}: no baja la ganancia argentina. Cargala en ${year + 1} como pérdida del exterior de ${year}: vale cinco años.`,
        ...([["foreignLossesLeft", "Quedan pérdidas del exterior"], ["foreignCreditsLeft", "Queda impuesto pagado en el exterior"], ["investmentLossesLeft", "Quedan pérdidas de inversiones"], ["derivativeLossesLeft", "Quedan pérdidas de derivados"], ["foreignSalesLossesLeft", "Quedan pérdidas de ventas del exterior"], ["foreignPropertyLossesLeft", "Quedan pérdidas de inmuebles del exterior"]] as const).map(([k, text]) => { const rest = Object.entries(tax[k]).filter(([y]) => Number(y) > year - 5); return rest.length > 0 && `${text} para ${year + 1}, en pesos de su año: ${rest.map(([y, a]) => `${y}, ${pesos(a)}`).join("; ")}.`; }),
        ...shareBankTax.map((b) => Number(b.excess) !== 0 && `${b.note}: el impuesto a los débitos y créditos se computa hasta lo que aumenta el impuesto por esa sociedad (${pesos(b.used)}). Quedan ${pesos(b.excess)} sin usar.`),
    ].filter((a): a is string => typeof a === "string") : [];

    return (
        <>
            {copiedFromPrior && <p role="status">Las categorías, la forma de presentación, la familia y los bienes y deudas al inicio vienen de {year - 1}. Revisalas y guardá para confirmarlas en {year}.</p>}
            {books.missing.length > 0 && (
                <section className="card stack">
                    <h2>Para completar</h2>
                    <p>Lo demás ya salió de la app. Falta esto:</p>
                    <ul>{books.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                </section>
            )}
            <section className="card stack">
                <h2>Resultado por categoría</h2>
                {s.categories.length === 0 ? <p>Todavía no hay importes con categoría. Asignala abajo a cada actividad.</p> : (
                    <div style={{ overflowX: "auto" }}>
                        <table className="table table-cards">
                            <thead><tr><th>Categoría</th><th className="num">Ingresos</th><th className="num">Ajustes</th><th className="num">Gastos</th><th className="num">Ajustes</th><th className="num">Otras rentas</th><th className="num">Resultado</th></tr></thead>
                            <tbody>{s.categories.map((c) => (
                                <tr key={c.category}>
                                    <td><strong>{CATEGORY_LABEL[c.category]}</strong></td>
                                    <td className="num" data-label="Ingresos">{pesos(c.income)}</td><td className="num" data-label="Ajustes">{pesos(c.incomeAdjustments)}</td>
                                    <td className="num" data-label="Gastos">{pesos(c.expense)}</td><td className="num" data-label="Ajustes">{pesos(c.expenseAdjustments)}</td>
                                    <td className="num" data-label="Otras rentas">{pesos(c.other)}</td>
                                    <td className="num" data-label="Resultado"><strong>{pesos(c.net)}</strong></td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                )}
                {Number(s.exempt) !== 0 && <p>Rentas exentas o no computables, para informar: {pesos(s.exempt)}.</p>}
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

            <RegimeSection year={year} value={draft.regime} currentMonotributo={currentMonotributo} result={regime} transition={s.transition} disabled={!canEdit} onChange={(next) => change({ regime: next })} />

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
                <label style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}><input type="checkbox" disabled={!canEdit} style={{ flexShrink: 0 }} checked={draft.pensioner} onChange={(e) => change({ pensioner: e.target.checked })} /><span>Es jubilado o pensionado y no paga Bienes Personales, o lo paga sólo por su única vivienda</span></label>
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
                <h2>Otras rentas</h2>
                <p>Lo que no está facturado en la app: alquileres, inversiones, sociedades, honorarios de director, sueldos, jubilaciones y rentas del exterior. No repitas una factura ya cargada.</p>
                {shares.shares.length > 0 && <><p>Participaciones en sociedades simples, según los papeles de cada sociedad. El resultado, las retenciones y lo demás ya están sumados: no los repitas en esta pantalla.</p><ul>{shares.shares.map((s) => <li key={s.note}>{shareText(s)}</li>)}</ul></>}
                {shares.alerts.length > 0 && <ul>{shares.alerts.map((a) => <li key={a}>{a}</li>)}</ul>}
                {shares.shares.length > 0 && draft.incomes.some((r) => r.kind === "COMPANY_SHARE") && <p role="status">También hay una participación en sociedad simple cargada a mano. Si es la misma, quitala: se está sumando dos veces.</p>}
                {draft.incomes.map((r, i) => (
                    <fieldset key={i} disabled={!canEdit} style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "end" }}>
                        <legend>Renta {i + 1}</legend>
                        <label className="field" style={{ minWidth: 0, maxWidth: "100%" }}><span>Tipo</span><select style={{ maxWidth: "100%" }} value={r.kind} onChange={(e) => setIncome(i, { kind: e.target.value as IncomeKind })}>{Object.entries(INCOME_KINDS).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></label>
                        <label className="field"><span>{WAGES.includes(r.kind) ? "Total bruto del año" : r.kind === "COMPANY_SHARE" ? "Ganancia según su parte" : "Ingreso del año"}</span><input inputMode="decimal" placeholder="0,00" value={r.amount} onChange={(e) => setIncome(i, { amount: e.target.value })} /></label>
                        <label className="field"><span>{WAGES.includes(r.kind) ? "Aportes y descuentos" : r.kind === "COMPANY_SHARE" ? "Pérdida según su parte" : "Costo y gastos"}</span><input inputMode="decimal" placeholder="0,00" value={r.expenses} onChange={(e) => setIncome(i, { expenses: e.target.value })} /></label>
                        <label className="field"><span>Detalle</span><input maxLength={300} value={r.note} onChange={(e) => setIncome(i, { note: e.target.value })} /></label>
                        {isForeignKind(r.kind) && <CountryField value={r.country} onChange={(country) => setIncome(i, { country })} />}
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ incomes: draft.incomes.filter((_, j) => j !== i) })}>Quitar</button>
                    </fieldset>
                ))}
                {canEdit && <div><button type="button" className="btn btn-secondary btn-sm" onClick={() => change({ incomes: [...draft.incomes, { kind: "SALARY", amount: "", expenses: "", note: "" }] })}>Agregar renta</button></div>}
                <p>Los sueldos y jubilaciones salen del F.1357 que entrega quien paga. Desde 2026 están exentos los plazos fijos, también en moneda extranjera, y la venta de inmuebles del país.</p>
                {draft.incomes.some((r) => r.kind === "DERIVATIVES") && <p>Derivados: cargá las ganancias en «Ingreso del año» y las pérdidas en «Costo y gastos». Los contratos hechos en el exterior también van acá: para quien vive en el país son de fuente argentina. Los de cobertura de su actividad no van acá, porque su pérdida sí baja otras ganancias.</p>}
                {draft.incomes.some((r) => r.kind.startsWith("FOREIGN_")) && <p>Ventas del exterior: el precio va al tipo de cambio comprador y el costo al vendedor, los dos del Banco Nación del día de la venta. Si vendió un título hasta 15 días antes de cobrar el interés, cargá ese interés aparte, como renta del exterior. El impuesto de allá va en «Retenciones y pagos a cuenta». Si la ganancia argentina no alcanza, la pérdida argentina, la ganancia no imponible y las cargas de familia que sobran bajan estas ventas.</p>}
                {draft.incomes.some((r) => r.kind === "FOREIGN") && <p>Exterior: cargá todo en pesos, al tipo de cambio del Banco Nación del día de cada operación. El ingreso va antes del impuesto de allá, y ese impuesto, en «Retenciones y pagos a cuenta».</p>}
            </section>

            <AssetSalesSection person disposed={disposed} sales={draft.sales} settled={sales} disabled={!canEdit} start={`${year}-01-01`} end={`${year}-12-31`} onChange={(next) => change({ sales: next })} />

            <InflationSection year={year} value={draft.inflation} result={inflation} disabled={!canEdit} onChange={(next) => change({ inflation: next })} />

            <WealthSection year={year} simplified={draft.modality === "SIMPLIFIED"} value={draft.wealth} result={wealth} disabled={!canEdit} onChange={(next) => change({ wealth: next })}
                drawings={inflation.business && inflation.applies && !inflation.split ? { monthly: draft.inflation.movements.some((m) => m.kind === "WITHDRAWAL"), current: draft.inflation.drawings, set: (v) => change({ inflation: { ...draft.inflation, drawings: v } }) } : null} dirty={dirty} />

            <section className="card stack">
                <h2>Pérdidas de años anteriores</h2>
                <p>Cargá lo que queda de cada año, en pesos de ese año. Las de 2025 en adelante se actualizan por IPC. Las de inversiones, derivados y exterior van aparte.</p>
                <AmountFields labels={Object.fromEntries([5, 4, 3, 2, 1].map((n) => [`${year - n}`, `Pérdida de ${year - n}`]))} values={draft.losses} disabled={!canEdit} onChange={(k, v) => change({ losses: { ...draft.losses, [k]: v } })} />
                {([["investmentLosses", "De inversiones", "Pérdida de inversiones", "Ventas de acciones y cuotas, títulos, fondos comunes y monedas digitales. Se compensan entre sí, aunque paguen 5 % o 15 %, y no bajan otras ganancias. No incluyas inmuebles ni ventas exentas."], ["derivativeLosses", "De derivados", "Pérdida de derivados", "Futuros, opciones y otros que no son de cobertura. Sólo bajan ganancias de derivados."], ["foreignSalesLosses", "De ventas del exterior", "Pérdida de ventas del exterior", "Acciones, títulos, fondos y monedas digitales del exterior. Sólo bajan ganancias por ventas del mismo tipo en el exterior."], ["foreignPropertyLosses", "De inmuebles del exterior", "Pérdida de inmuebles del exterior", "Ventas de inmuebles del exterior comprados desde 2018. Sólo bajan ganancias por ventas de inmuebles del exterior."]] as const).map(([key, title, label, help]) => (
                    <details key={key} open={Object.keys(data[key]).length > 0}>
                        <summary>{title}</summary>
                        <p>{help}</p>
                        <AmountFields labels={Object.fromEntries([5, 4, 3, 2, 1].map((n) => [`${year - n}`, `${label} de ${year - n}`]))} values={draft[key]} disabled={!canEdit} onChange={(k, v) => change({ [key]: { ...draft[key], [k]: v } })} />
                    </details>
                ))}
                <details open={Object.keys({ ...data.foreign.losses, ...data.foreign.credits }).length > 0}>
                    <summary>De otras rentas del exterior</summary>
                    <p>Pérdidas e impuesto pagado afuera que quedaron sin usar. Sólo sirven contra ganancias del exterior y valen cinco años. El impuesto no se actualiza.</p>
                    {(["losses", "credits"] as const).map((m) => <AmountFields key={m} labels={Object.fromEntries([5, 4, 3, 2, 1].map((n) => [`${year - n}`, `${m === "losses" ? "Pérdida del exterior" : "Impuesto pagado afuera"} de ${year - n}`]))} values={draft.foreign[m]} disabled={!canEdit} onChange={(k, v) => change({ foreign: { ...draft.foreign, [m]: { ...draft.foreign[m], [k]: v } } })} />)}
                </details>
            </section>

            <section className="card stack">
                <h2>Otras deducciones</h2>
                <p>Cargá lo que pagó en el año, con comprobante. La app aplica los topes. No repitas lo que ya está como gasto de una categoría.</p>
                <AmountFields labels={DEDUCTION_LABEL} auto={{ SELF_EMPLOYED: { amount: books.selfEmployed, source: "la contabilidad" } }} values={draft.deductions} disabled={!canEdit} onChange={(k, v) => change({ deductions: { ...draft.deductions, [k]: v } })} />
                <details open={Object.keys(data.foreignDeductions).length > 0}>
                    <summary>Deducciones generales del exterior</summary>
                    <p>Sólo lo que sirvió para obtener rentas del exterior, con comprobante y en pesos al tipo de cambio vendedor. Los gastos propios de una renta o de una venta van con ella, en «Otras rentas». La prepaga y las donaciones no se restan acá.</p>
                    <p>Si un gasto también sirvió para rentas argentinas, cargá sólo la parte del exterior.{tax?.foreignShare && ` Según los ingresos brutos cargados, es el ${formatMoney(tax.foreignShare)} %.`} Lo que supere a las rentas del exterior queda como pérdida por cinco años y no baja la ganancia argentina.</p>
                    <AmountFields labels={FOREIGN_DEDUCTION_LABEL} values={draft.foreignDeductions} disabled={!canEdit} onChange={(k, v) => change({ foreignDeductions: { ...draft.foreignDeductions, [k]: v } })} />
                </details>
            </section>

            <section className="card stack">
                <h2>Retenciones y pagos a cuenta</h2>
                <p>Importá «Mis Retenciones» y se suman solas. Los anticipos y el impuesto al cheque salen de la contabilidad. Lo que escribas en un campo reemplaza al automático.</p>
                <WithholdingsSection rows={draft.withholdings} from={`${year}-01-01`} to={`${year}-12-31`} person disabled={!canEdit} onChange={(withholdings) => change({ withholdings })} />
                <AmountFields labels={PERSON_CREDIT_LABEL} auto={{ ...books.credits, ...(!monotributo && { BANK_TAX: { amount: books.bankTax, source: "la contabilidad" } }) }} values={draft.credits} disabled={!canEdit} onChange={(k, v) => change({ credits: { ...draft.credits, [k]: v } })} />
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
                                        <td data-label="Categoría"><CategorySelect label={`Categoría de ${name}`} disabled={!canEdit} empty={monotributo ? "Monotributo (exento)" : "Elegir"} value={draft.activities[a.code] ?? null} onChange={(v) => change({ activities: assign(draft.activities, a.code, v as Category | null) })} /></td>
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
                    <CategorySelect label="Categoría general de los gastos" disabled={!canEdit} empty={draft.defaultExpense === null && s.defaultExpense ? `Automática (${CATEGORY_LABEL[s.defaultExpense]})` : monotributo ? "Del monotributo (no se deducen)" : "Elegir"} value={draft.defaultExpense} onChange={(v) => change({ defaultExpense: v as Category | null })} />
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
                                    <td data-label="Categoría"><CategorySelect label={`Categoría de ${p.name || p.key}`} disabled={!canEdit} empty={general} notDeductible value={draft.suppliers[p.key] ?? null} onChange={(v) => change({ suppliers: assign(draft.suppliers, p.key, v) })} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            <BooksSection view={books} choices={draft.books} disabled={!canEdit} onChange={(next) => change({ books: next })} category={(p) => <CategorySelect {...p} disabled={!canEdit} notDeductible />} />

            <MonotributoCapSection cap={s.cap} choices={draft.monotributistas} disabled={!canEdit} onChange={(next) => change({ monotributistas: next })} />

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
