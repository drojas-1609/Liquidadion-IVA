import { describe, expect, it } from "vitest";
import { columnOptions, filterRows, NO_FILTERS, parseAmount, parseTableState, tableParams, type FilterColumn } from "@/lib/table-filter";

interface Row { fecha: string; nombre: string; importe: string; estado: string }
const rows: Row[] = [
    { fecha: "02/11/2026", nombre: "Niquel Sintético", importe: "$ 1.500,00", estado: "Pendiente" },
    { fecha: "15/10/2026", nombre: "Álamo Inventado", importe: "$ -300,50", estado: "Se computa" },
    { fecha: "—", nombre: "zeta", importe: "—", estado: "Pendiente" },
];
const columns: FilterColumn<Row>[] = [
    { key: "fecha", label: "Fecha", kind: "date", text: (r) => r.fecha }, { key: "nombre", label: "Nombre", text: (r) => r.nombre },
    { key: "importe", label: "Importe", kind: "amount", text: (r) => r.importe }, { key: "estado", label: "Estado", kind: "options", text: (r) => r.estado },
];
const names = (values: Record<string, string>, sort: string | null = null, desc = false) => filterRows(rows, columns, { values, sort, desc }).map((r) => r.nombre[0]).join("");

describe("filtros por columna", () => {
    it("lee importes con formato argentino o con punto decimal", () => {
        expect(["$ 1.234,56", "1234.56", "-302,07", "1.000", "0.00", "—", "abc"].map(parseAmount)).toEqual([1234.56, 1234.56, -302.07, 1000, 0, null, null]);
    });
    it("texto sin distinguir acentos ni mayúsculas; combina columnas", () => {
        expect(names({ nombre: "alamo" })).toBe("Á");
        expect(names({ fecha: "/11/", estado: "Pendiente" })).toBe("N");
        expect(names({ estado: "Pend" })).toBe("");
    });
    it("importe: exacto, una parte, mayor y menor; un límite mal escrito no oculta nada", () => {
        expect([names({ importe: "1500" }), names({ importe: "300,5" }), names({ importe: ">1.000" }), names({ importe: "<0" }), names({ importe: ">x" })]).toEqual(["N", "Á", "N", "Á", "NÁz"]);
    });
    it("ordena fechas e importes por su valor y deja lo vacío al final", () => {
        expect([names({}, "fecha"), names({}, "fecha", true), names({}, "importe"), names({}, "nombre"), names({})]).toEqual(["ÁNz", "NÁz", "ÁNz", "ÁNz", "NÁz"]);
    });
    it("opciones distintas y ordenadas", () => {
        expect(columnOptions(rows, columns[3]).map((o) => o.value)).toEqual(["Pendiente", "Se computa"]);
    });
    it("la URL conserva los filtros e ignora columnas que no existen", () => {
        const params = { f_nombre: "alamo", orden: "importe", dir: "desc" };
        expect(tableParams(parseTableState({ ...params, f_otra: "x" }, columns))).toEqual(params);
        expect(parseTableState({ orden: "otra", dir: "desc" }, columns)).toEqual(NO_FILTERS);
    });
});
