import * as XLSX from "xlsx";

/** Planilla con el formato de la de FACPCE (valores SINTÉTICOS, no la serie real). */
export function syntheticWorkbook(rows: [number, number, number | "*"][], opts: { header?: [string, string]; note?: string } = {}): Buffer {
    const serial = (y: number, m: number) => (Date.UTC(y, m - 1, 1) - Date.UTC(1899, 11, 30)) / 86400000;
    const aoa: unknown[][] = [
        ["RESOLUCIÓN TÉCNICA N° 6\r\n\"ESTADOS CONTABLES EN MONEDA HOMOGENEA\"\r\nÍNDICE DEFINIDO POR LA RESOLUCIÓN DE JG 539/18"],
        [],
        opts.header ?? ["MES", "IPC NACIONAL EMPALME IPIM"],
        ...rows.map(([y, m, v]) => [serial(y, m), v]),
        [],
        [opts.note ?? "*   Teniendo en cuenta el Calendario de difusión que publica el INDEC en su página WEB, el Índice de precios al consumidor con cobertura nacional del mes de febrero/31, será públicado en la Web de FACPCE el día 16/03/2031."],
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "ipc empalme ipim");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
/** 14 meses sintéticos (ene/2030 a feb/2031) con el último pendiente. */
export const SERIES: [number, number, number | "*"][] = [
    [2030, 1, 100.123456789012], [2030, 2, 102.5], [2030, 3, 104.25], [2030, 4, 106], [2030, 5, 108.75], [2030, 6, 110],
    [2030, 7, 112.5], [2030, 8, 115], [2030, 9, 117.5], [2030, 10, 120], [2030, 11, 122.5], [2030, 12, 125], [2031, 1, 127.5], [2031, 2, "*"],
];
