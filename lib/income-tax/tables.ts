/**
 * Montos anuales de ARCA para la declaración de personas humanas: los que rigen desde el 1° de julio del año
 * (decreto 862/2019, artículo sin número a continuación del 102). Fuentes en docs/normativa/ganancias-personas-humanas.md.
 */
export interface YearTable {
    /** Art. 30: ganancia no imponible, cónyuge, hijo, hijo incapacitado y deducción especial del apartado 1. */
    exempt: string; spouse: string; child: string; disabledChild: string; special: string; specialNew: string;
    /** Apartado 2: sueldos y jubilaciones. */
    specialWages: string;
    /** Deducción específica de jubilados: ocho veces la suma de los haberes mínimos del año. */
    pensioner: string;
    /** Art. 85 inc. b) e i): seguro de vida y seguro de retiro, cada uno. */
    insurance: string;
    /** Art. 94: desde, impuesto fijo, porcentaje sobre el excedente. */
    scale: readonly (readonly [from: string, fixed: string, rate: number])[];
}
export const TABLES: Readonly<Record<number, YearTable>> = {
    2025: {
        exempt: "4507505.52", spouse: "4245166.13", child: "2140852.77", disabledChild: "4281705.53", special: "15776269.32", specialNew: "18030022.08", specialWages: "21636026.50", pensioner: "29194257.68", insurance: "573817.13",
        scale: [["0", "0", 5], ["1749901.45", "87495.07", 9], ["3499802.89", "244986.20", 12], ["5249704.34", "454974.38", 15], ["7874556.52", "848702.20", 19], ["15749113.04", "2344867.94", 23], ["23623669.56", "4156015.94", 27], ["35435504.34", "7345211.33", 31], ["53153256.52", "12837714.51", 35]],
    },
    2026: {
        exempt: "6019671.36", spouse: "5669323.06", child: "2859060.31", disabledChild: "5718120.60", special: "21068849.78", specialNew: "24078685.46", specialWages: "28894422.56", pensioner: "38792544.64", insurance: "753472.14",
        scale: [["0", "0", 5], ["2336953.69", "116847.68", 9], ["4673907.36", "327173.52", 12], ["7010861.05", "607607.96", 15], ["10516291.59", "1133422.54", 19], ["21032583.18", "3131517.94", 23], ["31548874.77", "5550265.01", 27], ["47323312.16", "9809363.10", 31], ["70984968.25", "17144476.49", 35]],
    },
};
