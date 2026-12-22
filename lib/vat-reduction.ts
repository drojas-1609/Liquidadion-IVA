/**
 * Reducción del saldo técnico de IVA para quien dejó el Monotributo (segundo
 * artículo sin número a continuación del art. 21 del Anexo de la Ley 24.977,
 * incorporado por el art. 12 de la Ley 27.618). Se aplica sobre débito − crédito
 * del período, si es positivo: 50 % el primer año calendario siguiente a la
 * exclusión o renuncia, 30 % el segundo y 10 % el tercero.
 *
 * ARCA la concede a pedido. La caracterización 519 la confirma, pero que no venga
 * en el padrón no la descarta (hay un caso real con la reducción en IVA Simple y
 * sin la 519). El primer año siempre lo confirma el estudio en la ficha.
 */
export const VAT_REDUCTION_PERCENTS = [50, 30, 10] as const;
/** Año del primer goce posible: el régimen permanente rige desde 2021. */
export const VAT_REDUCTION_MIN_YEAR = 2022;
export const VAT_REDUCTION_CHARACTERIZATION = "519";
export const VAT_REDUCTION_LABEL = "Reducción del saldo técnico (Ley 27.618, art. 12)";

export function vatReductionPercent(firstYear: number | null | undefined, year: number): number {
    return firstYear ? VAT_REDUCTION_PERCENTS[year - firstYear] ?? 0 : 0;
}

interface ArcaRegistration {
    taxes: ReadonlyArray<{ id: string; description: string; status: string | null; period?: string | null }>;
    characterizations?: ReadonlyArray<{ id: string; description: string; period: string | null; requestedOn: string | null }>;
}

/** AAAAMM (impuestos) o AAAAMMDD (caracterizaciones) → MM/AAAA. */
const month = (period: string | null | undefined) => (/^\d{6}(\d{2})?$/.test(period ?? "") ? `${period!.slice(4, 6)}/${period!.slice(0, 4)}` : null);

/**
 * Lo que informa el padrón sobre el beneficio. El año sugerido es el siguiente al
 * alta en IVA; si el alta en Autónomos es de otro año, no se sugiere ninguno: lo
 * define el usuario.
 */
export function vatReductionEvidence(person: ArcaRegistration) {
    const found = person.characterizations?.find((c) => c.id === VAT_REDUCTION_CHARACTERIZATION) ?? null;
    const vat = month(person.taxes.find((t) => t.id === "30")?.period);
    const selfEmployed = month(person.taxes.find((t) => /aut[oó]nomo/i.test(t.description))?.period);
    const conflict = !!vat && !!selfEmployed && vat.slice(3) !== selfEmployed.slice(3);
    const year = vat ? Number(vat.slice(3)) + 1 : null;
    return {
        characterized: !!found, characterizedSince: month(found?.period), vatSince: vat, selfEmployedSince: selfEmployed, conflict,
        characterizations: (person.characterizations ?? []).map((c) => `${c.id} ${c.description}`.trim()),
        suggestedYear: !conflict && year !== null && year >= VAT_REDUCTION_MIN_YEAR ? year : null,
    };
}
