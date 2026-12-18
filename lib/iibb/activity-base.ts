import { Prisma } from "@prisma/client";
import { ARBA_ART163_NOTICE, arbaArt163Codes } from "./special-regimes";
import { D, roundMoney, sum } from "../decimal";

/**
 * IIBB por actividad (fase F1, contribuyente LOCAL de una jurisdicción).
 *
 * Criterio del estudio (20/11/2026): cada venta se asigna a una actividad
 *   1. corrección manual del comprobante, si la hay;
 *   2. si no, la actividad asignada a su punto de venta;
 *   3. si no, la actividad principal del cliente.
 * El impuesto es Σ (base de la actividad × alícuota de la actividad en la
 * jurisdicción), redondeado por actividad. Si una actividad no tiene alícuota
 * informada (o la venta no tiene actividad), se usa la alícuota de respaldo
 * de la ficha y se informa como advertencia: nunca se inventa una alícuota.
 */

export type ActivitySource = "MANUAL" | "POS" | "PRINCIPAL" | "NONE";
export type RateSource = "ACTIVITY" | "EXEMPT" | "FALLBACK";

export interface IibbActivityRate {
    code: string;
    description: string;
    /** Alícuota en la jurisdicción (porcentaje); null = sin informar. */
    rate: Prisma.Decimal | null;
    exempt: boolean;
    /**
     * Fase F2: la alícuota no está confirmada para el año del período y se tomó
     * de la ficha (año en curso). Se liquida igual, con advertencia.
     */
    fromProfile?: boolean;
    /** Impuesto mínimo mensual de la actividad (F2), si lo hay. */
    minimum?: Prisma.Decimal | null;
    /** Alícuota adicional que se liquida aparte (p. ej. FFSS de Tierra del Fuego). */
    additional?: { label: string; rate: Prisma.Decimal } | null;
}

export interface IibbActivityConfig {
    strictFiscalCodes?: boolean;
    jurisdictionCode: string;
    principalCode: string | null;
    /** Punto de venta → código de actividad. */
    posMap: Readonly<Record<number, string>>;
    activities: readonly IibbActivityRate[];
    /** Año fiscal del período (para las advertencias). */
    fiscalYear?: number;
    /**
     * Base por diferencia (criterio del estudio): costo de prestadores por
     * actividad = compras del período a los prestadores marcados (netas de IVA;
     * facturas C por el total) + ajuste manual del período.
     */
    costs?: Readonly<Record<string, { providers: Prisma.Decimal; adjustment: Prisma.Decimal }>>;
    /** Compras de prestadores «reparto manual» sin repartir: no restaron (se advierte). */
    pendingCostInvoices?: number;
    /**
     * Modo de base por actividad (criterio del estudio con fundamento, ficha IIBB).
     * TAXED_ONLY: la base es sólo lo gravado de las ventas (neto gravado + neto
     * sin discriminar); el no gravado y el exento quedan afuera y no se restan
     * prestadores. P. ej. comisión discriminada en la factura (Santa Cruz,
     * Código Fiscal arts. 181 y 186 inc. 3; docs/normativa/santa-cruz-codigo-fiscal-iibb.md).
     */
    baseModes?: Readonly<Record<string, { mode: IibbBaseMode; basis: string }>>;
}

export const IIBB_BASE_MODES = ["TAXED_ONLY"] as const;
export type IibbBaseMode = (typeof IIBB_BASE_MODES)[number];
export const isIibbBaseMode = (m: string): m is IibbBaseMode => (IIBB_BASE_MODES as readonly string[]).includes(m);

/** Ventas agrupadas: base IIBB con signo por punto de venta y corrección manual. */
export interface IibbSaleSlice {
    pointOfSale: number | null;
    manualCode: string | null;
    base: Prisma.Decimal;
    /** Parte gravada de `base` (neto gravado + neto sin discriminar), con signo. undefined: sin detalle (filas heredadas). */
    taxedBase?: Prisma.Decimal;
}

export interface IibbActivityLine {
    /** null: ventas sin actividad asignable. */
    code: string | null;
    description: string;
    base: Prisma.Decimal;
    rate: Prisma.Decimal;
    tax: Prisma.Decimal;
    rateSource: RateSource;
    /** Cómo se asignaron sus ventas (puede haber varias fuentes). */
    sources: ActivitySource[];
    /** Adicional de la actividad sobre la misma base (se suma aparte, como «Adicionales» en la DDJJ). */
    additional?: { label: string; rate: Prisma.Decimal; amount: Prisma.Decimal } | null;
    /** Base por diferencia: ventas de la actividad, costo de prestadores (compras + ajuste) y el detalle. `base` = ventas − costo (≥ 0). */
    difference?: { sales: Prisma.Decimal; providers: Prisma.Decimal; adjustment: Prisma.Decimal; cost: Prisma.Decimal; clamped: boolean } | null;
    /** Base «solo gravado»: ventas de la actividad, no gravado y exento excluidos, y el fundamento cargado. `base` = ventas − excluido. */
    taxedOnly?: { sales: Prisma.Decimal; excluded: Prisma.Decimal; basis: string } | null;
}

export interface IibbActivityResult {
    lines: IibbActivityLine[];
    base: Prisma.Decimal;
    tax: Prisma.Decimal;
    /** Alícuota efectiva (impuesto / base), para pantallas y exportaciones. */
    effectiveRate: Prisma.Decimal;
    warnings: string[];
    /**
     * Mínimo mensual (F2, criterio del estudio del 24/11/2026): el mayor mínimo
     * de las actividades del cliente en la jurisdicción contra el impuesto total.
     * `applied` = el impuesto del mes quedó en el mínimo. null = sin mínimos.
     */
    minimum: { amount: Prisma.Decimal; code: string; calculatedTax: Prisma.Decimal; applied: boolean } | null;
    /** Adicionales por sigla (p. ej. FFSS) y su total; no forman parte de `tax`. */
    additionals: Array<{ label: string; amount: Prisma.Decimal }>;
    additionalsTotal: Prisma.Decimal;
}

export function resolveActivity(slice: Pick<IibbSaleSlice, "pointOfSale" | "manualCode">, cfg: IibbActivityConfig): { code: string | null; source: ActivitySource } {
    const known = (c: string | null | undefined): c is string => !!c && cfg.activities.some((a) => a.code === c);
    if (known(slice.manualCode)) return { code: slice.manualCode, source: "MANUAL" };
    if (cfg.strictFiscalCodes && slice.manualCode) return { code: null, source: "NONE" };
    const pos = slice.pointOfSale != null ? cfg.posMap[slice.pointOfSale] : undefined;
    if (known(pos)) return { code: pos, source: "POS" };
    if (cfg.strictFiscalCodes && pos) return { code: null, source: "NONE" };
    if (known(cfg.principalCode)) return { code: cfg.principalCode, source: "PRINCIPAL" };
    return { code: null, source: "NONE" };
}

const pct = (r: Prisma.Decimal) => r.toFixed(2).replace(".", ",");

export function iibbByActivity(slices: readonly IibbSaleSlice[], cfg: IibbActivityConfig, fallbackRate: Prisma.Decimal): IibbActivityResult {
    const groups = new Map<string, { code: string | null; base: Prisma.Decimal[]; taxed: Prisma.Decimal[]; untaxedDetail: boolean; sources: Set<ActivitySource> }>();
    const empty = (code: string | null) => ({ code, base: [] as Prisma.Decimal[], taxed: [] as Prisma.Decimal[], untaxedDetail: false, sources: new Set<ActivitySource>() });
    for (const s of slices) {
        const r = resolveActivity(s, cfg);
        const key = r.code ?? "";
        const g = groups.get(key) ?? empty(r.code);
        g.base.push(s.base);
        g.taxed.push(s.taxedBase ?? s.base);
        if (s.taxedBase === undefined) g.untaxedDetail = true;
        g.sources.add(r.source);
        groups.set(key, g);
    }
    // Una actividad con costo de prestadores aparece aunque no tenga ventas (su base queda en 0 y se advierte).
    const warnings: string[] = [];
    for (const code of Object.keys(cfg.costs ?? {})) {
        if (!cfg.activities.some((a) => a.code === code)) {
            warnings.push(`Hay costo de prestadores asignado a la actividad ${code}, que ya no está en la ficha: no se restó. Revisá los prestadores.`);
            continue;
        }
        if (!groups.has(code)) groups.set(code, empty(code));
    }
    for (const code of Object.keys(cfg.baseModes ?? {})) {
        if (!cfg.activities.some((a) => a.code === code)) warnings.push(`Hay un modo de base cargado para la actividad ${code}, que ya no está en la ficha: no se aplicó.`);
    }
    if (!cfg.principalCode || !cfg.activities.some((a) => a.code === cfg.principalCode)) {
        warnings.push("El cliente no tiene actividad principal de IIBB definida.");
    }
    const art163 = arbaArt163Codes(cfg.jurisdictionCode, cfg.activities.map((a) => a.code));
    if (art163.length > 0) warnings.push(`${ARBA_ART163_NOTICE} Actividades: ${art163.join(", ")}.`);
    const lines: IibbActivityLine[] = [];
    for (const g of [...groups.values()].sort((a, b) => (a.code ?? "~").localeCompare(b.code ?? "~"))) {
        const sales = sum(g.base);
        const known = !!g.code && cfg.activities.some((a) => a.code === g.code);
        const bm = known ? cfg.baseModes?.[g.code as string] : undefined;
        const c = known ? cfg.costs?.[g.code as string] : undefined;
        let base = sales;
        let difference: IibbActivityLine["difference"] = null;
        let taxedOnly: IibbActivityLine["taxedOnly"] = null;
        if (bm?.mode === "TAXED_ONLY") {
            base = sum(g.taxed);
            taxedOnly = { sales, excluded: sales.minus(base), basis: bm.basis };
            warnings.push(`Actividad ${g.code}: base sólo con lo gravado (criterio del estudio): se excluyeron $ ${taxedOnly.excluded.toFixed(2)} no gravados o exentos. Fundamento: ${bm.basis}`);
            if (g.untaxedDetail) warnings.push(`Actividad ${g.code}: hay ventas cargadas sin el detalle de gravado, no gravado y exento; entraron completas a la base.`);
            if (c && !c.providers.plus(c.adjustment).isZero()) warnings.push(`Actividad ${g.code}: no se restaron $ ${c.providers.plus(c.adjustment).toFixed(2)} de prestadores y ajustes, porque la base sólo con lo gravado ya deja afuera lo de terceros.`);
        } else if (c) {
            const cost = c.providers.plus(c.adjustment);
            const diff = sales.minus(cost);
            const clamped = diff.isNegative();
            base = clamped ? D(0) : diff;
            difference = { sales, providers: c.providers, adjustment: c.adjustment, cost, clamped };
            if (clamped) warnings.push(`Actividad ${g.code}: el costo de prestadores supera las ventas del período; la base quedó en 0 (revisá prestadores y ajustes).`);
        }
        const act = g.code ? cfg.activities.find((a) => a.code === g.code) ?? null : null;
        let rate: Prisma.Decimal;
        let rateSource: RateSource;
        if (act?.exempt) {
            rate = D(0);
            rateSource = "EXEMPT";
        } else if (act?.rate != null) {
            rate = act.rate;
            rateSource = "ACTIVITY";
        } else {
            rate = fallbackRate;
            rateSource = "FALLBACK";
            if (!base.isZero()) {
                warnings.push(
                    act
                        ? `La actividad ${act.code} no tiene alícuota informada en la jurisdicción ${cfg.jurisdictionCode}: se usó la alícuota de respaldo (${pct(fallbackRate)} %).`
                        : `Hay ventas sin actividad asignada: se usó la alícuota de respaldo (${pct(fallbackRate)} %).`,
                );
            }
        }
        if (act?.fromProfile && !base.isZero() && rateSource !== "FALLBACK") {
            warnings.push(
                `La alícuota de la actividad ${act.code} no está confirmada para ${cfg.fiscalYear ?? "el año del período"}: se usó la de la ficha del cliente.`,
            );
        }
        const additional = act?.additional && !act.exempt ? { label: act.additional.label, rate: act.additional.rate, amount: roundMoney(base.times(act.additional.rate).div(100)) } : null;
        lines.push({
            code: g.code,
            description: act?.description ?? "Sin actividad asignada",
            base,
            rate,
            tax: roundMoney(base.times(rate).div(100)),
            rateSource,
            sources: [...g.sources].sort(),
            ...(additional ? { additional } : {}),
            ...(difference ? { difference } : {}),
            ...(taxedOnly ? { taxedOnly } : {}),
        });
    }
    if (cfg.pendingCostInvoices) {
        warnings.push(`Hay ${cfg.pendingCostInvoices} compra(s) de prestadores con reparto manual sin repartir: no se restaron de ninguna base. Repartilas en «Ventas por actividad de IIBB».`);
    }
    if (lines.some((l) => l.difference)) {
        const control = cfg.jurisdictionCode === "920"
            ? "Santa Cruz, art. 181 del Código Fiscal. Verificá las transferencias a comitentes del período y excluí compraventas por cuenta propia. La factura de compra sola no acredita la transferencia."
            : "Verificá el encuadre y los importes deducibles de la jurisdicción.";
        warnings.push("Base por diferencia (criterio del estudio). Se descuentan compras netas de IVA (facturas C por el total) con los ajustes cargados. " + control);
    }
    const base = sum(lines.map((l) => l.base));
    const calculatedTax = sum(lines.map((l) => l.tax));
    let minimum: IibbActivityResult["minimum"] = null;
    for (const a of cfg.activities) {
        if (a.minimum != null && !a.exempt && (minimum === null || a.minimum.greaterThan(minimum.amount))) minimum = { amount: a.minimum, code: a.code, calculatedTax, applied: false };
    }
    let tax = calculatedTax;
    if (minimum && minimum.amount.greaterThan(calculatedTax)) {
        minimum.applied = true;
        tax = minimum.amount;
        warnings.push(`Se aplicó el impuesto mínimo mensual de la actividad ${minimum.code} ($ ${minimum.amount.toFixed(2)}): el impuesto calculado ($ ${calculatedTax.toFixed(2)}) es menor.`);
    }
    const byLabel = new Map<string, Prisma.Decimal[]>();
    for (const l of lines) if (l.additional) byLabel.set(l.additional.label, [...(byLabel.get(l.additional.label) ?? []), l.additional.amount]);
    const additionals = [...byLabel.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, xs]) => ({ label, amount: sum(xs) }));
    // La alícuota efectiva sigue siendo la del cálculo por actividad (sin el mínimo ni los adicionales).
    return { lines, base, tax, effectiveRate: base.isZero() ? (lines[0]?.rate ?? fallbackRate) : calculatedTax.div(base).times(100).toDecimalPlaces(6), warnings, minimum, additionals, additionalsTotal: sum(additionals.map((a) => a.amount)) };
}
