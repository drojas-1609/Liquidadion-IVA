import type { YearData } from "./types";

/**
 * Convenios amplios vigentes para evitar la doble imposición. Fuentes y límites en docs/normativa/convenios-doble-imposicion.md.
 * method: sin dato, crédito según la ley argentina; SOURCE, sólo grava el otro país; WIDE, el crédito también alcanza al impuesto
 * por rentas argentinas. unread: no está en la guía de métodos de ARCA. caps: topes de lo que puede cobrar el otro país, leídos del texto.
 */
interface Country { name: string; law?: string; method?: "SOURCE" | "WIDE"; unread?: true; caps?: string }
const COUNTRY: Readonly<Record<string, Country>> = {
    DE: { name: "Alemania", law: "22.025" },
    AU: { name: "Australia", law: "25.238", method: "WIDE" },
    AT: { name: "Austria", law: "27.803", unread: true },
    BE: { name: "Bélgica", law: "24.850" },
    BO: { name: "Bolivia", law: "21.780", method: "SOURCE" },
    BR: { name: "Brasil", law: "22.675 y 27.441", caps: "dividendos, 15 % (10 % si cobra una sociedad con 25 % o más del capital durante 365 días); intereses, 15 %; regalías, 10 %, o 15 % por marcas" },
    CA: { name: "Canadá", law: "24.398" },
    CL: { name: "Chile", law: "27.274" },
    CN: { name: "China", law: "27.780", unread: true },
    DK: { name: "Dinamarca", law: "24.838" },
    AE: { name: "Emiratos Árabes Unidos", law: "27.496" },
    ES: { name: "España", law: "26.918", caps: "dividendos, 15 % (10 % si cobra una sociedad con 25 % o más del capital); intereses, 12 %; venta de acciones de sociedades españolas que no sean inmobiliarias, 15 % de la ganancia (10 % con 25 % o más del capital)" },
    FI: { name: "Finlandia", law: "24.654" },
    FR: { name: "Francia", law: "22.357" },
    IT: { name: "Italia", law: "22.747" },
    MX: { name: "México", law: "27.334" },
    NO: { name: "Noruega", law: "25.461" },
    NL: { name: "Países Bajos", law: "24.933" },
    QA: { name: "Qatar", law: "27.608", unread: true },
    GB: { name: "Reino Unido", law: "24.727" },
    RU: { name: "Rusia", law: "26.185" },
    SE: { name: "Suecia", law: "24.795", method: "WIDE" },
    CH: { name: "Suiza", law: "27.010" },
    TR: { name: "Turquía", law: "27.754", unread: true },
    US: { name: "Estados Unidos" },
    UY: { name: "Uruguay" },
    XX: { name: "Otro país" },
};
export const COUNTRY_NAMES = Object.entries(COUNTRY).map(([code, c]) => [code, c.name] as const);
export const isCountry = (v: unknown): v is string | undefined => v === undefined || (typeof v === "string" && Object.hasOwn(COUNTRY, v));
export const onlyTaxedAbroad = (country: string | undefined) => !!country && COUNTRY[country].method === "SOURCE";

/** Qué cambia por el convenio, para mostrar junto a la renta. */
export function treatyHint(country: string): string {
    const { law, method, unread, caps } = COUNTRY[country];
    if (!law) return "Sin convenio amplio vigente en el listado oficial: se declara acá y se descuenta lo pagado allá, según la ley argentina.";
    const start = `Convenio vigente (ley ${law}): `;
    if (method === "SOURCE") return `${start}sólo paga allá. La app no la suma a la ganancia gravada ni descuenta ese impuesto. Vale si la renta nace en ese país: inmuebles de allá, dividendos o acciones de sociedades de allá, trabajo hecho allá. El transporte internacional es la excepción: paga sólo acá, no elijas este país.`;
    if (method === "WIDE") return `${start}el descuento puede alcanzar también al impuesto por ganancias argentinas. La app no lo calcula: usa el límite de la ley. Revisalo a mano.`;
    return `${start}${unread ? "no está en la guía de métodos de ARCA. La app descuenta lo pagado allá según la ley argentina: revisá el texto." : "se declara acá y se descuenta lo pagado allá, según la ley argentina."} ${caps ? `Topes de lo que puede cobrar ese país: ${caps}.` : "Revisá en el convenio hasta cuánto puede cobrar ese país."} Si cobró de más, el excedente se reclama allá: la app no lo recorta.`;
}

/** Lo que sólo paga en el otro país pasa a exento: no se grava, pero justifica patrimonio. */
export const applyTreaties = (data: YearData): YearData => ({ ...data, incomes: data.incomes.map((r) => (onlyTaxedAbroad(r.country) ? { kind: "EXEMPT", amount: r.amount, expenses: r.expenses, note: r.note } : r)) });
