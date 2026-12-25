import { formatMoney } from "../format";
import { plusYear, dmy } from "./asset-sales-types";
import type { YearData, YearRegime } from "./types";

/** El régimen del cliente en el año: desde from rige el nuevo (Ley 24.977, arts. 19 y 21; decreto 1/2010, arts. 41 y 42). */
export function settleRegime(regime: YearRegime, year: number, currentMonotributo: boolean) {
    const { kind, from } = regime, start = `${year}-01-01`;
    const changed = kind === "TO_GENERAL" || kind === "TO_MONOTRIBUTO";
    return {
        /** Monotributo todo el año. Sin elección, la condición actual del cliente. */
        monotributo: kind === "MONOTRIBUTO" || (kind === "" && currentMonotributo) || (kind === "TO_MONOTRIBUTO" && from === start),
        /** El año tiene meses de los dos regímenes. */
        split: changed && from !== start,
        /** ¿Esa fecha es del monotributo? Sólo para años con cambio. */
        simplified: (date: string) => (kind === "TO_GENERAL" ? date < from : kind === "TO_MONOTRIBUTO" && date >= from),
        /** Desde cuándo cuentan las compras de los 12 meses anteriores (Ley 24.977, primer artículo sin número a continuación del 21). */
        transitionFrom: kind === "TO_GENERAL" && year >= 2022 ? plusYear(from, -1) : null,
        generalMonths: !changed ? 12 : kind === "TO_GENERAL" ? 13 - Number(from.slice(5, 7)) : Number(from.slice(5, 7)) - 1,
    };
}
export type SettledRegime = ReturnType<typeof settleRegime>;

/** letters: letra y fecha de cada venta del año. Propone; decide el estudio. */
export function suggestRegime(regime: YearRegime, year: number, settled: SettledRegime, letters: readonly { letter: string; date: string }[]) {
    const c = letters.filter((l) => l.letter === "C").map((l) => l.date).sort(), ab = letters.filter((l) => "ABM".includes(l.letter)).map((l) => l.date).sort();
    if (regime.kind !== "") {
        const odd = regime.kind === "GENERAL" ? c : regime.kind === "MONOTRIBUTO" ? ab : [...c.filter((d) => !settled.simplified(d)), ...ab.filter((d) => settled.simplified(d))];
        return { suggestion: null, note: odd.length > 0 ? `Hay ${odd.length} ${odd.length === 1 ? "venta cuya letra no coincide" : "ventas cuya letra no coincide"} con el régimen elegido, la primera del ${dmy(odd.sort()[0])}. Revisá la fecha.` : null };
    }
    const propose = (kind: YearRegime["kind"], from: string, note: string) => ({ suggestion: { kind, from }, note });
    if (c.length > 0 && ab.length > 0) {
        const general = c.at(-1)! < ab[0];
        if (!general && ab.at(-1)! >= c[0]) return { suggestion: null, note: "Hay facturas C mezcladas con A o B: si cambió de régimen en el año, elegí la fecha." };
        const [last, first] = general ? [c.at(-1)!, ab[0]] : [ab.at(-1)!, c[0]];
        // Lo común es que rija desde el primero del mes; si en ese mes hay de las dos, fue un día puntual.
        const from = last.slice(0, 7) === first.slice(0, 7) ? first : `${first.slice(0, 7)}-01`;
        return propose(general ? "TO_GENERAL" : "TO_MONOTRIBUTO", from, `Hasta el ${dmy(last)} hay facturas ${general ? "C" : "A o B"} y desde el ${dmy(first)}, ${general ? "A o B" : "C"}. Parece un cambio de régimen desde el ${dmy(from)}.`);
    }
    if (c.length > 0 && !settled.monotributo) return propose("MONOTRIBUTO", "", `Las ventas de ${year} son facturas C. Si era monotributista todo el año, elegilo; si es exento en IVA, elegí «Régimen general».`);
    if (ab.length > 0 && settled.monotributo) return propose("GENERAL", "", `Las ventas de ${year} son facturas A o B, aunque hoy es monotributista.`);
    return { suggestion: null, note: null };
}

const pesos = (v: string) => `$ ${formatMoney(v)}`;
/** Lo que hay que revisar a mano en un año con cambio. */
export function regimeNotes(data: YearData, year: number, r: SettledRegime): string[] {
    if (!r.split) return [];
    const has = (reason: string) => data.adjustments.some((a) => a.reason === reason), toGeneral = data.regime.kind === "TO_GENERAL", outside = data.sales.filter((s) => s.sold.startsWith(`${year}-`) && r.simplified(s.sold));
    return [
        `La app separa por fecha de factura: lo del monotributo queda exento. Si facturó en un régimen y cobró en el otro, y es segunda o cuarta categoría, no lo mueve: corregilo con un ajuste si corresponde.`,
        ...(has("AMORTIZATION") ? [`Amortizaciones: cargá sólo la parte de los ${r.generalMonths} meses del régimen general (decreto 1/2010, art. 42).`] : []),
        ...(toGeneral ? ["Si lo excluyeron, el impuesto integrado que pagó desde esa fecha es pago a cuenta: cargalo en «Retenciones y pagos a cuenta». Si renunció, no corresponde."] : []),
        ...(data.incomes.some((i) => i.kind === "MONOTRIBUTO") ? ["También hay ingresos del monotributo cargados en «Otras rentas»: no repitas los facturados en la app."] : []),
        ...outside.map((s) => `${s.name}: se vendió por ${pesos(s.price)} cuando era monotributista, pero la venta está sumada al resultado. Si es exenta, quitala de «Venta de bienes de uso».`),
    ];
}
